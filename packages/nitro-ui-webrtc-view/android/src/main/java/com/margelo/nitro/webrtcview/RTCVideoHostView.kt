package com.margelo.nitro.webrtcview

import android.content.Context
import android.graphics.Bitmap
import android.graphics.SurfaceTexture
import android.view.Gravity
import android.view.TextureView
import android.widget.FrameLayout
import com.margelo.nitro.webrtc.WebRTCEngine
import org.webrtc.EglBase
import org.webrtc.EglRenderer
import org.webrtc.GlRectDrawer
import org.webrtc.RendererCommon
import org.webrtc.SurfaceViewRenderer
import org.webrtc.VideoFrame
import org.webrtc.VideoSink
import java.io.ByteArrayOutputStream
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean

internal class RTCVideoHostView(context: Context) : FrameLayout(context), VideoSink {
  private var currentMode: AndroidRenderMode = AndroidRenderMode.TEXTURE
  private var isMirrored = false
  private var videoFit: VideoFit = VideoFit.COVER

  private var textureView: TextureView? = null
  private var eglRenderer: EglRenderer? = null
  private var surfaceRenderer: SurfaceViewRenderer? = null

  private val firstFrameEmitted = AtomicBoolean(false)
  @Volatile private var lastWidth = 0
  @Volatile private var lastHeight = 0
  @Volatile private var lastRotation = 0

  var onFirstFrameCallback: (() -> Unit)? = null
  var onVideoSizeCallback: ((Int, Int, Int) -> Unit)? = null

  init {
    setupRenderer(currentMode)
  }

  fun setRenderMode(mode: AndroidRenderMode) {
    if (mode == currentMode) return
    currentMode = mode
    teardownRenderer()
    setupRenderer(mode)
  }

  fun setMirror(mirror: Boolean) {
    isMirrored = mirror
    eglRenderer?.setMirror(mirror)
    surfaceRenderer?.setMirror(mirror)
  }

  fun setVideoFit(fit: VideoFit) {
    videoFit = fit
    surfaceRenderer?.setScalingType(
      if (fit == VideoFit.CONTAIN) RendererCommon.ScalingType.SCALE_ASPECT_FIT
      else RendererCommon.ScalingType.SCALE_ASPECT_FILL
    )
    updateTextureAspectRatio()
  }

  fun resetFrameState() {
    firstFrameEmitted.set(false)
    lastWidth = 0
    lastHeight = 0
    lastRotation = 0
    eglRenderer?.clearImage()
    surfaceRenderer?.clearImage()
  }

  fun capturePNGBytes(): ByteArray? {
    val renderer = eglRenderer
    if (renderer != null) {
      var captured: Bitmap? = null
      val latch = CountDownLatch(1)
      renderer.addFrameListener({ bitmap ->
        captured = bitmap
        latch.countDown()
      }, 1.0f)
      latch.await(1500, TimeUnit.MILLISECONDS)
      val bmp = captured ?: return null
      val out = ByteArrayOutputStream()
      bmp.compress(Bitmap.CompressFormat.PNG, 100, out)
      return out.toByteArray()
    }

    val surface = surfaceRenderer
    if (surface != null) {
      var captured: Bitmap? = null
      val latch = CountDownLatch(1)
      surface.addFrameListener({ bitmap ->
        captured = bitmap
        latch.countDown()
      }, 1.0f)
      latch.await(1500, TimeUnit.MILLISECONDS)
      val bmp = captured ?: return null
      val out = ByteArrayOutputStream()
      bmp.compress(Bitmap.CompressFormat.PNG, 100, out)
      return out.toByteArray()
    }

    return null
  }

  override fun onFrame(frame: VideoFrame) {
    val width = frame.rotatedWidth
    val height = frame.rotatedHeight
    val rotation = frame.rotation

    if (width != lastWidth || height != lastHeight || rotation != lastRotation) {
      lastWidth = width
      lastHeight = height
      lastRotation = rotation
      post {
        updateTextureAspectRatio()
        onVideoSizeCallback?.invoke(width, height, rotation)
      }
    }

    if (firstFrameEmitted.compareAndSet(false, true)) {
      post { onFirstFrameCallback?.invoke() }
    }

    eglRenderer?.onFrame(frame)
    surfaceRenderer?.onFrame(frame)
  }

  override fun onSizeChanged(w: Int, h: Int, oldw: Int, oldh: Int) {
    super.onSizeChanged(w, h, oldw, oldh)
    updateTextureAspectRatio()
  }

  override fun onDetachedFromWindow() {
    super.onDetachedFromWindow()
    eglRenderer?.pauseVideo()
  }

  override fun onAttachedToWindow() {
    super.onAttachedToWindow()
    eglRenderer?.disableFpsReduction()
  }

  private fun setupRenderer(mode: AndroidRenderMode) {
    val sharedContext = WebRTCEngine.eglBase.eglBaseContext
    when (mode) {
      AndroidRenderMode.TEXTURE -> {
        val renderer = EglRenderer("NitroWebRTC-Texture")
        renderer.init(sharedContext, EglBase.CONFIG_PLAIN, GlRectDrawer())
        renderer.setMirror(isMirrored)

        val tv = TextureView(context).apply {
          isOpaque = false
          surfaceTextureListener = object : TextureView.SurfaceTextureListener {
            override fun onSurfaceTextureAvailable(surface: SurfaceTexture, width: Int, height: Int) {
              renderer.createEglSurface(surface)
              updateTextureAspectRatio()
            }
            override fun onSurfaceTextureSizeChanged(surface: SurfaceTexture, width: Int, height: Int) {
              updateTextureAspectRatio()
            }
            override fun onSurfaceTextureDestroyed(surface: SurfaceTexture): Boolean {
              val latch = CountDownLatch(1)
              renderer.releaseEglSurface { latch.countDown() }
              try {
                latch.await(500, TimeUnit.MILLISECONDS)
              } catch (_: InterruptedException) {
              }
              return true
            }
            override fun onSurfaceTextureUpdated(surface: SurfaceTexture) {}
          }
        }

        eglRenderer = renderer
        textureView = tv
        addView(
          tv,
          LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.MATCH_PARENT, Gravity.CENTER)
        )
      }
      AndroidRenderMode.SURFACE -> {
        val sv = SurfaceViewRenderer(context)
        sv.init(sharedContext, null)
        sv.setMirror(isMirrored)
        sv.setEnableHardwareScaler(true)
        sv.setScalingType(
          if (videoFit == VideoFit.CONTAIN) RendererCommon.ScalingType.SCALE_ASPECT_FIT
          else RendererCommon.ScalingType.SCALE_ASPECT_FILL
        )
        surfaceRenderer = sv
        addView(
          sv,
          LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.MATCH_PARENT, Gravity.CENTER)
        )
      }
    }
  }

  private fun teardownRenderer() {
    removeAllViews()
    eglRenderer?.release()
    eglRenderer = null
    textureView = null
    surfaceRenderer?.release()
    surfaceRenderer = null
  }

  private fun updateTextureAspectRatio() {
    val renderer = eglRenderer ?: return
    val viewWidth = width
    val viewHeight = height
    if (viewWidth <= 0 || viewHeight <= 0) return

    val viewAspect = viewWidth.toFloat() / viewHeight.toFloat()
    if (videoFit == VideoFit.COVER || lastWidth <= 0 || lastHeight <= 0) {
      renderer.setLayoutAspectRatio(viewAspect)
    } else {
      val videoAspect = lastWidth.toFloat() / lastHeight.toFloat()
      renderer.setLayoutAspectRatio(videoAspect)
    }
  }
}
