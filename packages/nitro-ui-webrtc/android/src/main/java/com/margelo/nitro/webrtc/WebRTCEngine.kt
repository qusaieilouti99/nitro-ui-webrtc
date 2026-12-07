package com.margelo.nitro.webrtc

import android.content.Context
import android.os.SystemClock
import com.margelo.nitro.webrtc.spi.NitroAudioStage
import com.margelo.nitro.webrtc.spi.NitroConnectionCountListener
import com.margelo.nitro.webrtc.spi.NitroExternalVideoSource
import com.margelo.nitro.webrtc.spi.NitroMediaKind
import com.margelo.nitro.webrtc.spi.NitroRegistrationToken
import com.margelo.nitro.webrtc.spi.NitroTrackInfo
import com.margelo.nitro.webrtc.spi.NitroTrackLifecycleListener
import com.margelo.nitro.webrtc.spi.NitroVideoFrame
import com.margelo.nitro.webrtc.spi.NitroVideoFrameProcessor
import com.margelo.nitro.webrtc.spi.NitroVideoProcessResult
import com.margelo.nitro.webrtc.spi.NitroVideoProcessorStage
import com.margelo.nitro.webrtc.spi.NitroVideoSink
import java.lang.reflect.Method
import java.util.concurrent.ScheduledFuture
import java.util.concurrent.TimeUnit
import org.webrtc.DefaultVideoDecoderFactory
import org.webrtc.DefaultVideoEncoderFactory
import org.webrtc.EglBase
import org.webrtc.PeerConnectionFactory
import org.webrtc.VideoFrame
import org.webrtc.VideoSink as NativeVideoSink
import org.webrtc.VideoSource
import org.webrtc.VideoTrack as NativeVideoTrack
import org.webrtc.audio.JavaAudioDeviceModule
import java.lang.ref.WeakReference
import java.util.UUID
import java.util.WeakHashMap
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicLong
import kotlin.math.sqrt

/**
 * Process-wide singleton managing the upstream Chromium WebRTC factory, a single shared
 * `EglBase` OpenGL context (preventing multi-view EGL OOM crashes), dedicated off-main-thread
 * executors, composable staged frame/audio processor chains, auto-binding video sinks,
 * external video sources, and live resource counters.
 */
object WebRTCEngine {
  const val CHROMIUM_MILESTONE = "M159"
  private const val DEFAULT_PROCESSOR_KEY = "__default__"
  private const val DEFAULT_AUDIO_STAGE_ID = "default"
  private const val LOCAL_AUDIO_STALE_MS = 300L

  internal data class ExternalTrackMetadata(
    val width: Int,
    val height: Int,
    val fps: Int,
  )

  private class ProcessorEntry(
    val registrationId: String,
    val id: String,
    val stage: NitroVideoProcessorStage,
    val sequence: Long,
    val legacyProcessor: ((VideoFrame) -> VideoFrame)? = null,
    val spiProcessor: NitroVideoFrameProcessor? = null,
  )

  private class NativeSinkAdapter(
    initialSink: NitroVideoSink,
  ) : NativeVideoSink {
    @Volatile
    private var sinkRef: WeakReference<NitroVideoSink>? = WeakReference(initialSink)

    fun invalidate() {
      sinkRef = null
    }

    override fun onFrame(frame: VideoFrame) {
      val activeSink = sinkRef?.get() ?: return
      activeSink.onFrame(NitroVideoFrame(frame))
    }
  }

  private class VideoSinkBinding(
    val trackId: String,
    sink: NitroVideoSink,
    private val onRemoveFromRegistry: () -> Unit,
  ) : NitroRegistrationToken {
    private val adapter = NativeSinkAdapter(sink)
    private val attachLock = Any()
    private var attachedTrack: NativeVideoTrack? = null
    private var isCancelled = false

    fun attach(track: NativeVideoTrack) {
      synchronized(attachLock) {
        if (isCancelled) return
        if (attachedTrack === track) return
        attachedTrack?.let { old ->
          try {
            removeSinkLocked(old, adapter)
          } catch (_: Throwable) {
          }
        }
        attachedTrack = track
        try {
          if (!addSinkLocked(track, adapter)) {
            attachedTrack = null
          }
        } catch (_: Throwable) {
          attachedTrack = null
        }
      }
    }

    fun detach(track: NativeVideoTrack?) {
      synchronized(attachLock) {
        val current = attachedTrack ?: return
        if (track == null || current === track) {
          try {
            removeSinkLocked(current, adapter)
          } catch (_: Throwable) {
          }
          attachedTrack = null
        }
      }
    }

    override fun cancel() {
      val oldTrack: NativeVideoTrack?
      synchronized(attachLock) {
        if (isCancelled) return
        isCancelled = true
        oldTrack = attachedTrack
        attachedTrack = null
        adapter.invalidate()
      }
      onRemoveFromRegistry()
      if (oldTrack != null) {
        try {
          removeSinkLocked(oldTrack, adapter)
        } catch (_: Throwable) {
        }
      }
    }
  }

