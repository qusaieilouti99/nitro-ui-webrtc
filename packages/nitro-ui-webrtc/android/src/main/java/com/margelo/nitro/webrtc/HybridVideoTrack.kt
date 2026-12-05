package com.margelo.nitro.webrtc

import android.content.Context
import android.hardware.camera2.CameraCharacteristics
import android.hardware.camera2.CameraManager
import com.margelo.nitro.core.Callback
import com.margelo.nitro.core.Promise
import com.margelo.nitro.core.callAndForget
import org.webrtc.Camera1Enumerator
import org.webrtc.Camera2Enumerator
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
  isLocalSource: Boolean = capturer != null,
  private var onStopCallback: (() -> Unit)? = null,
  initialHasTorch: Boolean = false,
  initialMaxZoom: Double = 1.0,
) : HybridVideoTrackSpec() {
  override val isLocal: Boolean = isLocalSource

  private val cachedId: String = nativeVideoTrack.id()
  @Volatile private var _enabled: Boolean = nativeVideoTrack.enabled()
  @Volatile private var _readyState: TrackReadyState =
    WebRTCConverters.toTrackReadyState(nativeVideoTrack.state())

  private val lock = Any()
  private var isStopped = false
  private var hasUnregistered = false
  private var torchEnabled = false
  private var cachedHasTorch = initialHasTorch
  private var cachedMaxZoom = initialMaxZoom.coerceAtLeast(1.0)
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
    get() = cachedId

  override val kind: MediaKind
    get() = MediaKind.VIDEO

  override val label: String
    get() = synchronized(lock) {
      currentDeviceName ?: when {
        capturer != null -> "Local Camera"
        isLocal -> "Local Video"
        else -> "Remote Video"
      }
    }

  override val muted: Boolean
    get() = !_enabled

  override val readyState: TrackReadyState
    get() = _readyState

  override var enabled: Boolean
    get() = _enabled
    set(value) {
      val previous = _enabled
      _enabled = value
      try {
        nativeVideoTrack.setEnabled(value)
      } catch (_: Throwable) {
      }
      if (previous != value) {
        emitMuteChange(!value)
      }
    }

  override fun stop() {
    val listenersToNotify: List<Callback<() -> Unit>>
    val capturerToStop: CameraVideoCapturer?
    val helperToDispose: SurfaceTextureHelper?
    val sourceToDispose: VideoSource?
    val stopHandler: (() -> Unit)?
    val shouldUnregister: Boolean

    synchronized(lock) {
      if (isStopped) return
      isStopped = true
      _readyState = TrackReadyState.ENDED
      _enabled = false
      shouldUnregister = !hasUnregistered
      hasUnregistered = true
      capturerToStop = capturer
      helperToDispose = surfaceTextureHelper
      sourceToDispose = videoSource
      stopHandler = onStopCallback
      capturer = null
      surfaceTextureHelper = null
      videoSource = null
      onStopCallback = null
      listenersToNotify = endedListeners.values.toList()
      endedListeners.clear()
      muteListeners.clear()
    }

    try {
      nativeVideoTrack.setEnabled(false)
    } catch (_: Throwable) {
    }

    if (shouldUnregister) {
      WebRTCEngine.unregisterVideoTrack(cachedId)
      WebRTCEngine.adjustVideoTracks(-1)
    }

    if (stopHandler != null) {
      try {
        stopHandler.invoke()
      } catch (_: Throwable) {
      }
    }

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

  override fun dispose() {
    if (isLocal) {
      stop()
    } else {
      val shouldUnregister: Boolean
      synchronized(lock) {
        shouldUnregister = !hasUnregistered
        hasUnregistered = true
        endedListeners.clear()
        muteListeners.clear()
      }
      if (shouldUnregister) {
        WebRTCEngine.unregisterVideoTrack(cachedId)
        WebRTCEngine.adjustVideoTracks(-1)
      }
    }
    super.dispose()
  }

  override fun addOnEndedListener(listener: Callback<() -> Unit>): ListenerSubscription {
    val alreadyStopped: Boolean
    var listenerId = 0L
    synchronized(lock) {
      alreadyStopped = isStopped
      if (!alreadyStopped) {
        listenerId = nextListenerId++
        endedListeners[listenerId] = listener
      }
    }
    if (alreadyStopped) {
      listener.callAndForget()
      return ListenerSubscription(Callback.native {})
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
      VideoTrackSettings(
        width = currentWidth.toDouble(),
        height = currentHeight.toDouble(),
        fps = currentFps.toDouble(),
        facing = if (capturer != null) currentFacing else null,
        deviceId = currentDeviceName,
        zoom = 1.0,
        minZoom = 1.0,
        maxZoom = cachedMaxZoom,
        hasTorch = cachedHasTorch,
        torchEnabled = torchEnabled
      )
    }
  }

  override fun switchCamera(): Promise<Unit> {
    val activeCapturer = synchronized(lock) { capturer }
      ?: return Promise.rejected(
        IllegalStateException("Cannot switchCamera() on a non-camera, remote, or stopped VideoTrack.")
      )

    val promise = Promise<Unit>()
    activeCapturer.switchCamera(object : CameraVideoCapturer.CameraSwitchHandler {
      override fun onCameraSwitchDone(isFrontCamera: Boolean) {
        val newFacing = if (isFrontCamera) CameraFacing.FRONT else CameraFacing.BACK
        synchronized(lock) {
          currentFacing = newFacing
          torchEnabled = false
        }
        refreshCameraMetadataAsync(isFrontCamera)
        promise.resolve(Unit)
      }

      override fun onCameraSwitchError(errorDescription: String?) {
        promise.reject(RuntimeException(errorDescription ?: "Failed to switch camera."))
      }
    })
    return promise
  }

  override fun setZoom(zoom: Double): Promise<Unit> {
    val hasCapturer = synchronized(lock) { capturer != null }
    if (!hasCapturer) {
      return Promise.rejected(
        IllegalStateException("Zoom is only available on local camera VideoTracks.")
      )
    }
    return Promise.rejected(
      UnsupportedOperationException("Camera2 zoom control requires a custom Camera2Session hook; coming in v0.2.")
    )
  }

  override fun setTorch(enabled: Boolean): Promise<Unit> {
    return Promise.parallel(WebRTCEngine.captureExecutor) {
      val cameraId = synchronized(lock) {
        if (capturer == null) null else currentDeviceName
      } ?: throw IllegalStateException("Torch is only available on local camera VideoTracks.")
      val manager = WebRTCEngine.requireContext().getSystemService(Context.CAMERA_SERVICE) as CameraManager
      manager.setTorchMode(cameraId, enabled)
      synchronized(lock) { torchEnabled = enabled }
    }
  }

  private fun refreshCameraMetadataAsync(isFrontCamera: Boolean) {
    WebRTCEngine.captureExecutor.execute {
      try {
        val ctx = WebRTCEngine.requireContext()
        val enumerator = if (Camera2Enumerator.isSupported(ctx)) {
          Camera2Enumerator(ctx)
        } else {
          Camera1Enumerator(false)
        }
        val matchedName = enumerator.deviceNames.firstOrNull {
          enumerator.isFrontFacing(it) == isFrontCamera
        }
        val (hasFlash, maxZoomRatio) = queryCamera2Capabilities(ctx, matchedName)
        synchronized(lock) {
          if (!isStopped) {
            if (matchedName != null) {
              currentDeviceName = matchedName
            }
            cachedHasTorch = hasFlash
            cachedMaxZoom = maxZoomRatio
          }
        }
      } catch (_: Throwable) {
      }
    }
  }

  override fun applyConstraints(constraints: VideoConstraints): Promise<Unit> {
    val activeCapturer = synchronized(lock) { capturer }
      ?: return Promise.rejected(
        IllegalStateException("Cannot applyConstraints() on a non-camera, remote, or stopped VideoTrack.")
      )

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

  companion object : HybridVideoTrackSpec.Companion {
    internal fun queryCamera2Capabilities(ctx: Context, cameraId: String?): Pair<Boolean, Double> {
      if (cameraId == null) return Pair(false, 1.0)
      return try {
        val manager = ctx.getSystemService(Context.CAMERA_SERVICE) as CameraManager
        val chars = manager.getCameraCharacteristics(cameraId)
        val flash = chars.get(CameraCharacteristics.FLASH_INFO_AVAILABLE) == true
        val maxZoom = chars.get(CameraCharacteristics.SCALER_AVAILABLE_MAX_DIGITAL_ZOOM)?.toDouble() ?: 1.0
        Pair(flash, maxZoom.coerceAtLeast(1.0))
      } catch (_: Throwable) {
        Pair(false, 1.0)
      }
    }
  }
}
