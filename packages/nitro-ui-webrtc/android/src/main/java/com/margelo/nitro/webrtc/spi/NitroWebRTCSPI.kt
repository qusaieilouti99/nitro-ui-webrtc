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

/**
 * Versioned Android SPI facade shared between `nitro-ui-webrtc` core and companion packages
 * (video view, GPU processors, screen capture, custom sources).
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
}