  private class ExternalVideoSourceImpl(
    width: Int,
    height: Int,
    fps: Int,
    isScreencast: Boolean,
    onStop: () -> Unit,
  ) : NitroExternalVideoSource {
    override val trackId: String

    private val lock = Any()
    private var source: VideoSource?
    private var track: NativeVideoTrack?
    private var onStopCallback: (() -> Unit)? = onStop
    private var isEnded = false
    private var didInvokeStop = false

    init {
      val resolvedWidth = width.coerceAtLeast(16)
      val resolvedHeight = height.coerceAtLeast(16)
      val resolvedFps = fps.coerceAtLeast(1)
      val createdSource = factory.createVideoSource(isScreencast)
      if (width > 0 && height > 0 && fps > 0) {
        createdSource.adaptOutputFormat(resolvedWidth, resolvedHeight, resolvedFps)
      }
      createdSource.capturerObserver.onCapturerStarted(true)

      val id = "ext-video-${UUID.randomUUID()}"
      val createdTrack = factory.createVideoTrack(id, createdSource)

      trackId = id
      source = createdSource
      track = createdTrack

      setExternalTrackMetadata(id, resolvedWidth, resolvedHeight, resolvedFps)
      registerVideoTrack(createdTrack)
      registerTrackStopHandler(id) {
        handleStopFromTrack()
      }
    }

    override fun pushFrame(frame: NitroVideoFrame) {
      val activeSource = synchronized(lock) {
        if (isEnded) null else source
      } ?: return

      val nativeFrame = frame.nativeFrame
      val processed = processCapturedFrameOrDrop(trackId, nativeFrame) ?: return
      try {
        activeSource.capturerObserver.onFrameCaptured(processed)
      } finally {
        if (processed !== nativeFrame) {
          processed.release()
        }
      }
    }

    override fun updateSettings(width: Int, height: Int, fps: Int) {
      val activeSource: VideoSource
      val activeTrack: NativeVideoTrack
      synchronized(lock) {
        if (isEnded) return
        activeSource = source ?: return
        activeTrack = track ?: return
      }

      val resolvedWidth = width.coerceAtLeast(16)
      val resolvedHeight = height.coerceAtLeast(16)
      val resolvedFps = fps.coerceAtLeast(1)

      setExternalTrackMetadata(trackId, resolvedWidth, resolvedHeight, resolvedFps)
      try {
        activeSource.adaptOutputFormat(resolvedWidth, resolvedHeight, resolvedFps)
      } catch (_: Throwable) {
      }
      WebRTCConverters.cachedVideoTrack(activeTrack)?.updateExternalSettings(
        width = resolvedWidth,
        height = resolvedHeight,
        fps = resolvedFps,
      )
    }

    override fun end() {
      val activeSource: VideoSource?
      val activeTrack: NativeVideoTrack?
      synchronized(lock) {
        if (isEnded) return
        isEnded = true
        activeSource = source
        activeTrack = track
        source = null
        track = null
        onStopCallback = null
      }

      if (activeSource != null) {
        try {
          activeSource.capturerObserver.onCapturerStopped()
        } catch (_: Throwable) {
        }
      }
      if (activeTrack != null) {
        try {
          activeTrack.setEnabled(false)
        } catch (_: Throwable) {
        }
        WebRTCConverters.cachedVideoTrack(activeTrack)?.notifyExternalEnded()
      }

      unregisterTrackStopHandler(trackId)
      clearExternalTrackMetadata(trackId)
      unregisterVideoTrack(trackId, activeTrack)

      if (activeSource != null) {
        captureExecutor.execute {
          try {
            activeSource.dispose()
          } catch (_: Throwable) {
          }
        }
      }
    }

    private fun handleStopFromTrack() {
      val callback = synchronized(lock) {
        if (didInvokeStop) {
          null
        } else {
          didInvokeStop = true
          val cb = onStopCallback
          onStopCallback = null
          cb
        }
      }
      try {
        callback?.invoke()
      } finally {
        end()
      }
    }
  }

  val signalingExecutor: ExecutorService = Executors.newSingleThreadExecutor { r ->
    Thread(r, "NitroWebRTC-Signaling").apply { isDaemon = true }
  }
  val captureExecutor: ExecutorService = Executors.newSingleThreadExecutor { r ->
    Thread(r, "NitroWebRTC-Capture").apply { isDaemon = true }
  }
  val audioExecutor: ExecutorService = Executors.newSingleThreadExecutor { r ->
    Thread(r, "NitroWebRTC-Audio").apply { isDaemon = true }
  }
  val renderExecutor: ExecutorService = Executors.newSingleThreadExecutor { r ->
    Thread(r, "NitroWebRTC-Render").apply { isDaemon = true }
  }

  private val activePeerConnections = AtomicInteger(0)
  private val activeVideoTracks = AtomicInteger(0)
  private val activeAudioTracks = AtomicInteger(0)
  private val activeDataChannels = AtomicInteger(0)
  private val activeVideoViews = AtomicInteger(0)

  private val registryLock = Any()
  private val videoTrackStacks = HashMap<String, ArrayList<WeakReference<NativeVideoTrack>>>()
  private val trackSinkLocksGuard = Any()
  private val trackSinkLocks = WeakHashMap<NativeVideoTrack, Any>()
  private val trackStopHandlers = ConcurrentHashMap<String, () -> Unit>()
  private val externalTrackMetadata = ConcurrentHashMap<String, ExternalTrackMetadata>()
  private val sinkBindingsByTrackId = HashMap<String, HashMap<String, WeakReference<VideoSinkBinding>>>()

  private val processorLock = Any()
  private val processorSequence = AtomicLong(1L)
  private val frameProcessorChains = HashMap<String, ArrayList<ProcessorEntry>>()
  private val frameProcessorSnapshots = ConcurrentHashMap<String, List<ProcessorEntry>>()
  @Volatile
  var hasActiveFrameProcessors: Boolean = false
    private set

  private val audioObserverLock = Any()
  private val audioBridgeLock = Any()
  private var attachedCompositeAudioBridgePtr: Long = 0L
  private var nextAudioStageGeneration: Long = 1L
  private val audioStageGenerations = HashMap<String, Long>()
  @Volatile
  private var localAudioLevelListenerCount = 0
  @Volatile
  private var remoteAudioLevelListenerCount = 0
  private var remoteAudioStatsFuture: ScheduledFuture<*>? = null
  private val remoteAudioPollInFlight = AtomicBoolean(false)
  private val remoteAudioStatsScheduler = Executors.newSingleThreadScheduledExecutor { r ->
    Thread(r, "NitroWebRTC-RemoteAudioLevel").apply { isDaemon = true }
  }
  private val spiEventExecutor: ExecutorService = Executors.newSingleThreadExecutor { r ->
    Thread(r, "NitroWebRTC-SPIEvents").apply { isDaemon = true }
  }
  private val hasAudioObservers = AtomicBoolean(false)
  private val audioProcessors = ConcurrentHashMap<String, (ByteArray, Int, Int) -> Unit>()

  private val trackInstanceIdGenerator = AtomicLong(1L)
  internal fun nextTrackInstanceId(): Long = trackInstanceIdGenerator.getAndIncrement()

  private val callRegistryLock = Any()
  private val liveAudioTracks = HashMap<Long, WeakReference<HybridAudioTrack>>()
  private val liveVideoTracks = HashMap<Long, WeakReference<HybridVideoTrack>>()
  private val livePeerConnections = HashMap<Long, WeakReference<HybridPeerConnection>>()
  private val trackLifecycleListeners = HashMap<String, WeakReference<NitroTrackLifecycleListener>>()
  private val connectionCountListeners = HashMap<String, WeakReference<NitroConnectionCountListener>>()

  @Volatile
  private var retainedAudioDeviceModule: JavaAudioDeviceModule? = null

  @Volatile
  private var desiredMicrophoneMute: Boolean? = null

  @Volatile
  private var desiredSpeakerMute: Boolean? = null

  private val localAudioLevelBits = AtomicLong(0L)
  private val localAudioLevelTimestampMs = AtomicLong(0L)

  private val hasScheduledWarmUp = AtomicBoolean(false)

  private val setAudioBridgeMethod: Method? by lazy {
    try {
      PeerConnectionFactory::class.java.getMethod(
        "setNitroAudioBridgePointer",
        Long::class.javaPrimitiveType
      )
    } catch (_: NoSuchMethodException) {
      null
    }
  }

