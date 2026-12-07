package com.margelo.nitro.webrtc.spi

import android.app.Activity
import android.content.Context
import com.margelo.nitro.webrtc.WebRTCEngine
import com.margelo.nitro.webrtc.WebRTCInitializer
import org.webrtc.EglBase
import org.webrtc.VideoFrame
import java.util.concurrent.ExecutorService

/**
 * Video frame wrapper exposed through Android's `NitroWebRTCSPI` facade, preserving
 * zero-copy access to texture and I420 buffers.
 */
class NitroVideoFrame(
  val nativeFrame: VideoFrame,
) {
  val width: Int
    get() = nativeFrame.buffer.width

  val height: Int
    get() = nativeFrame.buffer.height

  /** Clockwise rotation in degrees: 0, 90, 180, or 270. */
  val rotation: Int
    get() = nativeFrame.rotation

  val timestampNs: Long
    get() = nativeFrame.timestampNs

  val rotatedWidth: Int
    get() = nativeFrame.rotatedWidth

  val rotatedHeight: Int
    get() = nativeFrame.rotatedHeight

  val buffer: VideoFrame.Buffer
    get() = nativeFrame.buffer

  fun retain() {
    nativeFrame.retain()
  }

  fun release() {
    nativeFrame.release()
  }

  fun toI420(): VideoFrame.I420Buffer? = nativeFrame.buffer.toI420()
}

/** Deterministic execution stage for composable video processor chains. */
enum class NitroVideoProcessorStage(val order: Int) {
  PRE_PROCESS(100),
  SEGMENTATION(200),
  EFFECTS(300),
  OVERLAY(400),
  POST_PROCESS(500),
}

/** Deterministic execution stage for composable native `NitroAudioBridge` (`NWA1`) chains. */
enum class NitroAudioStage(val order: Int) {
  PRE_PROCESS(100),
  DENOISE(200),
  MIX(300),
  POST_PROCESS(400),
  TAP(500),
}

/** Output action returned by a [NitroVideoFrameProcessor]. */
sealed class NitroVideoProcessResult {
  data object PassThrough : NitroVideoProcessResult()
  data class Transformed(val frame: NitroVideoFrame) : NitroVideoProcessResult()
  data object Drop : NitroVideoProcessResult()
}

/** Native video frame processor plugged into a local or external video track pipeline. */
interface NitroVideoFrameProcessor {
  fun onAttach(trackId: String) {}
  fun process(frame: NitroVideoFrame): NitroVideoProcessResult
  fun onDetach(trackId: String) {}
}

/** Video frame sink attached to a track via [NitroWebRTCSPI.attachVideoSink]. */
interface NitroVideoSink {
  fun onFrame(frame: NitroVideoFrame)
}

/** Opaque cancellable handle returned for sink and processor registrations. */
interface NitroRegistrationToken {
  fun cancel()
}

/** External video source backed by a live Chromium `VideoSource` + `VideoTrack`. */
interface NitroExternalVideoSource {
  val trackId: String
  fun pushFrame(frame: NitroVideoFrame)
  fun updateSettings(width: Int, height: Int, fps: Int)
  fun end()
}

/** Media kind of a live native track exposed through [NitroWebRTCSPI]. */
enum class NitroMediaKind {
  AUDIO,
  VIDEO,
}

/** Lifecycle state of a live native track exposed through [NitroWebRTCSPI]. */
enum class NitroTrackState {
  LIVE,
  ENDED,
}

/** Immutable snapshot describing a live audio or video track managed by `NitroWebRTC`. */
data class NitroTrackInfo(
  val id: String,
  val kind: NitroMediaKind,
  val isLocal: Boolean,
  val enabled: Boolean,
  val muted: Boolean,
  val readyState: NitroTrackState,
)

/** Observer invoked by [NitroWebRTCSPI] when audio or video tracks start, update, or end. */
interface NitroTrackLifecycleListener {
  fun onTrackAdded(track: NitroTrackInfo) {}
  fun onTrackUpdated(track: NitroTrackInfo) {}
  fun onTrackRemoved(trackId: String, kind: NitroMediaKind) {}
}

/** Observer invoked by [NitroWebRTCSPI] when the number of active PeerConnections changes. */
interface NitroConnectionCountListener {
  fun onActivePeerConnectionCountChanged(count: Int)
}

/**
 * Versioned Android SPI facade shared between `nitro-ui-webrtc` core and companion packages
 * (video view, GPU processors, screen capture, audio processing, Call Manager / PiP).
 */
object NitroWebRTCSPI {
  const val SPI_VERSION: Int = 1

  val sharedEglBase: EglBase
    get() = WebRTCEngine.eglBase

  val renderExecutor: ExecutorService
    get() = WebRTCEngine.renderExecutor

  val captureExecutor: ExecutorService
    get() = WebRTCEngine.captureExecutor

  val appContext: Context
    get() = WebRTCEngine.requireContext()

  val currentActivity: Activity?
    get() = WebRTCInitializer.currentActivity?.get()

  fun adjustActiveVideoViews(delta: Int) {
    WebRTCEngine.adjustVideoViews(delta)
  }

  /**
   * Attaches a [NitroVideoSink] to [trackId]. Automatically binds if [trackId] registers
   * after this call, and immediately detaches when [NitroRegistrationToken.cancel] is invoked.
   */
  fun attachVideoSink(trackId: String, sink: NitroVideoSink): NitroRegistrationToken {
    return WebRTCEngine.attachVideoSink(trackId, sink)
  }

