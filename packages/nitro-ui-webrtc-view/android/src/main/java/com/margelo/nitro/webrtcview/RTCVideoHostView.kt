package com.margelo.nitro.webrtcview

import android.content.Context
import android.graphics.Bitmap
import android.graphics.Matrix
import android.graphics.SurfaceTexture
import android.os.Handler
import android.os.Looper
import android.view.Gravity
import android.view.TextureView
import android.widget.FrameLayout
import com.margelo.nitro.webrtc.spi.NitroVideoFrame
import com.margelo.nitro.webrtc.spi.NitroVideoSink
import com.margelo.nitro.webrtc.spi.NitroWebRTCSPI
import org.webrtc.EglBase
import org.webrtc.EglRenderer
import org.webrtc.GlRectDrawer
import org.webrtc.RendererCommon
import org.webrtc.SurfaceViewRenderer
import java.io.ByteArrayOutputStream
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean

internal class RTCVideoHostView(context: Context) : FrameLayout(context), NitroVideoSink {
  private val lifecycleLock = Any()
  private val mainHandler = Handler(Looper.getMainLooper())

  private var currentMode: AndroidRenderMode = AndroidRenderMode.TEXTURE
  private var isMirrored = false
  private var videoFit: VideoFit = VideoFit.COVER
  private var isTornDown = false

  @Volatile private var textureView: TextureView? = null
  @Volatile private var eglRenderer: EglRenderer? = null
  @Volatile private var surfaceRenderer: SurfaceViewRenderer? = null

  private val firstFrameEmitted = AtomicBoolean(false)
  @Volatile private var lastWidth = 0
  @Volatile private var lastHeight = 0
  @Volatile private var lastRotation = 0

  var onFirstFrameCallback: (() -> Unit)? = null
  var onVideoSizeCallback: ((Int, Int, Int) -> Unit)? = null

  init {
    setupRenderer(currentMode)
  }

  fun lastVideoDimensions(): Pair<Int, Int> = Pair(lastWidth, lastHeight)