  val supportsNativeAudioProcessing: Boolean
    get() = setAudioBridgeMethod != null

  private val supportsE2EEHooks: Boolean by lazy {
    val hasTransformer = try {
      org.webrtc.RtpSender::class.java.getMethod(
        "setNativeFrameTransformerPointer",
        Long::class.javaPrimitiveType
      )
      true
    } catch (_: NoSuchMethodException) {
      false
    }
    if (hasTransformer) {
      true
    } else {
      try {
        org.webrtc.RtpSender::class.java.getMethod(
          "setNitroFrameEncryptorBridge",
          Long::class.javaPrimitiveType
        )
        true
      } catch (_: NoSuchMethodException) {
        false
      }
    }
  }

  @JvmStatic
  private external fun nativeResolveCryptorBridge(token: Long): Long

  @JvmStatic
  private external fun nativeRetainCryptorBridge(token: Long, outRetained: BooleanArray): Long

  @JvmStatic
  private external fun nativeReleaseCryptorBridge(rawPtr: Long, wasRetained: Boolean)

  @JvmStatic
  private external fun nativeResolveTransformerBridge(token: Long): Long

  @JvmStatic
  private external fun nativeRetainTransformerBridge(token: Long, outRetained: BooleanArray): Long

  @JvmStatic
  private external fun nativeReleaseTransformerBridge(rawPtr: Long, wasRetained: Boolean)

  @JvmStatic
  private external fun nativeRegisterAudioBridge(rawPtr: Long): Long

  @JvmStatic
  private external fun nativeUnregisterAudioBridge(token: Long)

  @JvmStatic
  private external fun nativeResolveAudioBridge(token: Long): Long

  @JvmStatic
  private external fun nativeRetainAudioBridge(token: Long, outRetained: BooleanArray): Long

  @JvmStatic
  private external fun nativeReleaseAudioBridge(rawPtr: Long, wasRetained: Boolean)

  @JvmStatic
  private external fun nativeAttachAudioStage(stageId: String, stageOrder: Int, bridgeToken: Long): Boolean

  @JvmStatic
  private external fun nativeDetachAudioStage(stageId: String)

  @JvmStatic
  private external fun nativeGetCompositeAudioBridgePtr(): Long

  fun registerAudioBridge(rawPtr: Long): Long = nativeRegisterAudioBridge(rawPtr)

  fun unregisterAudioBridge(token: Long) = nativeUnregisterAudioBridge(token)

  fun <T> withRetainedAudioBridge(token: Long, block: (Long) -> T): T? {
    if (token == 0L) return null
    val retainedFlag = BooleanArray(1)
    val rawPtr = nativeRetainAudioBridge(token, retainedFlag)
    if (rawPtr == 0L) return null
    return try {
      block(rawPtr)
    } finally {
      nativeReleaseAudioBridge(rawPtr, retainedFlag[0])
    }
  }

  fun attachAudioStage(
    id: String,
    stage: NitroAudioStage,
    handle: Long,
  ): NitroRegistrationToken {
    if (id.isEmpty()) {
      throw IllegalArgumentException("Audio stage id must not be empty.")
    }
    val method = setAudioBridgeMethod
      ?: throw UnsupportedOperationException(
        "Native AudioBridge attachment requires a Chromium build with NitroAudioBridge (NWA1) hooks enabled."
      )
    val activeFactory = factory
    val generation: Long
    synchronized(audioBridgeLock) {
      val attached = nativeAttachAudioStage(id, stage.order, handle)
      if (!attached) {
        throw IllegalArgumentException(
          "Invalid or unregistered NitroAudioBridge handle (or audio stage table full). Register a NitroAudioBridge (NWA1) via nitro_webrtc_register_audio_bridge()."
        )
      }
      val compositePtr = nativeGetCompositeAudioBridgePtr()
      if (compositePtr != attachedCompositeAudioBridgePtr) {
        try {
          method.invoke(activeFactory, compositePtr)
          attachedCompositeAudioBridgePtr = compositePtr
        } catch (t: Throwable) {
          if (attachedCompositeAudioBridgePtr == 0L) {
            nativeDetachAudioStage(id)
          }
          throw t
        }
      }
      generation = nextAudioStageGeneration++
      audioStageGenerations[id] = generation
    }
    return object : NitroRegistrationToken {
      private val cancelled = AtomicBoolean(false)
      override fun cancel() {
        if (!cancelled.compareAndSet(false, true)) return
        detachAudioStageIfMatching(id, generation)
      }
    }
  }

  fun detachAudioStage(id: String) {
    if (id.isEmpty()) return
    synchronized(audioBridgeLock) {
      audioStageGenerations.remove(id)
      nativeDetachAudioStage(id)
      syncCompositeAudioBridgeOnDetachLocked()
    }
  }

  private fun detachAudioStageIfMatching(id: String, generation: Long) {
    synchronized(audioBridgeLock) {
      if (audioStageGenerations[id] != generation) return
      audioStageGenerations.remove(id)
      nativeDetachAudioStage(id)
      syncCompositeAudioBridgeOnDetachLocked()
    }
  }

  private fun syncCompositeAudioBridgeOnDetachLocked() {
    val compositePtr = nativeGetCompositeAudioBridgePtr()
    if (compositePtr == attachedCompositeAudioBridgePtr) return
    val method = setAudioBridgeMethod
    val existingFactory = _factory
    if (method != null && existingFactory != null) {
      try {
        method.invoke(existingFactory, compositePtr)
      } catch (_: Throwable) {
      }
    }
    attachedCompositeAudioBridgePtr = compositePtr
  }

  fun setNativeAudioBridge(token: Long) {
    if (token == 0L) {
      detachAudioStage(DEFAULT_AUDIO_STAGE_ID)
      return
    }
    attachAudioStage(DEFAULT_AUDIO_STAGE_ID, NitroAudioStage.DENOISE, token)
  }

  fun resolveCryptorBridge(token: Long): Long? {
    if (token == 0L) return null
    val resolved = nativeResolveCryptorBridge(token)
    return if (resolved == 0L) null else resolved
  }

  /**
   * Resolves [token] and holds a temporary v2+/v3+ `NitroFrameCryptorBridge` retain across [block]
   * via the canonical `NitroWebRTCSPIC` C registry so the bridge cannot be freed between handle
   * lookup and Chromium attachment.
   */
  fun <T> withRetainedCryptorBridge(token: Long, block: (Long) -> T): T? {
    if (token == 0L) return null
    val retainedFlag = BooleanArray(1)
    val rawPtr = nativeRetainCryptorBridge(token, retainedFlag)
    if (rawPtr == 0L) return null
    return try {
      block(rawPtr)
    } finally {
      nativeReleaseCryptorBridge(rawPtr, retainedFlag[0])
    }
  }