  /** Registers a staged video processor on [trackId] (or `"*"` for all local tracks). */
  fun addVideoProcessor(
    trackId: String,
    id: String,
    stage: NitroVideoProcessorStage,
    processor: NitroVideoFrameProcessor,
  ): NitroRegistrationToken {
    return WebRTCEngine.addVideoProcessor(trackId, id, stage, processor)
  }

  /** Removes a video processor by ([trackId], [id]) and invokes [NitroVideoFrameProcessor.onDetach]. */
  fun removeVideoProcessor(trackId: String, id: String) {
    WebRTCEngine.removeFrameProcessor(trackId, id)
  }

  /** Creates an external video source backed by a live Chromium `VideoSource` + `VideoTrack`. */
  fun createExternalVideoSource(
    width: Int,
    height: Int,
    fps: Int,
    isScreencast: Boolean = true,
    onStop: () -> Unit,
  ): NitroExternalVideoSource {
    return WebRTCEngine.createExternalVideoSource(
      width = width,
      height = height,
      fps = fps,
      isScreencast = isScreencast,
      onStop = onStop,
    )
  }

  /** Returns `true` when the linked Chromium binary exposes `NitroAudioBridge` (`NWA1`) hooks. */
  val supportsNativeAudioProcessing: Boolean
    get() = WebRTCEngine.supportsNativeAudioProcessing

  /** Registers a native `NitroAudioBridge*` (`NWA1`) pointer and returns an opaque handle token. */
  fun registerAudioBridge(rawPtr: Long): Long = WebRTCEngine.registerAudioBridge(rawPtr)

  /** Unregisters a previously registered opaque `NitroAudioBridge` (`NWA1`) handle token. */
  fun unregisterAudioBridge(token: Long) = WebRTCEngine.unregisterAudioBridge(token)

  /**
   * Attaches a registered opaque `NitroAudioBridge` (`NWA1`) token to stage `"default"` at
   * [NitroAudioStage.DENOISE] (200) in Chromium's composite audio pipeline. Pass `0L` to detach
   * stage `"default"` while preserving other attached stages.
   */
  fun setNativeAudioBridge(token: Long) = WebRTCEngine.setNativeAudioBridge(token)

  /**
   * Attaches a registered opaque `NitroAudioBridge` (`NWA1`) handle to the ordered multi-stage
   * composite audio pipeline under [id] at [stage].
   * Replacing an existing [id] atomically swaps the stage without disturbing other stages.
   * Calling [NitroRegistrationToken.cancel] detaches this specific registration.
   */
  fun attachAudioStage(
    id: String,
    stage: NitroAudioStage,
    handle: Long,
  ): NitroRegistrationToken {
    return WebRTCEngine.attachAudioStage(id, stage, handle)
  }

  /** Detaches the audio bridge stage registered under [id], preserving all other stages. */
  fun detachAudioStage(id: String) {
    WebRTCEngine.detachAudioStage(id)
  }

  /** Returns snapshots of all currently live audio tracks (local and remote). */
  fun listAudioTracks(): List<NitroTrackInfo> = WebRTCEngine.listAudioTracks()

  /** Returns snapshots of all currently live video tracks (local and remote). */
  fun listVideoTracks(): List<NitroTrackInfo> = WebRTCEngine.listVideoTracks()

  /** Returns the current number of active (non-closed) PeerConnections. */
  val activePeerConnectionCount: Int
    get() = WebRTCEngine.activePeerConnectionCount()

  /**
   * Subscribes to live track addition, state update, and removal events.
   * The SPI holds [listener] weakly; callers must retain it for as long as desired.
   */
  fun addTrackLifecycleListener(listener: NitroTrackLifecycleListener): NitroRegistrationToken {
    return WebRTCEngine.addTrackLifecycleListener(listener)
  }

  /**
   * Subscribes to changes in the active PeerConnection count.
   * The SPI holds [listener] weakly; callers must retain it for as long as desired.
   */
  fun addConnectionCountListener(listener: NitroConnectionCountListener): NitroRegistrationToken {
    return WebRTCEngine.addConnectionCountListener(listener)
  }

  /**
   * Immediately enables or disables a live audio or video track by [trackId].
   * Returns `true` if the track was found and updated.
   */
  fun setTrackEnabled(trackId: String, enabled: Boolean): Boolean {
    return WebRTCEngine.setTrackEnabled(trackId, enabled)
  }

  /** Immediately enables or disables all live local audio tracks (e.g., native mute action). */
  fun setAllLocalAudioEnabled(enabled: Boolean) {
    WebRTCEngine.setAllLocalAudioEnabled(enabled)
  }

  /** Immediately enables or disables all live local video tracks (e.g., native camera pause). */
  fun setAllLocalVideoEnabled(enabled: Boolean) {
    WebRTCEngine.setAllLocalVideoEnabled(enabled)
  }

  /** Mutes or unmutes Chromium's `JavaAudioDeviceModule` microphone capture directly in native code. */
  fun setMicrophoneMute(muted: Boolean) {
    WebRTCEngine.setMicrophoneMute(muted)
  }

  /** Mutes or unmutes Chromium's `JavaAudioDeviceModule` speaker playout directly in native code. */
  fun setSpeakerMute(muted: Boolean) {
    WebRTCEngine.setSpeakerMute(muted)
  }
}
