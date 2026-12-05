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
import com.margelo.nitro.webrtc.spi.NitroRegistrationToken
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
  private val isViewCounted = AtomicBoolean(false)

  private var currentMode: AndroidRenderMode = AndroidRenderMode.TEXTURE
  private var isWindowAttached = false
  private var isDisposed = false
  private var currentTrackId: String? = null
  private var sinkToken: NitroRegistrationToken? = null

  @Volatile private var isMirrored = false
  @Volatile private var videoFit: VideoFit = VideoFit.COVER

  @Volatile private var textureView: TextureView? = null
  @Volatile private var eglRenderer: EglRenderer? = null
  @Volatile private var surfaceRenderer: SurfaceViewRenderer? = null

  private val firstFrameEmitted = AtomicBoolean(false)
  @Volatile private var lastWidth = 0
  @Volatile private var lastHeight = 0
  @Volatile private var lastRotation = 0

  var onFirstFrameCallback: (() -> Unit)? = null
  var onVideoSizeCallback: ((Int, Int, Int) -> Unit)? = null

  fun lastVideoDimensions(): Pair<Int, Int> = Pair(lastWidth, lastHeight)

  fun setTrackId(trackId: String?) {
    val oldToken: NitroRegistrationToken?
    val trackToAttach: String?
    synchronized(lifecycleLock) {
      if (isDisposed) return
      if (currentTrackId == trackId) return
      currentTrackId = trackId
      oldToken = sinkToken
      sinkToken = null
      trackToAttach = if (isWindowAttached && !trackId.isNullOrEmpty()) trackId else null
    }
    oldToken?.cancel()
    resetFrameState()
    if (trackToAttach != null) {
      attachSinkForTrack(trackToAttach)
    }
  }

  fun setRenderMode(mode: AndroidRenderMode) {
    val shouldRecreate: Boolean
    synchronized(lifecycleLock) {
      if (isDisposed || mode == currentMode) return
      currentMode = mode
      shouldRecreate = isWindowAttached
    }
    if (shouldRecreate) {
      teardownRendererOnly()
      setupRenderer(mode)
    }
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

  fun dispose() {
    teardownSession(markDisposed = true)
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
    teardownSession(markDisposed = false)
  }

  override fun onAttachedToWindow() {
    super.onAttachedToWindow()
    val modeToSetup: AndroidRenderMode
    val trackToAttach: String?
    synchronized(lifecycleLock) {
      if (isDisposed) return
      isWindowAttached = true
      if (isViewCounted.compareAndSet(false, true)) {
        NitroWebRTCSPI.adjustActiveVideoViews(1)
      }
      modeToSetup = currentMode
      trackToAttach = if (sinkToken == null && !currentTrackId.isNullOrEmpty()) {
        currentTrackId
      } else {
        null
      }
    }
    setupRenderer(modeToSetup)
    synchronized(lifecycleLock) {
      eglRenderer?.disableFpsReduction()
      surfaceRenderer?.disableFpsReduction()
    }
    if (trackToAttach != null) {
      attachSinkForTrack(trackToAttach)
    }
  }

  private fun attachSinkForTrack(trackId: String) {
    val token = NitroWebRTCSPI.attachVideoSink(trackId, this)
    val staleToken: NitroRegistrationToken?
    synchronized(lifecycleLock) {
      if (isDisposed || !isWindowAttached || currentTrackId != trackId) {
        staleToken = token
      } else {
        staleToken = sinkToken
        sinkToken = token
      }
    }
    staleToken?.cancel()
  }

  private fun setupRenderer(mode: AndroidRenderMode) {
    runOnUiThread {
      val sharedContext = NitroWebRTCSPI.sharedEglBase.eglBaseContext
      synchronized(lifecycleLock) {
        if (isDisposed || !isWindowAttached || currentMode != mode) return@runOnUiThread
        if (eglRenderer != null || surfaceRenderer != null) return@runOnUiThread

        when (mode) {
          AndroidRenderMode.TEXTURE -> {
            val renderer = EglRenderer("NitroWebRTC-Texture")
            renderer.init(sharedContext, EglBase.CONFIG_PLAIN, GlRectDrawer())
            renderer.setMirror(isMirrored)

            val tv = TextureView(context).apply {
              isOpaque = true
              surfaceTextureListener = object : TextureView.SurfaceTextureListener {
                override fun onSurfaceTextureAvailable(surface: SurfaceTexture, width: Int, height: Int) {
                  if (eglRenderer === renderer) {
                    renderer.createEglSurface(surface)
                    updateTextureAspectRatio()
                  }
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
            addView(
              tv,
              0,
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
              0,
              LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.MATCH_PARENT, Gravity.CENTER)
            )
          }
        }
      }
    }
  }

  private fun teardownSession(markDisposed: Boolean) {
    val oldToken: NitroRegistrationToken?
    val oldTextureView: TextureView?
    val oldEglRenderer: EglRenderer?
    val oldSurfaceRenderer: SurfaceViewRenderer?

    synchronized(lifecycleLock) {
      if (markDisposed) {
        isDisposed = true
        currentTrackId = null
      }
      isWindowAttached = false
      if (isViewCounted.compareAndSet(true, false)) {
        NitroWebRTCSPI.adjustActiveVideoViews(-1)
      }
      oldToken = sinkToken
      sinkToken = null
      oldTextureView = textureView
      oldEglRenderer = eglRenderer
      oldSurfaceRenderer = surfaceRenderer
      textureView = null
      eglRenderer = null
      surfaceRenderer = null
    }

    oldToken?.cancel()
    firstFrameEmitted.set(false)
    lastWidth = 0
    lastHeight = 0
    lastRotation = 0

    releaseViewsAndRenderers(oldTextureView, oldEglRenderer, oldSurfaceRenderer)
  }

  private fun teardownRendererOnly() {
    val oldTextureView: TextureView?
    val oldEglRenderer: EglRenderer?
    val oldSurfaceRenderer: SurfaceViewRenderer?

    synchronized(lifecycleLock) {
      oldTextureView = textureView
      oldEglRenderer = eglRenderer
      oldSurfaceRenderer = surfaceRenderer
      textureView = null
      eglRenderer = null
      surfaceRenderer = null
    }

    releaseViewsAndRenderers(oldTextureView, oldEglRenderer, oldSurfaceRenderer)
  }

  private fun releaseViewsAndRenderers(
    oldTextureView: TextureView?,
    oldEglRenderer: EglRenderer?,
    oldSurfaceRenderer: SurfaceViewRenderer?,
  ) {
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
        // Keep surfaceTextureListener attached during removeView so onSurfaceTextureDestroyed
        // releases the EGLSurface before releasing the SurfaceTexture.
        if (oldTextureView != null) {
          removeView(oldTextureView)
          oldTextureView.surfaceTextureListener = null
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