  fun resolveTransformerBridge(token: Long): Long? {
    if (token == 0L) return null
    val resolved = nativeResolveTransformerBridge(token)
    return if (resolved == 0L) null else resolved
  }

  /**
   * Resolves [token] and holds a temporary `NitroEncodedFrameTransformerBridge` retain across
   * [block] via the canonical `NitroWebRTCSPIC` C registry so the bridge cannot be freed between
   * handle lookup and Chromium attachment.
   */
  fun <T> withRetainedTransformerBridge(token: Long, block: (Long) -> T): T? {
    if (token == 0L) return null
    val retainedFlag = BooleanArray(1)
    val rawPtr = nativeRetainTransformerBridge(token, retainedFlag)
    if (rawPtr == 0L) return null
    return try {
      block(rawPtr)
    } finally {
      nativeReleaseTransformerBridge(rawPtr, retainedFlag[0])
    }
  }

  private fun sinkLockFor(track: NativeVideoTrack): Any {
    return synchronized(trackSinkLocksGuard) {
      trackSinkLocks.getOrPut(track) { Any() }
    }
  }

  private fun addSinkLocked(track: NativeVideoTrack, sink: NativeVideoSink): Boolean {
    synchronized(sinkLockFor(track)) {
      if (!WebRTCConverters.isTrackAlive(track)) return false
      track.addSink(sink)
      return true
    }
  }

  private fun removeSinkLocked(track: NativeVideoTrack, sink: NativeVideoSink) {
    synchronized(sinkLockFor(track)) {
      if (!WebRTCConverters.isTrackAlive(track)) return
      track.removeSink(sink)
    }
  }

  private fun liveBindingsLocked(trackId: String): List<VideoSinkBinding> {
    val map = sinkBindingsByTrackId[trackId] ?: return emptyList()
    val live = ArrayList<VideoSinkBinding>(map.size)
    val iter = map.entries.iterator()
    while (iter.hasNext()) {
      val binding = iter.next().value.get()
      if (binding != null) {
        live.add(binding)
      } else {
        iter.remove()
      }
    }
    if (map.isEmpty()) {
      sinkBindingsByTrackId.remove(trackId)
    }
    return live
  }

  private fun activeTrackLocked(trackId: String): NativeVideoTrack? {
    val stack = videoTrackStacks[trackId] ?: return null
    stack.removeAll { ref ->
      val t = ref.get()
      t == null || !WebRTCConverters.isTrackAlive(t)
    }
    if (stack.isEmpty()) {
      videoTrackStacks.remove(trackId)
      return null
    }
    return stack.lastOrNull()?.get()
  }

  fun registerVideoTrack(track: NativeVideoTrack) {
    val id = track.id()
    val bindingsToAttach: List<VideoSinkBinding>
    synchronized(registryLock) {
      val stack = videoTrackStacks.getOrPut(id) { ArrayList() }
      stack.removeAll { it.get() == null }
      stack.add(WeakReference(track))
      bindingsToAttach = liveBindingsLocked(id)
    }
    for (binding in bindingsToAttach) {
      binding.attach(track)
    }
  }

  internal fun rebindVideoTrack(
    trackId: String,
    previousTrack: NativeVideoTrack,
    freshTrack: NativeVideoTrack,
  ) {
    val bindingsToRebind: List<VideoSinkBinding>
    synchronized(registryLock) {
      val stack = videoTrackStacks[trackId]
      if (stack == null) {
        bindingsToRebind = emptyList()
      } else {
        var replaced = false
        for (i in stack.indices) {
          if (stack[i].get() === previousTrack) {
            stack[i] = WeakReference(freshTrack)
            replaced = true
          }
        }
        stack.removeAll { it.get() == null }
        if (!replaced && stack.none { it.get() === freshTrack }) {
          stack.add(WeakReference(freshTrack))
        }
        bindingsToRebind = if (stack.lastOrNull()?.get() === freshTrack) {
          liveBindingsLocked(trackId)
        } else {
          emptyList()
        }
      }
    }
    for (binding in bindingsToRebind) {
      binding.attach(freshTrack)
    }
  }

  fun unregisterVideoTrack(trackId: String, track: NativeVideoTrack? = null) {
    val shouldEvict: Boolean
    val evictedTrack: NativeVideoTrack?
    val survivingTrack: NativeVideoTrack?
    val bindingsToDetach: List<VideoSinkBinding>
    val bindingsToRebind: List<VideoSinkBinding>
    synchronized(registryLock) {
      val stack = videoTrackStacks[trackId]
      val previousActive = stack?.lastOrNull { it.get() != null }?.get()
      if (stack != null) {
        if (track != null) {
          val idx = stack.indexOfLast { it.get() === track }
          if (idx >= 0) {
            stack.removeAt(idx)
          } else if (stack.isNotEmpty()) {
            stack.removeAt(stack.lastIndex)
          }
        } else if (stack.isNotEmpty()) {
          stack.removeAt(stack.lastIndex)
        }
        stack.removeAll { ref ->
          val t = ref.get()
          t == null || !WebRTCConverters.isTrackAlive(t)
        }
      }
      if (stack == null || stack.isEmpty()) {
        videoTrackStacks.remove(trackId)
        evictedTrack = previousActive
        survivingTrack = null
        trackStopHandlers.remove(trackId)
        externalTrackMetadata.remove(trackId)
        bindingsToDetach = liveBindingsLocked(trackId)
        bindingsToRebind = emptyList()
        shouldEvict = true
      } else {
        val nextActive = stack.lastOrNull()?.get()
        evictedTrack = null
        survivingTrack = nextActive
        bindingsToDetach = emptyList()
        bindingsToRebind = if (nextActive != null && nextActive !== previousActive) {
          liveBindingsLocked(trackId)
        } else {
          emptyList()
        }
        shouldEvict = false
      }
    }
    if (shouldEvict) {
      for (binding in bindingsToDetach) {
        binding.detach(evictedTrack)
      }
      clearFrameProcessors(trackId)
    } else if (survivingTrack != null && bindingsToRebind.isNotEmpty()) {
      for (binding in bindingsToRebind) {
        binding.attach(survivingTrack)
      }
    }
  }

  fun findVideoTrack(trackId: String): NativeVideoTrack? {
    return synchronized(registryLock) {
      activeTrackLocked(trackId)
    }
  }

  internal fun setExternalTrackMetadata(trackId: String, width: Int, height: Int, fps: Int) {
    externalTrackMetadata[trackId] = ExternalTrackMetadata(width, height, fps)
  }

  internal fun findExternalTrackMetadata(trackId: String): ExternalTrackMetadata? {
    return externalTrackMetadata[trackId]
  }

