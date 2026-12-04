package com.margelo.nitro.webrtc

import android.content.Context
import org.webrtc.DefaultVideoDecoderFactory
import org.webrtc.DefaultVideoEncoderFactory
import org.webrtc.EglBase
import org.webrtc.PeerConnectionFactory
import org.webrtc.audio.JavaAudioDeviceModule
import org.webrtc.VideoFrame
import org.webrtc.VideoTrack as NativeVideoTrack
import java.lang.ref.WeakReference
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicInteger

/**
 * Process-wide singleton managing the upstream Chromium WebRTC factory, a single shared
 * `EglBase` OpenGL context (preventing multi-view EGL OOM crashes), dedicated off-main-thread
 * executors, and live resource counters.
 */
object WebRTCEngine {
  const val CHROMIUM_MILESTONE = "M150"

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
  private val videoTrackRegistry = ConcurrentHashMap<String, WeakReference<NativeVideoTrack>>()
  private val frameProcessors = ConcurrentHashMap<String, (VideoFrame) -> VideoFrame>()
  private val audioProcessors = ConcurrentHashMap<String, (ByteArray, Int, Int) -> Unit>()

  fun registerVideoTrack(track: NativeVideoTrack) {
    videoTrackRegistry[track.id()] = WeakReference(track)
  }

  fun unregisterVideoTrack(trackId: String) {
    videoTrackRegistry.remove(trackId)
    frameProcessors.remove(trackId)
  }

  fun findVideoTrack(trackId: String): NativeVideoTrack? {
    return videoTrackRegistry[trackId]?.get()
  }

  fun setFrameProcessor(trackId: String, processor: ((VideoFrame) -> VideoFrame)?) {
    if (processor == null) {
      frameProcessors.remove(trackId)
    } else {
      frameProcessors[trackId] = processor
    }
  }

  fun processCapturedFrame(trackId: String, frame: VideoFrame): VideoFrame {
    val proc = frameProcessors[trackId] ?: frameProcessors["*"] ?: return frame
    return proc(frame)
  }

  fun setAudioProcessor(trackId: String, processor: ((ByteArray, Int, Int) -> Unit)?) {
    if (processor == null) {
      audioProcessors.remove(trackId)
    } else {
      audioProcessors[trackId] = processor
    }
  }

  fun processAudioSamples(trackId: String, pcm16: ByteArray, sampleRate: Int, channels: Int) {
    val proc = audioProcessors[trackId] ?: audioProcessors["*"] ?: return
    proc(pcm16, sampleRate, channels)
  }

  @Volatile
  private var appContext: Context? = null

  @Volatile
  private var isPeerConnectionFactoryInitialized = false

  @Volatile
  private var _eglBase: EglBase? = null

  @Volatile
  private var _factory: PeerConnectionFactory? = null

  private val initLock = Any()

  fun initialize(context: Context) {
    appContext = context.applicationContext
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
      synchronized(initLock) {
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
            if (audioProcessors.isNotEmpty()) {
              processAudioSamples(
                "*",
                audioSamples.data,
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
    val hasE2EEHooks = try {
      org.webrtc.RtpSender::class.java.getMethod(
        "setNitroFrameEncryptorBridge",
        Long::class.javaPrimitiveType
      )
      true
    } catch (_: NoSuchMethodException) {
      false
    }
    return WebRTCDebugStats(
      chromiumMilestone = CHROMIUM_MILESTONE,
      platformEngine = "Chromium WebRTC (Android)",
      supportsNativeFrameEncryption = hasE2EEHooks,
      activePeerConnections = activePeerConnections.get().toDouble(),
      activeVideoTracks = activeVideoTracks.get().toDouble(),
      activeAudioTracks = activeAudioTracks.get().toDouble(),
      activeDataChannels = activeDataChannels.get().toDouble(),
      activeVideoViews = activeVideoViews.get().toDouble()
    )
  }
}