  fun setRenderMode(mode: AndroidRenderMode) {
    synchronized(lifecycleLock) {
      if (isTornDown || mode == currentMode) return
      currentMode = mode
    }
    teardownRendererInternal(markDisposed = false)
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

  fun teardownRenderer() {
    teardownRendererInternal(markDisposed = true)
  }

  fun capturePNGBytes(): ByteArray? {
    val renderer = eglRenderer
    if (renderer != null) {
      var captured: Bitmap? = null
      val latch = CountDownLatch(1)
      val listener = EglRenderer.FrameListener { bitmap ->
        captured = bitmap
        latch.countDown()
      }
      renderer.addFrameListener(listener, 1.0f)
      try {
        latch.await(1500, TimeUnit.MILLISECONDS)
      } finally {
        renderer.removeFrameListener(listener)
      }
      val bmp = captured ?: return null
      return try {
        val out = ByteArrayOutputStream()
        bmp.compress(Bitmap.CompressFormat.PNG, 100, out)
        out.toByteArray()
      } finally {
        bmp.recycle()
      }
    }

    val surface = surfaceRenderer
    if (surface != null) {
      var captured: Bitmap? = null
      val latch = CountDownLatch(1)
      val listener = EglRenderer.FrameListener { bitmap ->
        captured = bitmap
        latch.countDown()
      }
      surface.addFrameListener(listener, 1.0f)
      try {
        latch.await(1500, TimeUnit.MILLISECONDS)
      } finally {
        surface.removeFrameListener(listener)
      }
      val bmp = captured ?: return null
      return try {
        val out = ByteArrayOutputStream()
        bmp.compress(Bitmap.CompressFormat.PNG, 100, out)
        out.toByteArray()
      } finally {
        bmp.recycle()
      }
    }

    return null
  }

  override fun onFrame(frame: NitroVideoFrame) {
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

    val nativeFrame = frame.nativeFrame
    eglRenderer?.onFrame(nativeFrame)
    surfaceRenderer?.onFrame(nativeFrame)
  }

  override fun onSizeChanged(w: Int, h: Int, oldw: Int, oldh: Int) {
    super.onSizeChanged(w, h, oldw, oldh)
    updateTextureAspectRatio()
  }

  override fun onDetachedFromWindow() {
    super.onDetachedFromWindow()
    synchronized(lifecycleLock) {
      eglRenderer?.pauseVideo()
      surfaceRenderer?.pauseVideo()
    }
  }

  override fun onAttachedToWindow() {
    super.onAttachedToWindow()
    synchronized(lifecycleLock) {
      eglRenderer?.disableFpsReduction()
      surfaceRenderer?.disableFpsReduction()
    }
  }

  private fun setupRenderer(mode: AndroidRenderMode) {
    val sharedContext = NitroWebRTCSPI.sharedEglBase.eglBaseContext
    synchronized(lifecycleLock) {
      if (isTornDown) return
      if (eglRenderer != null || surfaceRenderer != null) return

      when (mode) {
        AndroidRenderMode.TEXTURE -> {
          val renderer = EglRenderer("NitroWebRTC-Texture")
          renderer.init(sharedContext, EglBase.CONFIG_PLAIN, GlRectDrawer())
          renderer.setMirror(isMirrored)

          val tv = TextureView(context).apply {
            isOpaque = true
            surfaceTextureListener = object : TextureView.SurfaceTextureListener {
              override fun onSurfaceTextureAvailable(surface: SurfaceTexture, width: Int, height: Int) {
                renderer.createEglSurface(surface)
                updateTextureAspectRatio()
              }

              override fun onSurfaceTextureSizeChanged(surface: SurfaceTexture, width: Int, height: Int) {
                updateTextureAspectRatio()
              }

              override fun onSurfaceTextureDestroyed(surface: SurfaceTexture): Boolean {
                try {
                  renderer.releaseEglSurface { surface.release() }
                } catch (_: Throwable) {
                  surface.release()
                }
                return false
              }

              override fun onSurfaceTextureUpdated(surface: SurfaceTexture) {}
            }
          }

          eglRenderer = renderer
          textureView = tv
          runOnUiThread {
            addView(
              tv,
              0,
              LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.MATCH_PARENT, Gravity.CENTER)
            )
          }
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
          runOnUiThread {
            addView(
              sv,
              0,
              LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.MATCH_PARENT, Gravity.CENTER)
            )
          }
        }
      }
    }
  }

  private fun teardownRendererInternal(markDisposed: Boolean) {
    val oldTextureView: TextureView?
    val oldEglRenderer: EglRenderer?
    val oldSurfaceRenderer: SurfaceViewRenderer?

    synchronized(lifecycleLock) {
      if (markDisposed) {
        isTornDown = true
      }
      oldTextureView = textureView
      oldEglRenderer = eglRenderer
      oldSurfaceRenderer = surfaceRenderer
      textureView = null
      eglRenderer = null
      surfaceRenderer = null
    }

    val releaseRenderers = {
      if (oldEglRenderer != null || oldSurfaceRenderer != null) {
        NitroWebRTCSPI.renderExecutor.execute {
          try { oldEglRenderer?.release() } catch (_: Throwable) {}
          try { oldSurfaceRenderer?.release() } catch (_: Throwable) {}
        }
      }
    }

    if (oldTextureView != null || oldSurfaceRenderer != null) {
      runOnUiThread {
        // Remove ONLY our internal video child so React child overlays remain intact.
        if (oldTextureView != null) {
          oldTextureView.surfaceTextureListener = null
          removeView(oldTextureView)
        }
        if (oldSurfaceRenderer != null) {
          removeView(oldSurfaceRenderer)
        }
        releaseRenderers()
      }
    } else {
      releaseRenderers()
    }
  }

  private fun updateTextureAspectRatio() {
    val renderer = eglRenderer ?: return
    val tv = textureView ?: return
    val viewWidth = width
    val viewHeight = height
    if (viewWidth <= 0 || viewHeight <= 0) return

    val viewAspect = viewWidth.toFloat() / viewHeight.toFloat()
    val videoW = lastWidth
    val videoH = lastHeight
    if (videoFit == VideoFit.COVER || videoW <= 0 || videoH <= 0) {
      renderer.setLayoutAspectRatio(viewAspect)
      applyTextureTransform(tv, Matrix())
    } else {
      val videoAspect = videoW.toFloat() / videoH.toFloat()
      renderer.setLayoutAspectRatio(videoAspect)
      val matrix = Matrix()
      if (videoAspect > viewAspect) {
        matrix.setScale(1f, viewAspect / videoAspect, viewWidth / 2f, viewHeight / 2f)
      } else {
        matrix.setScale(videoAspect / viewAspect, 1f, viewWidth / 2f, viewHeight / 2f)
      }
      applyTextureTransform(tv, matrix)
    }
  }

  private fun applyTextureTransform(tv: TextureView, matrix: Matrix) {
    runOnUiThread {
      tv.setTransform(matrix)
      tv.invalidate()
    }
  }

  private fun runOnUiThread(block: () -> Unit) {
    if (Looper.myLooper() == Looper.getMainLooper()) {
      block()
    } else {
      mainHandler.post(block)
    }
  }
}