  internal fun clearExternalTrackMetadata(trackId: String) {
    externalTrackMetadata.remove(trackId)
  }

  fun attachVideoSink(trackId: String, sink: NitroVideoSink): NitroRegistrationToken {
    val bindingId = UUID.randomUUID().toString()
    val binding = VideoSinkBinding(trackId, sink) {
      synchronized(registryLock) {
        val map = sinkBindingsByTrackId[trackId]
        if (map != null) {
          map.remove(bindingId)
          if (map.isEmpty()) {
            sinkBindingsByTrackId.remove(trackId)
          }
        }
      }
    }

    val existingTrack = synchronized(registryLock) {
      val map = sinkBindingsByTrackId.getOrPut(trackId) { HashMap() }
      map[bindingId] = WeakReference(binding)
      activeTrackLocked(trackId)
    }
    if (existingTrack != null) {
      binding.attach(existingTrack)
    }
    return binding
  }

  fun createExternalVideoSource(
    width: Int,
    height: Int,
    fps: Int,
    isScreencast: Boolean = true,
    onStop: () -> Unit,
  ): NitroExternalVideoSource {
    return ExternalVideoSourceImpl(
      width = width,
      height = height,
      fps = fps,
      isScreencast = isScreencast,
      onStop = onStop,
    )
  }

  fun registerTrackStopHandler(trackId: String, onStop: () -> Unit) {
    trackStopHandlers[trackId] = onStop
  }

  fun unregisterTrackStopHandler(trackId: String) {
    trackStopHandlers.remove(trackId)
  }

  fun findTrackStopHandler(trackId: String): (() -> Unit)? {
    if (!trackStopHandlers.containsKey(trackId)) return null
    return {
      trackStopHandlers.remove(trackId)?.invoke()
    }
  }

  fun setFrameProcessor(trackId: String, processor: ((VideoFrame) -> VideoFrame)?) {
    if (processor == null) {
      removeFrameProcessor(trackId, DEFAULT_PROCESSOR_KEY)
    } else {
      addFrameProcessor(trackId, DEFAULT_PROCESSOR_KEY, processor)
    }
  }

  fun addFrameProcessor(
    trackId: String,
    processorId: String,
    processor: (VideoFrame) -> VideoFrame,
  ) {
    var replacedSpi: NitroVideoFrameProcessor? = null
    synchronized(processorLock) {
      val chain = frameProcessorChains.getOrPut(trackId) { ArrayList() }
      val idx = chain.indexOfFirst { it.id == processorId }
      if (idx >= 0) {
        replacedSpi = chain.removeAt(idx).spiProcessor
      }
      chain.add(
        ProcessorEntry(
          registrationId = UUID.randomUUID().toString(),
          id = processorId,
          stage = NitroVideoProcessorStage.EFFECTS,
          sequence = processorSequence.getAndIncrement(),
          legacyProcessor = processor,
        )
      )
      sortChainLocked(chain)
      frameProcessorSnapshots[trackId] = chain.toList()
      hasActiveFrameProcessors = frameProcessorSnapshots.isNotEmpty()
    }
    replacedSpi?.onDetach(trackId)
  }

  fun addVideoProcessor(
    trackId: String,
    id: String,
    stage: NitroVideoProcessorStage,
    processor: NitroVideoFrameProcessor,
  ): NitroRegistrationToken {
    val regId = UUID.randomUUID().toString()
    var replacedSpi: NitroVideoFrameProcessor? = null
    synchronized(processorLock) {
      val chain = frameProcessorChains.getOrPut(trackId) { ArrayList() }
      val idx = chain.indexOfFirst { it.id == id }
      if (idx >= 0) {
        replacedSpi = chain.removeAt(idx).spiProcessor
      }
      chain.add(
        ProcessorEntry(
          registrationId = regId,
          id = id,
          stage = stage,
          sequence = processorSequence.getAndIncrement(),
          spiProcessor = processor,
        )
      )
      sortChainLocked(chain)
      frameProcessorSnapshots[trackId] = chain.toList()
      hasActiveFrameProcessors = frameProcessorSnapshots.isNotEmpty()
    }
    if (replacedSpi != null && replacedSpi !== processor) {
      replacedSpi?.onDetach(trackId)
    }
    processor.onAttach(trackId)

    return object : NitroRegistrationToken {
      private val cancelled = AtomicBoolean(false)
      override fun cancel() {
        if (!cancelled.compareAndSet(false, true)) return
        removeVideoProcessorByRegistration(trackId, regId)
      }
    }
  }

  fun removeFrameProcessor(trackId: String, processorId: String) {
    val detached = ArrayList<NitroVideoFrameProcessor>()
    synchronized(processorLock) {
      val chain = frameProcessorChains[trackId] ?: return
      val iterator = chain.iterator()
      while (iterator.hasNext()) {
        val entry = iterator.next()
        if (entry.id == processorId) {
          entry.spiProcessor?.let { detached.add(it) }
          iterator.remove()
        }
      }
      if (chain.isEmpty()) {
        frameProcessorChains.remove(trackId)
        frameProcessorSnapshots.remove(trackId)
      } else {
        frameProcessorSnapshots[trackId] = chain.toList()
      }
      hasActiveFrameProcessors = frameProcessorSnapshots.isNotEmpty()
    }
    for (proc in detached) {
      proc.onDetach(trackId)
    }
  }

  private fun removeVideoProcessorByRegistration(trackId: String, registrationId: String) {
    var detached: NitroVideoFrameProcessor? = null
    synchronized(processorLock) {
      val chain = frameProcessorChains[trackId] ?: return
      val idx = chain.indexOfFirst { it.registrationId == registrationId }
      if (idx >= 0) {
        detached = chain.removeAt(idx).spiProcessor
      }
      if (chain.isEmpty()) {
        frameProcessorChains.remove(trackId)
        frameProcessorSnapshots.remove(trackId)
      } else {
        frameProcessorSnapshots[trackId] = chain.toList()
      }
      hasActiveFrameProcessors = frameProcessorSnapshots.isNotEmpty()
    }
    detached?.onDetach(trackId)
  }

  private fun clearFrameProcessors(trackId: String) {
    val detached = ArrayList<NitroVideoFrameProcessor>()
    synchronized(processorLock) {
      val removed = frameProcessorChains.remove(trackId)
      if (removed != null) {
        for (entry in removed) {
          entry.spiProcessor?.let { detached.add(it) }
        }
      }
      frameProcessorSnapshots.remove(trackId)
      hasActiveFrameProcessors = frameProcessorSnapshots.isNotEmpty()
    }
    for (proc in detached) {
      proc.onDetach(trackId)
    }
  }

  private fun sortChainLocked(chain: ArrayList<ProcessorEntry>) {
    chain.sortWith(compareBy<ProcessorEntry> { it.stage.order }.thenBy { it.sequence })
  }

