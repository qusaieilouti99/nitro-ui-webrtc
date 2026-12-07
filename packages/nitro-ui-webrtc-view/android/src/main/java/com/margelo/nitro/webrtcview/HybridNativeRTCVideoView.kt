package com.margelo.nitro.webrtcview

import com.margelo.nitro.core.Callback
import com.margelo.nitro.core.Promise
import com.margelo.nitro.core.callAndForget
import com.margelo.nitro.renderer.AndroidHost
import com.margelo.nitro.renderer.NativeView
import com.margelo.nitro.renderer.ViewOperations
import com.margelo.nitro.renderer.ViewState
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

  override var trackId: String? = null
    set(value) {
      if (disposed.get()) return
      if (field == value) return
      field = value
      hostView.setTrackId(value)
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

  override var onFirstFrameRendered: Callback<() -> Unit>? = null
  override var onVideoSizeChanged: Callback<(VideoDimensions) -> Unit>? = null

  init {
    nativeState.bind(this)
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
      hostView.dispose()
    }
    super.dispose()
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

  companion object : HybridNativeRTCVideoViewSpec.Companion {
    private val snapshotExecutor = Executors.newFixedThreadPool(2) { r ->
      Thread(r, "NitroWebRTC-Snapshot").apply { isDaemon = true }
    }

    override fun constructor(): HybridNativeRTCVideoView {
      val view = RTCVideoHostView(AndroidHost.context)
      return HybridNativeRTCVideoView(view, ViewState(view))
    }
  }
}
