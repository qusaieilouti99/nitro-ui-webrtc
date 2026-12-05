package com.margelo.nitro.webrtc

import android.content.Context
import android.os.SystemClock
import org.webrtc.DefaultVideoDecoderFactory
import org.webrtc.DefaultVideoEncoderFactory
import org.webrtc.EglBase
import org.webrtc.PeerConnectionFactory
import org.webrtc.VideoFrame
import org.webrtc.VideoTrack as NativeVideoTrack
import org.webrtc.audio.JavaAudioDeviceModule
import java.lang.ref.WeakReference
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
 * executors, composable frame/audio processor chains, and live resource counters.
 */
object WebRTCEngine {
  const val CHROMIUM_MILESTONE = "M150"
  private const val DEFAULT_PROCESSOR_KEY = "__default__"
  private const val LOCAL_AUDIO_STALE_MS = 300L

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
  private val videoTrackRegistry = ConcurrentHashMap<String, WeakReference<NativeVideoTrack>>()
  private val videoTrackRefCounts = HashMap<String, Int>()
  private val trackStopHandlers = ConcurrentHashMap<String, () -> Unit>()

  private val processorLock = Any()
  private val frameProcessorChains = HashMap<String, LinkedHashMap<String, (VideoFrame) -> VideoFrame>>()
  private val frameProcessorSnapshots = ConcurrentHashMap<String, List<(VideoFrame) -> VideoFrame>>()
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

  @JvmStatic
  private external fun nativeResolveCryptorBridge(token: Long): Long

  fun resolveCryptorBridge(token: Long): Long? {
    if (token == 0L) return null
    val resolved = nativeResolveCryptorBridge(token)
    return if (resolved == 0L) null else resolved
  }

  fun registerVideoTrack(track: NativeVideoTrack) {
    val id = track.id()
    synchronized(registryLock) {
      videoTrackRegistry[id] = WeakReference(track)
      videoTrackRefCounts[id] = (videoTrackRefCounts[id] ?: 0) + 1
    }
  }

  fun unregisterVideoTrack(trackId: String) {
    val shouldEvict: Boolean
    synchronized(registryLock) {
      val remaining = (videoTrackRefCounts[trackId] ?: 1) - 1
      if (remaining <= 0) {
        videoTrackRefCounts.remove(trackId)
        videoTrackRegistry.remove(trackId)
        trackStopHandlers.remove(trackId)
        shouldEvict = true
      } else {
        videoTrackRefCounts[trackId] = remaining
        shouldEvict = false
      }
    }
    if (shouldEvict) {
      clearFrameProcessors(trackId)
    }
  }

  fun findVideoTrack(trackId: String): NativeVideoTrack? {
    return videoTrackRegistry[trackId]?.get()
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
    synchronized(processorLock) {
      val chain = frameProcessorChains.getOrPut(trackId) { LinkedHashMap() }
      chain[processorId] = processor
      frameProcessorSnapshots[trackId] = chain.values.toList()
      hasActiveFrameProcessors = frameProcessorSnapshots.isNotEmpty()
    }
  }

  fun removeFrameProcessor(trackId: String, processorId: String) {
    synchronized(processorLock) {
      val chain = frameProcessorChains[trackId] ?: return
      chain.remove(processorId)
      if (chain.isEmpty()) {
        frameProcessorChains.remove(trackId)
        frameProcessorSnapshots.remove(trackId)
      } else {
        frameProcessorSnapshots[trackId] = chain.values.toList()
      }
      hasActiveFrameProcessors = frameProcessorSnapshots.isNotEmpty()
    }
  }

  private fun clearFrameProcessors(trackId: String) {
    synchronized(processorLock) {
      frameProcessorChains.remove(trackId)
      frameProcessorSnapshots.remove(trackId)
      hasActiveFrameProcessors = frameProcessorSnapshots.isNotEmpty()
    }
  }

  fun processCapturedFrame(trackId: String, frame: VideoFrame): VideoFrame {
    if (!hasActiveFrameProcessors) return frame
    val specific = frameProcessorSnapshots[trackId]
    val wildcard = if (trackId != "*") frameProcessorSnapshots["*"] else null
    if (specific.isNullOrEmpty() && wildcard.isNullOrEmpty()) return frame

    var current = frame
    if (specific != null) {
      for (proc in specific) {
        val next = proc(current)
        if (next !== current && current !== frame) {
          current.release()
        }
        current = next
      }
    }
    if (wildcard != null) {
      for (proc in wildcard) {
        val next = proc(current)
        if (next !== current && current !== frame) {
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