  fun processCapturedFrame(trackId: String, frame: VideoFrame): VideoFrame {
    return processCapturedFrameOrDrop(trackId, frame) ?: frame
  }

  /**
   * Executes track-specific then wildcard (`"*"`) video processors in stage order.
   * Returns `null` if a processor requested [NitroVideoProcessResult.Drop].
   * Caller must release the returned frame if it is not identical (`!==`) to [frame].
   */
  fun processCapturedFrameOrDrop(trackId: String, frame: VideoFrame): VideoFrame? {
    if (!hasActiveFrameProcessors) return frame
    val specific = frameProcessorSnapshots[trackId]
    val wildcard = if (trackId != "*") frameProcessorSnapshots["*"] else null
    if (specific.isNullOrEmpty() && wildcard.isNullOrEmpty()) return frame

    var current = frame
    if (specific != null) {
      val next = runProcessorChain(specific, current, frame) ?: return null
      current = next
    }
    if (wildcard != null) {
      val next = runProcessorChain(wildcard, current, frame) ?: return null
      current = next
    }
    return current
  }

  private fun runProcessorChain(
    chain: List<ProcessorEntry>,
    startFrame: VideoFrame,
    originalFrame: VideoFrame,
  ): VideoFrame? {
    var current = startFrame
    for (entry in chain) {
      val spi = entry.spiProcessor
      if (spi != null) {
        when (val result = spi.process(NitroVideoFrame(current))) {
          is NitroVideoProcessResult.PassThrough -> Unit
          is NitroVideoProcessResult.Transformed -> {
            val next = result.frame.nativeFrame
            if (next !== current && current !== originalFrame) {
              current.release()
            }
            current = next
          }
          is NitroVideoProcessResult.Drop -> {
            if (current !== originalFrame) {
              current.release()
            }
            return null
          }
        }
      } else {
        val legacy = entry.legacyProcessor ?: continue
        val next = legacy(current)
        if (next !== current && current !== originalFrame) {
          current.release()
        }
        current = next
      }
    }
    return current
  }

  fun adjustLocalAudioLevelListeners(delta: Int) {
    synchronized(audioObserverLock) {
      localAudioLevelListenerCount = (localAudioLevelListenerCount + delta).coerceAtLeast(0)
      hasAudioObservers.set(localAudioLevelListenerCount > 0 || audioProcessors.isNotEmpty())
    }
  }

  fun adjustRemoteAudioLevelListeners(delta: Int) {
    var futureToCancel: ScheduledFuture<*>? = null
    synchronized(audioObserverLock) {
      remoteAudioLevelListenerCount = (remoteAudioLevelListenerCount + delta).coerceAtLeast(0)
      if (remoteAudioLevelListenerCount > 0 && remoteAudioStatsFuture == null) {
        remoteAudioStatsFuture = remoteAudioStatsScheduler.scheduleAtFixedRate(
          {
            try {
              pollRemoteAudioLevels()
            } catch (_: Throwable) {
              remoteAudioPollInFlight.set(false)
            }
          },
          25L,
          100L,
          TimeUnit.MILLISECONDS
        )
      } else if (remoteAudioLevelListenerCount == 0 && remoteAudioStatsFuture != null) {
        futureToCancel = remoteAudioStatsFuture
        remoteAudioStatsFuture = null
      }
    }
    futureToCancel?.cancel(false)
  }

  private fun pollRemoteAudioLevels() {
    if (remoteAudioLevelListenerCount <= 0) return
    if (!remoteAudioPollInFlight.compareAndSet(false, true)) return

    val pcs = synchronized(callRegistryLock) {
      val dead = ArrayList<Long>()
      val live = ArrayList<HybridPeerConnection>()
      for ((id, ref) in livePeerConnections) {
        val pc = ref.get()
        if (pc != null && !pc.isDisposed()) {
          live.add(pc)
        } else {
          dead.add(id)
        }
      }
      dead.forEach { livePeerConnections.remove(it) }
      live
    }
    if (pcs.isEmpty()) {
      remoteAudioPollInFlight.set(false)
      return
    }
    val remaining = AtomicInteger(pcs.size)
    val onOneComplete: () -> Unit = {
      if (remaining.decrementAndGet() == 0) {
        remoteAudioPollInFlight.set(false)
      }
    }
    for (pc in pcs) {
      pc.sampleRemoteAudioLevels(
        onLevels = { pcId, trackLevels ->
          dispatchRemoteAudioLevels(pcId, trackLevels)
        },
        onComplete = onOneComplete,
      )
    }
  }

  private fun dispatchRemoteAudioLevels(pcId: Long, trackLevels: Map<String, Double>) {
    if (trackLevels.isEmpty()) return
    val matched = synchronized(callRegistryLock) {
      val list = ArrayList<Pair<HybridAudioTrack, Double>>(trackLevels.size)
      for (ref in liveAudioTracks.values) {
        val track = ref.get() ?: continue
        if (track.isLocal) continue
        if (track.ownerPcId != null && track.ownerPcId != pcId) continue
        val level = trackLevels[track.id] ?: continue
        list.add(Pair(track, level))
      }
      list
    }
    for ((track, level) in matched) {
      track.updateAudioLevel(level)
    }
  }

  internal fun registerPeerConnection(pc: HybridPeerConnection) {
    synchronized(callRegistryLock) {
      livePeerConnections[pc.instanceId] = WeakReference(pc)
    }
  }

  internal fun unregisterPeerConnection(instanceId: Long) {
    synchronized(callRegistryLock) {
      livePeerConnections.remove(instanceId)
    }
  }

  internal fun registerManagedAudioTrack(track: HybridAudioTrack) {
    val info = track.spiTrackInfo()
    synchronized(callRegistryLock) {
      liveAudioTracks[track.instanceId] = WeakReference(track)
      val listeners = collectTrackLifecycleListenersLocked()
      if (listeners.isNotEmpty()) {
        dispatchSpiEvent { listeners.forEach { it.onTrackAdded(info) } }
      }
    }
  }

  internal fun updateManagedAudioTrack(track: HybridAudioTrack) {
    val info = track.spiTrackInfo()
    synchronized(callRegistryLock) {
      if (liveAudioTracks[track.instanceId]?.get() !== track) return
      val listeners = collectTrackLifecycleListenersLocked()
      if (listeners.isNotEmpty()) {
        dispatchSpiEvent { listeners.forEach { it.onTrackUpdated(info) } }
      }
    }
  }

