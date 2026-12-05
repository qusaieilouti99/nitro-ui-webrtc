package com.margelo.nitro.webrtc

import android.content.Context
import android.os.SystemClock
import com.margelo.nitro.webrtc.spi.NitroExternalVideoSource
import com.margelo.nitro.webrtc.spi.NitroRegistrationToken
import com.margelo.nitro.webrtc.spi.NitroVideoFrame
import com.margelo.nitro.webrtc.spi.NitroVideoFrameProcessor
import com.margelo.nitro.webrtc.spi.NitroVideoProcessResult
import com.margelo.nitro.webrtc.spi.NitroVideoProcessorStage
import com.margelo.nitro.webrtc.spi.NitroVideoSink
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
  @Volatile
  private var localAudioLevelListenerCount = 0
  private val hasAudioObservers = AtomicBoolean(false)
  private val audioProcessors = ConcurrentHashMap<String, (ByteArray, Int, Int) -> Unit>()

  private val localAudioLevelBits = AtomicLong(0L)
  private val localAudioLevelTimestampMs = AtomicLong(0L)

  private val hasScheduledWarmUp = AtomicBoolean(false)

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

        audioDeviceModule.release()
        _factory = created
        return created
      }
    }

  fun adjustPeerConnections(delta: Int) {
    activePeerConnections.updateAndGet { (it + delta).coerceAtLeast(0) }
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
      activePeerConnections = activePeerConnections.get().toDouble(),
      activeVideoTracks = activeVideoTracks.get().toDouble(),
      activeAudioTracks = activeAudioTracks.get().toDouble(),
      activeDataChannels = activeDataChannels.get().toDouble(),
      activeVideoViews = activeVideoViews.get().toDouble()
    )
  }
}
