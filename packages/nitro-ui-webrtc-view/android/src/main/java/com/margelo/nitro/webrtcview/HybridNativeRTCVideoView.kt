package com.margelo.nitro.webrtcview

import android.app.PictureInPictureParams
import android.os.Build
import android.util.Rational
import com.margelo.nitro.core.Callback
import com.margelo.nitro.core.Promise
import com.margelo.nitro.core.callAndForget
import com.margelo.nitro.renderer.AndroidHost
import com.margelo.nitro.renderer.NativeView
import com.margelo.nitro.renderer.ViewOperations
import com.margelo.nitro.renderer.ViewState
import com.margelo.nitro.webrtc.spi.NitroRegistrationToken
import com.margelo.nitro.webrtc.spi.NitroWebRTCSPI
import java.io.File
import java.util.UUID
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean

class HybridNativeRTCVideoView
private constructor(
  private val hostView: RTCVideoHostView,
  override val nativeState: ViewState,
) : HybridNativeRTCVideoViewSpec(), NativeView, ViewOperations by nativeState {
  private val disposed = AtomicBoolean(false)
  private var sinkToken: NitroRegistrationToken? = null

  override var trackId: String? = null
    set(value) {
      if (disposed.get()) return
      if (field == value) return
      detachCurrentTrack()
      field = value
      if (!value.isNullOrEmpty()) {
        sinkToken = NitroWebRTCSPI.attachVideoSink(value, hostView)
      }
    }

  override var mirror: Boolean = false
    set(value) {
      field = value
      hostView.setMirror(value)
    }

  override var objectFit: VideoFit = VideoFit.COVER
    set(value) {
      field = value
      hostView.setVideoFit(value)
    }

  override var androidRenderMode: AndroidRenderMode = AndroidRenderMode.TEXTURE
    set(value) {
      field = value
      hostView.setRenderMode(value)
    }

  override var enablePiP: Boolean = false

  override var onFirstFrameRendered: Callback<() -> Unit>? = null
  override var onVideoSizeChanged: Callback<(VideoDimensions) -> Unit>? = null

  init {
    nativeState.bind(this)
    NitroWebRTCSPI.adjustActiveVideoViews(1)
    hostView.onFirstFrameCallback = {
      onFirstFrameRendered?.callAndForget()
    }
    hostView.onVideoSizeCallback = { width, height, rotation ->
      onVideoSizeChanged?.callAndForget(
        VideoDimensions(
          width = width.toDouble(),
          height = height.toDouble(),
          rotation = rotation.toDouble()
        )
      )
    }
  }

  override val memorySize: Long
    get() = 65536L

  override fun dispose() {
    if (disposed.compareAndSet(false, true)) {
      onFirstFrameRendered = null
      onVideoSizeChanged = null
      hostView.onFirstFrameCallback = null
      hostView.onVideoSizeCallback = null
      detachCurrentTrack()
      hostView.teardownRenderer()
      NitroWebRTCSPI.adjustActiveVideoViews(-1)
    }
    super.dispose()
  }

  override fun startPiP(): Promise<Unit> {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) {
      return Promise.rejected(UnsupportedOperationException("Android PiP requires API 26+."))
    }
    val activity = NitroWebRTCSPI.currentActivity
      ?: return Promise.rejected(IllegalStateException("No active Activity for Picture-in-Picture."))
    val (videoW, videoH) = hostView.lastVideoDimensions()
    val aspectRatio = computePiPAspectRatio(videoW, videoH)
    val promise = Promise<Unit>()
    activity.runOnUiThread {
      try {
        val params = PictureInPictureParams.Builder()
          .setAspectRatio(aspectRatio)
          .build()
        activity.enterPictureInPictureMode(params)
        promise.resolve(Unit)
      } catch (error: Throwable) {
        promise.reject(error)
      }
    }
    return promise
  }

  override fun stopPiP(): Promise<Unit> {
    return Promise.resolved(Unit)
  }

  override fun captureFrameToFile(): Promise<String> {
    return Promise.parallel(snapshotExecutor) {
      val png = hostView.capturePNGBytes()
        ?: throw IllegalStateException("No video frame has been rendered yet.")
      val outFile = File(NitroWebRTCSPI.appContext.cacheDir, "webrtc-frame-${UUID.randomUUID()}.png")
      outFile.writeBytes(png)
      outFile.absolutePath
    }
  }

  private fun detachCurrentTrack() {
    sinkToken?.cancel()
    sinkToken = null
    hostView.resetFrameState()
  }

  companion object : HybridNativeRTCVideoViewSpec.Companion {
    private val snapshotExecutor = Executors.newFixedThreadPool(2) { r ->
      Thread(r, "NitroWebRTC-Snapshot").apply { isDaemon = true }
    }

    private fun computePiPAspectRatio(width: Int, height: Int): Rational {
      if (width <= 0 || height <= 0) {
        return Rational(16, 9)
      }
      val ratio = width.toDouble() / height.toDouble()
      // Android enforces aspect ratio within [1 / 2.39, 2.39].
      return when {
        ratio < 0.42 -> Rational(42, 100)
        ratio > 2.38 -> Rational(238, 100)
        else -> Rational(width, height)
      }
    }

    override fun constructor(): HybridNativeRTCVideoView {
      val view = RTCVideoHostView(AndroidHost.context)
      return HybridNativeRTCVideoView(view, ViewState(view))
    }
  }
}