  internal fun unregisterManagedAudioTrack(track: HybridAudioTrack) {
    synchronized(callRegistryLock) {
      val removed = liveAudioTracks.remove(track.instanceId) ?: return
      if (removed.get() != null && removed.get() !== track) return
      val listeners = collectTrackLifecycleListenersLocked()
      if (listeners.isNotEmpty()) {
        val id = track.id
        dispatchSpiEvent { listeners.forEach { it.onTrackRemoved(id, NitroMediaKind.AUDIO) } }
      }
    }
  }

  internal fun registerManagedVideoTrack(track: HybridVideoTrack) {
    val info = track.spiTrackInfo()
    synchronized(callRegistryLock) {
      liveVideoTracks[track.instanceId] = WeakReference(track)
      val listeners = collectTrackLifecycleListenersLocked()
      if (listeners.isNotEmpty()) {
        dispatchSpiEvent { listeners.forEach { it.onTrackAdded(info) } }
      }
    }
  }

  internal fun updateManagedVideoTrack(track: HybridVideoTrack) {
    val info = track.spiTrackInfo()
    synchronized(callRegistryLock) {
      if (liveVideoTracks[track.instanceId]?.get() !== track) return
      val listeners = collectTrackLifecycleListenersLocked()
      if (listeners.isNotEmpty()) {
        dispatchSpiEvent { listeners.forEach { it.onTrackUpdated(info) } }
      }
    }
  }

  internal fun unregisterManagedVideoTrack(track: HybridVideoTrack) {
    synchronized(callRegistryLock) {
      val removed = liveVideoTracks.remove(track.instanceId) ?: return
      if (removed.get() != null && removed.get() !== track) return
      val listeners = collectTrackLifecycleListenersLocked()
      if (listeners.isNotEmpty()) {
        val id = track.id
        dispatchSpiEvent { listeners.forEach { it.onTrackRemoved(id, NitroMediaKind.VIDEO) } }
      }
    }
  }

  fun listAudioTracks(): List<NitroTrackInfo> {
    val live = synchronized(callRegistryLock) {
      val dead = ArrayList<Long>()
      val result = ArrayList<HybridAudioTrack>()
      for ((key, ref) in liveAudioTracks) {
        val track = ref.get()
        if (track != null) result.add(track) else dead.add(key)
      }
      dead.forEach { liveAudioTracks.remove(it) }
      result
    }
    return live.map { it.spiTrackInfo() }
  }

  fun listVideoTracks(): List<NitroTrackInfo> {
    val live = synchronized(callRegistryLock) {
      val dead = ArrayList<Long>()
      val result = ArrayList<HybridVideoTrack>()
      for ((key, ref) in liveVideoTracks) {
        val track = ref.get()
        if (track != null) result.add(track) else dead.add(key)
      }
      dead.forEach { liveVideoTracks.remove(it) }
      result
    }
    return live.map { it.spiTrackInfo() }
  }

  fun activePeerConnectionCount(): Int = activePeerConnections.get()

  fun addTrackLifecycleListener(listener: NitroTrackLifecycleListener): NitroRegistrationToken {
    val key = UUID.randomUUID().toString()
    synchronized(callRegistryLock) {
      trackLifecycleListeners[key] = WeakReference(listener)
    }
    return object : NitroRegistrationToken {
      override fun cancel() {
        synchronized(callRegistryLock) {
          trackLifecycleListeners.remove(key)
        }
      }
    }
  }

  fun addConnectionCountListener(listener: NitroConnectionCountListener): NitroRegistrationToken {
    val key = UUID.randomUUID().toString()
    synchronized(callRegistryLock) {
      connectionCountListeners[key] = WeakReference(listener)
    }
    return object : NitroRegistrationToken {
      override fun cancel() {
        synchronized(callRegistryLock) {
          connectionCountListeners.remove(key)
        }
      }
    }
  }

  fun setTrackEnabled(trackId: String, enabled: Boolean): Boolean {
    val (matchingAudio, matchingVideo) = synchronized(callRegistryLock) {
      val audios = liveAudioTracks.values.mapNotNull { it.get() }.filter { it.id == trackId }
      val videos = liveVideoTracks.values.mapNotNull { it.get() }.filter { it.id == trackId }
      Pair(audios, videos)
    }
    var updated = false
    for (track in matchingAudio) {
      track.enabled = enabled
      updated = true
    }
    for (track in matchingVideo) {
      track.enabled = enabled
      updated = true
    }
    return updated
  }

  fun setAllLocalAudioEnabled(enabled: Boolean) {
    val tracks = synchronized(callRegistryLock) {
      liveAudioTracks.values.mapNotNull { it.get() }
    }
    for (track in tracks) {
      if (track.isLocal && track.readyState == TrackReadyState.LIVE) {
        track.enabled = enabled
      }
    }
  }

  fun setAllLocalVideoEnabled(enabled: Boolean) {
    val tracks = synchronized(callRegistryLock) {
      liveVideoTracks.values.mapNotNull { it.get() }
    }
    for (track in tracks) {
      if (track.isLocal && track.readyState == TrackReadyState.LIVE) {
        track.enabled = enabled
      }
    }
  }

  fun setMicrophoneMute(muted: Boolean) {
    desiredMicrophoneMute = muted
    try {
      retainedAudioDeviceModule?.setMicrophoneMute(muted)
    } catch (_: Throwable) {
    }
  }

  fun setSpeakerMute(muted: Boolean) {
    desiredSpeakerMute = muted
    try {
      retainedAudioDeviceModule?.setSpeakerMute(muted)
    } catch (_: Throwable) {
    }
  }

  private fun dispatchSpiEvent(block: () -> Unit) {
    try {
      spiEventExecutor.execute {
        try {
          block()
        } catch (_: Throwable) {
        }
      }
    } catch (_: Throwable) {
    }
  }

  private fun collectTrackLifecycleListenersLocked(): List<NitroTrackLifecycleListener> {
    val dead = ArrayList<String>()
    val live = ArrayList<NitroTrackLifecycleListener>()
    for ((key, ref) in trackLifecycleListeners) {
      val listener = ref.get()
      if (listener != null) live.add(listener) else dead.add(key)
    }
    dead.forEach { trackLifecycleListeners.remove(it) }
    return live
  }

  private fun collectConnectionCountListenersLocked(): List<NitroConnectionCountListener> {
    val dead = ArrayList<String>()
    val live = ArrayList<NitroConnectionCountListener>()
    for ((key, ref) in connectionCountListeners) {
      val listener = ref.get()
      if (listener != null) live.add(listener) else dead.add(key)
    }
    dead.forEach { connectionCountListeners.remove(it) }
    return live
  }

  fun setAudioProcessor(trackId: String, processor: ((ByteArray, Int, Int) -> Unit)?) {
    synchronized(audioObserverLock) {
      if (processor == null) {
        audioProcessors.remove(trackId)
      } else {
        audioProcessors[trackId] = processor
      }
      hasAudioObservers.set(localAudioLevelListenerCount > 0 || audioProcessors.isNotEmpty())
    }
  }

