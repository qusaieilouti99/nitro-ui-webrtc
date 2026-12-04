package com.margelo.nitro.webrtc

import android.content.Context
import android.hardware.camera2.CameraCharacteristics
import android.hardware.camera2.CameraManager
import com.margelo.nitro.core.Callback
import com.margelo.nitro.core.Promise
import com.margelo.nitro.core.callAndForget
import org.webrtc.CameraVideoCapturer
import org.webrtc.SurfaceTextureHelper
import org.webrtc.VideoSource
import org.webrtc.VideoTrack as NativeVideoTrack

class HybridVideoTrack(
  internal val nativeVideoTrack: NativeVideoTrack,
  private var capturer: CameraVideoCapturer? = null,
  private var surfaceTextureHelper: SurfaceTextureHelper? = null,
  private var videoSource: VideoSource? = null,
  private var currentDeviceName: String? = null,
  private var currentFacing: CameraFacing = CameraFacing.FRONT,
  private var currentWidth: Int = 1280,
  private var currentHeight: Int = 720,
  private var currentFps: Int = 30,
) : HybridVideoTrackSpec() {
  override val isLocal: Boolean = capturer != null

  private val lock = Any()
  private var isStopped = false
  private var torchEnabled = false
  private var nextListenerId = 1L
  private val endedListeners = LinkedHashMap<Long, Callback<() -> Unit>>()
  private val muteListeners = LinkedHashMap<Long, Callback<(Boolean) -> Unit>>()

  init {
    WebRTCEngine.registerVideoTrack(nativeVideoTrack)
    WebRTCEngine.adjustVideoTracks(1)
  }

  override val memorySize: Long
    get() = 4096L

  override val id: String
    get() = nativeVideoTrack.id()

  override val kind: MediaKind
    get() = MediaKind.VIDEO

  override val label: String
    get() = synchronized(lock) {
      currentDeviceName ?: if (isLocal) "Local Camera" else "Remote Video"
    }

  override val muted: Boolean
    get() = !nativeVideoTrack.enabled()

  override val readyState: TrackReadyState
    get() = synchronized(lock) {
      if (isStopped) TrackReadyState.ENDED
      else WebRTCConverters.toTrackReadyState(nativeVideoTrack.state())
    }

  override var enabled: Boolean
    get() = nativeVideoTrack.enabled()
    set(value) {
      val previous = nativeVideoTrack.enabled()
      nativeVideoTrack.setEnabled(value)
      if (previous != value) {
        emitMuteChange(!value)
      }
    }

  override fun stop() {
    val listenersToNotify: List<Callback<() -> Unit>>
    val capturerToStop: CameraVideoCapturer?
    val helperToDispose: SurfaceTextureHelper?
    val sourceToDispose: VideoSource?

    synchronized(lock) {
      if (isStopped) return
      isStopped = true
      capturerToStop = capturer
      helperToDispose = surfaceTextureHelper
      sourceToDispose = videoSource
      capturer = null
      surfaceTextureHelper = null
      videoSource = null
      listenersToNotify = endedListeners.values.toList()
      endedListeners.clear()
      muteListeners.clear()
    }

    nativeVideoTrack.setEnabled(false)
    WebRTCEngine.unregisterVideoTrack(nativeVideoTrack.id())
    WebRTCEngine.adjustVideoTracks(-1)

    if (capturerToStop != null || helperToDispose != null || sourceToDispose != null) {
      WebRTCEngine.captureExecutor.execute {
        try {
          capturerToStop?.stopCapture()
        } catch (_: Throwable) {
        }
        try {
          capturerToStop?.dispose()
        } catch (_: Throwable) {
        }
        try {
          helperToDispose?.dispose()
        } catch (_: Throwable) {
        }
        try {
          sourceToDispose?.dispose()
        } catch (_: Throwable) {
        }
      }
    }

    listenersToNotify.forEach { it.callAndForget() }
  }

  override fun addOnEndedListener(listener: Callback<() -> Unit>): ListenerSubscription {
    val listenerId: Long
    synchronized(lock) {
      if (isStopped) {
        listener.callAndForget()
        return ListenerSubscription(Callback.native {})
      }
      listenerId = nextListenerId++
      endedListeners[listenerId] = listener
    }
    return ListenerSubscription(Callback.native {
      synchronized(lock) {
        endedListeners.remove(listenerId)
      }
    })
  }

  override fun addOnMuteChangeListener(listener: Callback<(Boolean) -> Unit>): ListenerSubscription {
    val listenerId = synchronized(lock) {
      val id = nextListenerId++
      muteListeners[id] = listener
      id
    }
    return ListenerSubscription(Callback.native {
      synchronized(lock) {
        muteListeners.remove(listenerId)
      }
    })
  }

  override fun getSettings(): VideoTrackSettings {
    return synchronized(lock) {
      val (hasFlash, maxZoomRatio) = queryCamera2Capabilities(currentDeviceName)
      VideoTrackSettings(
        width = currentWidth.toDouble(),
        height = currentHeight.toDouble(),
        fps = currentFps.toDouble(),
        facing = if (isLocal) currentFacing else null,
        deviceId = currentDeviceName,
        zoom = 1.0,
        minZoom = 1.0,
        maxZoom = maxZoomRatio,
        hasTorch = hasFlash,
        torchEnabled = torchEnabled
      )
    }
  }

  override fun switchCamera(): Promise<Unit> {
    val activeCapturer = synchronized(lock) { capturer }
      ?: return Promise.rejected(IllegalStateException("Cannot switchCamera() on a remote or stopped VideoTrack."))

    val promise = Promise<Unit>()
    activeCapturer.switchCamera(object : CameraVideoCapturer.CameraSwitchHandler {
      override fun onCameraSwitchDone(isFrontCamera: Boolean) {
        synchronized(lock) {
          currentFacing = if (isFrontCamera) CameraFacing.FRONT else CameraFacing.BACK
        }
        promise.resolve(Unit)
      }

      override fun onCameraSwitchError(errorDescription: String?) {
        promise.reject(RuntimeException(errorDescription ?: "Failed to switch camera."))
      }
    })
    return promise
  }

  override fun setZoom(zoom: Double): Promise<Unit> {
    return Promise.rejected(
      UnsupportedOperationException("Camera2 zoom control requires a custom Camera2Session hook; coming in v0.2.")
    )
  }

  override fun setTorch(enabled: Boolean): Promise<Unit> {
    return Promise.parallel(WebRTCEngine.captureExecutor) {
      val cameraId = synchronized(lock) { currentDeviceName }
        ?: throw IllegalStateException("Torch is only available on local camera VideoTracks.")
      val manager = WebRTCEngine.requireContext().getSystemService(Context.CAMERA_SERVICE) as CameraManager
      manager.setTorchMode(cameraId, enabled)
      synchronized(lock) { torchEnabled = enabled }
    }
  }

  private fun queryCamera2Capabilities(cameraId: String?): Pair<Boolean, Double> {
    if (cameraId == null) return Pair(false, 1.0)
    return try {
      val manager = WebRTCEngine.requireContext().getSystemService(Context.CAMERA_SERVICE) as CameraManager
      val chars = manager.getCameraCharacteristics(cameraId)
      val flash = chars.get(CameraCharacteristics.FLASH_INFO_AVAILABLE) == true
      val maxZoom = chars.get(CameraCharacteristics.SCALER_AVAILABLE_MAX_DIGITAL_ZOOM)?.toDouble() ?: 1.0
      Pair(flash, maxZoom.coerceAtLeast(1.0))
    } catch (_: Throwable) {
      Pair(false, 1.0)
    }
  }

  override fun applyConstraints(constraints: VideoConstraints): Promise<Unit> {
    val activeCapturer = synchronized(lock) { capturer }
      ?: return Promise.rejected(IllegalStateException("Cannot applyConstraints() on a remote or stopped VideoTrack."))

    return Promise.parallel(WebRTCEngine.captureExecutor) {
      val targetWidth = constraints.width?.toInt() ?: currentWidth
      val targetHeight = constraints.height?.toInt() ?: currentHeight
      val targetFps = constraints.fps?.toInt() ?: currentFps
      activeCapturer.changeCaptureFormat(targetWidth, targetHeight, targetFps)
      synchronized(lock) {
        currentWidth = targetWidth
        currentHeight = targetHeight
        currentFps = targetFps
      }
    }
  }

  private fun emitMuteChange(isMuted: Boolean) {
    val listeners = synchronized(lock) { muteListeners.values.toList() }
    listeners.forEach { it.callAndForget(isMuted) }
  }

  companion object : HybridVideoTrackSpec.Companion
}
