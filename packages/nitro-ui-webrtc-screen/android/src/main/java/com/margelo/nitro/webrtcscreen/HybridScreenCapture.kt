package com.margelo.nitro.webrtcscreen

import android.app.Activity
import android.content.Context
import android.content.Intent
import android.media.projection.MediaProjection
import android.media.projection.MediaProjectionManager
import android.os.Build
import com.margelo.nitro.core.Callback
import com.margelo.nitro.core.Promise
import com.margelo.nitro.core.callAndForget
import com.margelo.nitro.webrtc.WebRTCEngine
import com.margelo.nitro.webrtc.WebRTCInitializer
import org.webrtc.ScreenCapturerAndroid
import org.webrtc.SurfaceTextureHelper
import org.webrtc.VideoSource
import org.webrtc.VideoTrack as NativeVideoTrack
import java.util.UUID

class HybridScreenCapture : HybridScreenCaptureSpec() {
  companion object : HybridScreenCaptureSpec.Companion {
    private val lock = Any()
    private var currentState: ScreenCaptureState = ScreenCaptureState.IDLE
    private var activeTrackId: String? = null
    private var lastError: String? = null
    private var capturer: ScreenCapturerAndroid? = null
    private var helper: SurfaceTextureHelper? = null
    private var videoSource: VideoSource? = null
    private var videoTrack: NativeVideoTrack? = null
    private var nextListenerId = 1L
    private val listeners = LinkedHashMap<Long, Callback<(ScreenCaptureStatus) -> Unit>>()

    @Volatile
    private var pendingProjectionIntent: Intent? = null

    /**
     * Call from your host `Activity.onActivityResult` after the MediaProjection permission dialog
     * succeeds, then invoke `ScreenCapture.startCapture(...)`.
     */
    fun provideMediaProjectionResult(resultCode: Int, data: Intent?) {
      if (resultCode == Activity.RESULT_OK && data != null) {
        pendingProjectionIntent = data
      }
    }

    override fun isSupported(): Boolean {
      return Build.VERSION.SDK_INT >= Build.VERSION_CODES.LOLLIPOP
    }

    override fun getStatus(): ScreenCaptureStatus = snapshotStatus()

    override fun startCapture(options: ScreenCaptureOptions): Promise<ScreenCaptureStatus> {
      val ctx = WebRTCEngine.requireContext()
      val projectionIntent = pendingProjectionIntent
      if (projectionIntent == null) {
        val activity = WebRTCInitializer.currentActivity?.get()
        if (activity != null) {
          val manager = ctx.getSystemService(Context.MEDIA_PROJECTION_SERVICE) as MediaProjectionManager
          activity.runOnUiThread {
            @Suppress("DEPRECATION")
            activity.startActivityForResult(manager.createScreenCaptureIntent(), 0x5753)
          }
        }
        val msg = "MediaProjection permission requested. Pass result to HybridScreenCapture.provideMediaProjectionResult() and retry."
        updateStatus(ScreenCaptureState.STARTING, null, msg)
        return Promise.resolved(snapshotStatus())
      }

      return Promise.parallel(WebRTCEngine.captureExecutor) {
        ScreenCaptureForegroundService.start(ctx)
        val width = options.width?.toInt() ?: 1280
        val height = options.height?.toInt() ?: 720
        val fps = options.fps?.toInt() ?: 30

        val screenCapturer = ScreenCapturerAndroid(projectionIntent, object : MediaProjection.Callback() {
          override fun onStop() {
            stopInternal()
          }
        })
        val surfaceHelper = SurfaceTextureHelper.create(
          "NitroWebRTC-ScreenCapture",
          WebRTCEngine.eglBase.eglBaseContext
        )
        val factory = WebRTCEngine.factory
        val source = factory.createVideoSource(true)
        screenCapturer.initialize(surfaceHelper, ctx, source.capturerObserver)
        screenCapturer.startCapture(width, height, fps)

        val trackId = "screen-${UUID.randomUUID()}"
        val track = factory.createVideoTrack(trackId, source)
        WebRTCEngine.registerVideoTrack(track)

        synchronized(lock) {
          capturer = screenCapturer
          helper = surfaceHelper
          videoSource = source
          videoTrack = track
        }

        updateStatus(ScreenCaptureState.CAPTURING, trackId, null)
        snapshotStatus()
      }
    }

    override fun stopCapture(): Promise<Unit> {
      return Promise.parallel(WebRTCEngine.captureExecutor) {
        stopInternal()
      }
    }

    override fun addOnStatusChangeListener(
      listener: Callback<(ScreenCaptureStatus) -> Unit>
    ): ListenerSubscription {
      val id = synchronized(lock) {
        val next = nextListenerId++
        listeners[next] = listener
        next
      }
      return ListenerSubscription(Callback.native {
        synchronized(lock) { listeners.remove(id) }
      })
    }

    private fun stopInternal() {
      val oldCapturer: ScreenCapturerAndroid?
      val oldHelper: SurfaceTextureHelper?
      val oldSource: VideoSource?
      val oldTrackId: String?

      synchronized(lock) {
        oldCapturer = capturer
        oldHelper = helper
        oldSource = videoSource
        oldTrackId = activeTrackId
        capturer = null
        helper = null
        videoSource = null
        videoTrack = null
      }

      if (oldTrackId != null) {
        WebRTCEngine.unregisterVideoTrack(oldTrackId)
      }
      try { oldCapturer?.stopCapture() } catch (_: Throwable) {}
      try { oldCapturer?.dispose() } catch (_: Throwable) {}
      try { oldHelper?.dispose() } catch (_: Throwable) {}
      try { oldSource?.dispose() } catch (_: Throwable) {}
      try { ScreenCaptureForegroundService.stop(WebRTCEngine.requireContext()) } catch (_: Throwable) {}

      updateStatus(ScreenCaptureState.STOPPED, null, null)
    }

    private fun snapshotStatus(): ScreenCaptureStatus {
      return synchronized(lock) {
        ScreenCaptureStatus(
          state = currentState,
          isSupported = isSupported(),
          activeTrackId = activeTrackId,
          errorMessage = lastError
        )
      }
    }

    private fun updateStatus(state: ScreenCaptureState, trackId: String?, error: String?) {
      val status: ScreenCaptureStatus
      val activeListeners: List<Callback<(ScreenCaptureStatus) -> Unit>>
      synchronized(lock) {
        currentState = state
        activeTrackId = trackId
        lastError = error
        status = ScreenCaptureStatus(
          state = currentState,
          isSupported = isSupported(),
          activeTrackId = activeTrackId,
          errorMessage = lastError
        )
        activeListeners = listeners.values.toList()
      }
      activeListeners.forEach { it.callAndForget(status) }
    }
  }
}