  fun processAudioSamples(trackId: String, pcm16: ByteArray, sampleRate: Int, channels: Int) {
    if (audioProcessors.isEmpty()) return
    if (trackId == "*") {
      for (proc in audioProcessors.values) {
        proc(pcm16, sampleRate, channels)
      }
      return
    }
    audioProcessors[trackId]?.invoke(pcm16, sampleRate, channels)
    audioProcessors["*"]?.invoke(pcm16, sampleRate, channels)
  }

  fun currentLocalAudioLevel(): Double {
    val lastTimestamp = localAudioLevelTimestampMs.get()
    if (lastTimestamp == 0L || (SystemClock.elapsedRealtime() - lastTimestamp) > LOCAL_AUDIO_STALE_MS) {
      return 0.0
    }
    return java.lang.Double.longBitsToDouble(localAudioLevelBits.get()).coerceIn(0.0, 1.0)
  }

  private fun updateLocalAudioLevel(pcm16: ByteArray) {
    val sampleCount = pcm16.size / 2
    if (sampleCount <= 0) return
    var sumSquares = 0.0
    var i = 0
    val limit = sampleCount * 2
    while (i < limit) {
      val lo = pcm16[i].toInt() and 0xFF
      val hi = pcm16[i + 1].toInt()
      val sample = ((hi shl 8) or lo).toShort().toDouble() / 32768.0
      sumSquares += sample * sample
      i += 2
    }
    val rms = sqrt(sumSquares / sampleCount).coerceIn(0.0, 1.0)
    localAudioLevelBits.set(java.lang.Double.doubleToRawLongBits(rms))
    localAudioLevelTimestampMs.set(SystemClock.elapsedRealtime())
  }

  @Volatile
  private var appContext: Context? = null

  @Volatile
  private var isPeerConnectionFactoryInitialized = false

  @Volatile
  private var _eglBase: EglBase? = null

  @Volatile
  private var _factory: PeerConnectionFactory? = null

  private val eglLock = Any()
  private val initLock = Any()

  fun initialize(context: Context) {
    appContext = context.applicationContext
  }

  fun warmUpAsync() {
    if (appContext == null || _factory != null) return
    if (!hasScheduledWarmUp.compareAndSet(false, true)) return
    signalingExecutor.execute {
      try {
        factory
      } catch (_: Throwable) {
        hasScheduledWarmUp.set(false)
      }
    }
  }

  fun requireContext(): Context {
    return appContext
      ?: throw IllegalStateException(
        "NitroUI WebRTC has not been initialized. Ensure WebRTCInitializer is registered in package.json."
      )
  }

  val eglBase: EglBase
    get() {
      _eglBase?.let { return it }
      synchronized(eglLock) {
        _eglBase?.let { return it }
        val created = EglBase.create()
        _eglBase = created
        return created
      }
    }

  val factory: PeerConnectionFactory
    get() {
      _factory?.let { return it }
      synchronized(initLock) {
        _factory?.let { return it }
        val ctx = requireContext()
        if (!isPeerConnectionFactoryInitialized) {
          val initOptions = PeerConnectionFactory.InitializationOptions.builder(ctx)
            .setEnableInternalTracer(false)
            .createInitializationOptions()
          PeerConnectionFactory.initialize(initOptions)
          isPeerConnectionFactoryInitialized = true
        }

        val sharedContext = eglBase.eglBaseContext
        val encoderFactory = DefaultVideoEncoderFactory(sharedContext, true, true)
        val decoderFactory = DefaultVideoDecoderFactory(sharedContext)
        val audioDeviceModule = JavaAudioDeviceModule.builder(ctx)
          .setUseHardwareAcousticEchoCanceler(true)
          .setUseHardwareNoiseSuppressor(true)
          .setSamplesReadyCallback { audioSamples ->
            if (!hasAudioObservers.get()) return@setSamplesReadyCallback
            val pcmData = audioSamples.data
            if (localAudioLevelListenerCount > 0) {
              updateLocalAudioLevel(pcmData)
            }
            if (audioProcessors.isNotEmpty()) {
              processAudioSamples(
                "*",
                pcmData,
                audioSamples.sampleRate,
                audioSamples.channelCount
              )
            }
          }
          .createAudioDeviceModule()

        val created = PeerConnectionFactory.builder()
          .setAudioDeviceModule(audioDeviceModule)
          .setVideoEncoderFactory(encoderFactory)
          .setVideoDecoderFactory(decoderFactory)
          .createPeerConnectionFactory()

        desiredMicrophoneMute?.let { muted ->
          try { audioDeviceModule.setMicrophoneMute(muted) } catch (_: Throwable) {}
        }
        desiredSpeakerMute?.let { muted ->
          try { audioDeviceModule.setSpeakerMute(muted) } catch (_: Throwable) {}
        }
        retainedAudioDeviceModule = audioDeviceModule
        _factory = created
        return created
      }
    }

  fun adjustPeerConnections(delta: Int) {
    synchronized(callRegistryLock) {
      val newCount = activePeerConnections.updateAndGet { (it + delta).coerceAtLeast(0) }
      val listeners = collectConnectionCountListenersLocked()
      if (listeners.isNotEmpty()) {
        dispatchSpiEvent { listeners.forEach { it.onActivePeerConnectionCountChanged(newCount) } }
      }
    }
  }

  fun adjustVideoTracks(delta: Int) {
    activeVideoTracks.updateAndGet { (it + delta).coerceAtLeast(0) }
  }

  fun adjustAudioTracks(delta: Int) {
    activeAudioTracks.updateAndGet { (it + delta).coerceAtLeast(0) }
  }

  fun adjustDataChannels(delta: Int) {
    activeDataChannels.updateAndGet { (it + delta).coerceAtLeast(0) }
  }

  fun adjustVideoViews(delta: Int) {
    activeVideoViews.updateAndGet { (it + delta).coerceAtLeast(0) }
  }

  fun debugSnapshot(): WebRTCDebugStats {
    return WebRTCDebugStats(
      chromiumMilestone = CHROMIUM_MILESTONE,
      platformEngine = "Chromium WebRTC (Android)",
      supportsNativeFrameEncryption = supportsE2EEHooks,
      supportsNativeAudioProcessing = supportsNativeAudioProcessing,
      activePeerConnections = activePeerConnections.get().toDouble(),
      activeVideoTracks = activeVideoTracks.get().toDouble(),
      activeAudioTracks = activeAudioTracks.get().toDouble(),
      activeDataChannels = activeDataChannels.get().toDouble(),
      activeVideoViews = activeVideoViews.get().toDouble()
    )
  }
}
