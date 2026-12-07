package com.margelo.nitro.webrtcscreen

import android.app.Activity
import android.content.Context
import android.content.Intent
import android.media.projection.MediaProjection
import android.media.projection.MediaProjectionManager
import android.os.Build
import androidx.activity.ComponentActivity
import androidx.activity.result.ActivityResultLauncher
import androidx.activity.result.contract.ActivityResultContracts
import com.margelo.nitro.core.Callback
import com.margelo.nitro.core.Promise
import com.margelo.nitro.core.callAndForget
import com.margelo.nitro.webrtc.spi.NitroExternalVideoSource
import com.margelo.nitro.webrtc.spi.NitroVideoFrame
import com.margelo.nitro.webrtc.spi.NitroWebRTCSPI
import org.webrtc.CapturerObserver
import org.webrtc.ScreenCapturerAndroid
import org.webrtc.SurfaceTextureHelper
import org.webrtc.VideoFrame
import java.util.UUID
import java.util.concurrent.atomic.AtomicReference

class HybridScreenCapture : HybridScreenCaptureSpec() {
  companion object : HybridScreenCaptureSpec.Companion {
    private val lock = Any()
    private var currentState: ScreenCaptureState = ScreenCaptureState.IDLE
    private var activeTrackId: String? = null
    private var lastError: String? = null
    private var activeAudioCaptured: Boolean = false
    private var activeAudioWarning: String? = null
    private var capturer: ScreenCapturerAndroid? = null
    private var helper: SurfaceTextureHelper? = null
    private var externalSource: NitroExternalVideoSource? = null
    private var audioCapturer: ScreenAudioController? = null
    private var nextListenerId = 1L
    private val listeners = LinkedHashMap<Long, Callback<(ScreenCaptureStatus) -> Unit>>()

    // Single-use legacy slot only for backwards compatibility if a caller still uses
    // provideMediaProjectionResult; consumed once and never reused across sessions.
    private val legacyProjectionIntent = AtomicReference<Intent?>(null)

    /**
     * @deprecated No longer required. `ScreenCapture.startCapture(...)` now registers a
     * zero-boilerplate one-shot `ActivityResultLauncher` via `activity.activityResultRegistry`
     * and resolves a single Promise end-to-end.
     */
    @Deprecated(
      message = "No longer required. startCapture() handles MediaProjection consent automatically via ActivityResultRegistry."
    )
    fun provideMediaProjectionResult(resultCode: Int, data: Intent?) {
      if (resultCode == Activity.RESULT_OK && data != null) {
        legacyProjectionIntent.set(data)
      }
    }

    override fun isSupported(): Boolean {
      return Build.VERSION.SDK_INT >= Build.VERSION_CODES.LOLLIPOP
    }

    override fun isAudioCaptureSupported(): Boolean {
      return Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q &&
        NitroWebRTCSPI.supportsNativeAudioProcessing
    }

    override fun getStatus(): ScreenCaptureStatus = snapshotStatus()

    override fun setAudioGain(gain: Double) {
      val clamped = ScreenAudioSupport.clampGain(gain)
      val activeAudio = synchronized(lock) { audioCapturer }
      activeAudio?.setGain(clamped)
    }

    override fun setAudioMuted(muted: Boolean) {
      val activeAudio = synchronized(lock) { audioCapturer }
      activeAudio?.setMuted(muted)
    }

    override fun startCapture(options: ScreenCaptureOptions): Promise<ScreenCaptureStatus> {
      val ctx = NitroWebRTCSPI.appContext
      val promise = Promise<ScreenCaptureStatus>()

      // Consume any legacy one-shot intent once without caching/reusing across sessions.
      val legacyIntent = legacyProjectionIntent.getAndSet(null)
      if (legacyIntent != null) {
        updateStatus(ScreenCaptureState.STARTING, null, null)
        NitroWebRTCSPI.captureExecutor.execute {
          startWithConsentIntent(ctx, legacyIntent, options, promise)
        }
        return promise
      }

      val activity = NitroWebRTCSPI.currentActivity as? ComponentActivity
      if (activity == null) {
        val msg = "No active ComponentActivity available to request MediaProjection consent."
        updateStatus(ScreenCaptureState.ERROR, null, msg)
        promise.reject(IllegalStateException(msg))
        return promise
      }

      updateStatus(ScreenCaptureState.STARTING, null, null)

      activity.runOnUiThread {
        val launcherRef = AtomicReference<ActivityResultLauncher<Intent>?>(null)
        try {
          val requestKey = "nitro-webrtc-screen-${UUID.randomUUID()}"
          val launcher = activity.activityResultRegistry.register(
            requestKey,
            ActivityResultContracts.StartActivityForResult()
          ) { result ->
            launcherRef.getAndSet(null)?.unregister()
            val consentIntent = result.data
            if (result.resultCode != Activity.RESULT_OK || consentIntent == null) {
              updateStatus(ScreenCaptureState.IDLE, null, null)
              promise.reject(IllegalStateException("User denied MediaProjection screen capture permission."))
              return@register
            }

            // Android 14+ single-use token compliance: consume consentIntent once on the capture thread.
            NitroWebRTCSPI.captureExecutor.execute {
              startWithConsentIntent(ctx, consentIntent, options, promise)
            }
          }
          launcherRef.set(launcher)

          val manager = ctx.getSystemService(Context.MEDIA_PROJECTION_SERVICE) as MediaProjectionManager
          launcher.launch(manager.createScreenCaptureIntent())
        } catch (error: Throwable) {
          launcherRef.getAndSet(null)?.unregister()
          val msg = error.message ?: "Failed to launch MediaProjection consent prompt."
          updateStatus(ScreenCaptureState.ERROR, null, msg)
          promise.reject(error)
        }
      }

      return promise
    }

    override fun stopCapture(): Promise<Unit> {
      return Promise.parallel(NitroWebRTCSPI.captureExecutor) {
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

    private fun startWithConsentIntent(
      ctx: Context,
      consentIntent: Intent,
      options: ScreenCaptureOptions,
      promise: Promise<ScreenCaptureStatus>
    ) {
      // Tear down any previous capture session before starting a fresh one.
      stopInternal(emitStopped = false)

      var localCapturer: ScreenCapturerAndroid? = null
      var localHelper: SurfaceTextureHelper? = null
      var localExternalSource: NitroExternalVideoSource? = null
      var localAudioCapturer: ScreenAudioController? = null
      var foregroundStarted = false

      try {
        // Wait until startForeground(..., FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION) has actually
        // completed before creating the MediaProjection session (required on Android 14+).
        ScreenCaptureForegroundService.startAndAwait(ctx, 5000L)
        foregroundStarted = true

        val width = (options.width?.toInt() ?: 1280).coerceAtLeast(16)
        val height = (options.height?.toInt() ?: 720).coerceAtLeast(16)
        val fps = (options.fps?.toInt() ?: 30).coerceAtLeast(1)

        val sourceRef = AtomicReference<NitroExternalVideoSource?>(null)
        val source = NitroWebRTCSPI.createExternalVideoSource(
          width = width,
          height = height,
          fps = fps,
          isScreencast = true,
        ) {
          NitroWebRTCSPI.captureExecutor.execute {
            stopInternal(emitStopped = true, expectedSource = sourceRef.get())
          }
        }
        sourceRef.set(source)
        localExternalSource = source
        val trackId = source.trackId

        val screenCapturer = ScreenCapturerAndroid(consentIntent, object : MediaProjection.Callback() {
          override fun onStop() {
            // Never block the main thread during teardown.
            NitroWebRTCSPI.captureExecutor.execute {
              stopInternal(emitStopped = true, expectedSource = sourceRef.get())
            }
          }

          override fun onCapturedContentResize(resizedWidth: Int, resizedHeight: Int) {
            if (resizedWidth > 0 && resizedHeight > 0) {
              NitroWebRTCSPI.captureExecutor.execute {
                val activeCapturer: ScreenCapturerAndroid?
                val activeSource: NitroExternalVideoSource?
                synchronized(lock) {
                  if (externalSource === sourceRef.get()) {
                    activeCapturer = capturer
                    activeSource = externalSource
                  } else {
                    activeCapturer = null
                    activeSource = null
                  }
                }
                try {
                  activeCapturer?.changeCaptureFormat(resizedWidth, resizedHeight, fps)
                  activeSource?.updateSettings(resizedWidth, resizedHeight, fps)
                } catch (_: Throwable) {
                }
              }
            }
          }
        })
        localCapturer = screenCapturer

        val surfaceHelper = SurfaceTextureHelper.create(
          "NitroWebRTC-ScreenCapture",
          NitroWebRTCSPI.sharedEglBase.eglBaseContext
        )
        localHelper = surfaceHelper

        val observer = object : CapturerObserver {
          override fun onCapturerStarted(success: Boolean) {}

          override fun onCapturerStopped() {}

          override fun onFrameCaptured(frame: VideoFrame) {
            source.pushFrame(NitroVideoFrame(frame))
          }
        }

        screenCapturer.initialize(surfaceHelper, ctx, observer)
        screenCapturer.startCapture(width, height, fps)

        // ScreenCapturerAndroid.startCapture initializes mediaProjection synchronously.
        // Audio playback capture failures are non-fatal: video sharing still succeeds cleanly.
        val audioResult = ScreenAudioSupport.tryStart(
          ctx = ctx,
          mediaProjection = screenCapturer.mediaProjection,
          options = options,
        )
        localAudioCapturer = audioResult.capturer

        synchronized(lock) {
          capturer = screenCapturer
          helper = surfaceHelper
          externalSource = source
          audioCapturer = audioResult.capturer
          activeAudioCaptured = audioResult.audioCaptured
          activeAudioWarning = audioResult.audioWarning
        }

        updateStatus(ScreenCaptureState.CAPTURING, trackId, null)
        promise.resolve(snapshotStatus())
      } catch (error: Throwable) {
        try { localAudioCapturer?.stop() } catch (_: Throwable) {}
        try { localExternalSource?.end() } catch (_: Throwable) {}
        try { localCapturer?.stopCapture() } catch (_: Throwable) {}
        try { localCapturer?.dispose() } catch (_: Throwable) {}
        try { localHelper?.dispose() } catch (_: Throwable) {}
        if (foregroundStarted) {
          ScreenCaptureForegroundService.stop(ctx)
        }
        val msg = error.message ?: "Failed to start Android screen capture."
        updateStatus(ScreenCaptureState.ERROR, null, msg)
        promise.reject(error)
      }
    }

    private fun stopInternal(
      emitStopped: Boolean = true,
      expectedSource: NitroExternalVideoSource? = null,
    ) {
      val oldCapturer: ScreenCapturerAndroid?
      val oldHelper: SurfaceTextureHelper?
      val oldExternalSource: NitroExternalVideoSource?
      val oldAudioCapturer: ScreenAudioController?

      synchronized(lock) {
        if (expectedSource != null && externalSource !== expectedSource) {
          return
        }
        oldCapturer = capturer
        oldHelper = helper
        oldExternalSource = externalSource
        oldAudioCapturer = audioCapturer
        capturer = null
        helper = null
        externalSource = null
        audioCapturer = null
        activeAudioCaptured = false
        activeAudioWarning = null
      }

      // Stop AudioPlaybackCapture BEFORE disposing ScreenCapturerAndroid (which stops MediaProjection).
      try { oldAudioCapturer?.stop() } catch (_: Throwable) {}
      try { oldExternalSource?.end() } catch (_: Throwable) {}
      try { oldCapturer?.stopCapture() } catch (_: Throwable) {}
      try { oldCapturer?.dispose() } catch (_: Throwable) {}
      try { oldHelper?.dispose() } catch (_: Throwable) {}
      try { ScreenCaptureForegroundService.stop(NitroWebRTCSPI.appContext) } catch (_: Throwable) {}

      if (emitStopped) {
        updateStatus(ScreenCaptureState.STOPPED, null, null)
      }
    }

    private fun snapshotStatus(): ScreenCaptureStatus {
      return synchronized(lock) {
        ScreenCaptureStatus(
          state = currentState,
          isSupported = isSupported(),
          activeTrackId = activeTrackId,
          errorMessage = lastError,
          audioCaptured = activeAudioCaptured,
          audioWarning = activeAudioWarning,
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
        if (state == ScreenCaptureState.IDLE ||
            state == ScreenCaptureState.STOPPED ||
            state == ScreenCaptureState.ERROR) {
          activeAudioCaptured = false
          activeAudioWarning = null
        }
        status = ScreenCaptureStatus(
          state = currentState,
          isSupported = isSupported(),
          activeTrackId = activeTrackId,
          errorMessage = lastError,
          audioCaptured = activeAudioCaptured,
          audioWarning = activeAudioWarning,
        )
        activeListeners = listeners.values.toList()
      }
      activeListeners.forEach { it.callAndForget(status) }
    }
  }
}
