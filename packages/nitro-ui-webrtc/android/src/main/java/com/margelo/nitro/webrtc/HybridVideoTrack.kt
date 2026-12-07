package com.margelo.nitro.webrtc

import android.content.Context
import android.hardware.camera2.CameraAccessException
import android.hardware.camera2.CameraCharacteristics
import android.hardware.camera2.CameraManager
import com.margelo.nitro.core.Callback
import com.margelo.nitro.core.Promise
import com.margelo.nitro.core.callAndForget
import com.margelo.nitro.webrtc.spi.NitroMediaKind
import com.margelo.nitro.webrtc.spi.NitroTrackInfo
import com.margelo.nitro.webrtc.spi.NitroTrackState
import org.webrtc.Camera1Enumerator
import org.webrtc.Camera2Enumerator
import org.webrtc.CameraVideoCapturer
import org.webrtc.SurfaceTextureHelper
import org.webrtc.VideoSource
import org.webrtc.VideoTrack as NativeVideoTrack
import kotlin.math.abs

class HybridVideoTrack(
  nativeVideoTrack: NativeVideoTrack,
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
  internal val ownerPcId: Long? = null,
) : HybridVideoTrackSpec() {
  internal val instanceId: Long = WebRTCEngine.nextTrackInstanceId()

  @Volatile
  internal var nativeVideoTrack: NativeVideoTrack = nativeVideoTrack
    private set

  private val ownsNativeJavaHandle: Boolean = (capturer != null || isLocalSource)

  override val isLocal: Boolean = isLocalSource

  private val cachedId: String = nativeVideoTrack.id()
  @Volatile private var _enabled: Boolean = nativeVideoTrack.enabled()
  @Volatile private var _muted: Boolean = false
  @Volatile private var _readyState: TrackReadyState =
    WebRTCConverters.toTrackReadyState(nativeVideoTrack.state())

  private val lock = Any()
  private var isStopped = false
  private var hasUnregistered = false
  private var torchEnabled = false
  private var cachedHasTorch = initialHasTorch
  // Upstream Android Camera2Session does not expose digital zoom control; report honest 1.0x ceiling
  // while preserving hardware query metadata for future engine hooks.
  @Suppress("unused")
  private var hardwareMaxZoom = initialMaxZoom.coerceAtLeast(1.0)
  private var nextListenerId = 1L
  private val endedListeners = LinkedHashMap<Long, Callback<() -> Unit>>()
  private val muteListeners = LinkedHashMap<Long, Callback<(Boolean) -> Unit>>()

  init {
    WebRTCEngine.registerVideoTrack(nativeVideoTrack)
    WebRTCEngine.adjustVideoTracks(1)
    WebRTCEngine.registerManagedVideoTrack(this)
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
    get() = _muted

  override val readyState: TrackReadyState
    get() = _readyState

  override var enabled: Boolean
    get() = _enabled
    set(value) {
      val changed = (_enabled != value)
      _enabled = value
      val track = synchronized(lock) { nativeVideoTrack }
      try {
        if (WebRTCConverters.isTrackAlive(track)) {
          track.setEnabled(value)
        }
      } catch (_: Throwable) {
      }
      if (changed) {
        WebRTCEngine.updateManagedVideoTrack(this)
      }
    }

  internal fun spiTrackInfo(): NitroTrackInfo {
    val state = if (_readyState == TrackReadyState.LIVE) NitroTrackState.LIVE else NitroTrackState.ENDED
    return NitroTrackInfo(
      id = cachedId,
      kind = NitroMediaKind.VIDEO,
      isLocal = isLocal,
      enabled = _enabled,
      muted = _muted,
      readyState = state
    )
  }

  /**
   * Atomically rebinds this wrapper's live Java `VideoTrack` handle when Android libwebrtc
   * disposes previously returned `RtpReceiver`/`RtpTransceiver` track handles during list refresh,
   * and re-attaches active video sinks to the fresh Java handle.
   */
  internal fun updateNativeTrack(freshTrack: NativeVideoTrack) {
    if (!WebRTCConverters.isTrackAlive(freshTrack)) return
    val previousTrack: NativeVideoTrack
    val shouldRebindRegistry: Boolean
    synchronized(lock) {
      if (isStopped) return
      val current = nativeVideoTrack
      if (current === freshTrack) return
      if (ownsNativeJavaHandle && WebRTCConverters.isTrackAlive(current)) {
        return
      }
      previousTrack = current
      nativeVideoTrack = freshTrack
      shouldRebindRegistry = !hasUnregistered
    }
    if (shouldRebindRegistry) {
      WebRTCEngine.rebindVideoTrack(cachedId, previousTrack, freshTrack)
    }
  }

  /** Updates source-driven muted state independently of [enabled] and notifies listeners. */
  internal fun setSourceMuted(muted: Boolean) {
    val changed: Boolean
    synchronized(lock) {
      changed = (_muted != muted)
      _muted = muted
    }
    if (changed) {
      WebRTCEngine.updateManagedVideoTrack(this)
      emitMuteChange(muted)
    }
  }

  /** Propagates dynamic resolution/fps updates from an external SPI video source. */
  internal fun updateExternalSettings(width: Int, height: Int, fps: Int) {
    synchronized(lock) {
      currentWidth = width
      currentHeight = height
      currentFps = fps
    }
  }

  /** Marks this track ended when its backing external SPI video source terminates natively. */
  internal fun notifyExternalEnded() {
    val listenersToNotify: List<Callback<() -> Unit>>
    val shouldUnregister: Boolean
    val trackToDisable: NativeVideoTrack
    synchronized(lock) {
      if (isStopped) return
      isStopped = true
      _readyState = TrackReadyState.ENDED
      _enabled = false
      shouldUnregister = !hasUnregistered
      hasUnregistered = true
      trackToDisable = nativeVideoTrack
      onStopCallback = null
      listenersToNotify = endedListeners.values.toList()
      endedListeners.clear()
      muteListeners.clear()
    }
    try {
      if (WebRTCConverters.isTrackAlive(trackToDisable)) {
        trackToDisable.setEnabled(false)
      }
    } catch (_: Throwable) {
    }
    if (shouldUnregister) {
      WebRTCEngine.unregisterManagedVideoTrack(this)
      WebRTCEngine.unregisterVideoTrack(cachedId, trackToDisable)
      WebRTCEngine.adjustVideoTracks(-1)
    }
    listenersToNotify.forEach { it.callAndForget() }
  }

  override fun stop() {
    val listenersToNotify: List<Callback<() -> Unit>>
    val capturerToStop: CameraVideoCapturer?
    val helperToDispose: SurfaceTextureHelper?
    val sourceToDispose: VideoSource?
    val stopHandler: (() -> Unit)?
    val shouldUnregister: Boolean
    val trackToDisable: NativeVideoTrack

    synchronized(lock) {
      if (isStopped) return
      isStopped = true
      _readyState = TrackReadyState.ENDED
      _enabled = false
      shouldUnregister = !hasUnregistered
      hasUnregistered = true
      trackToDisable = nativeVideoTrack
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
      if (WebRTCConverters.isTrackAlive(trackToDisable)) {
        trackToDisable.setEnabled(false)
      }
    } catch (_: Throwable) {
    }

    if (shouldUnregister) {
      WebRTCEngine.unregisterManagedVideoTrack(this)
      WebRTCEngine.unregisterVideoTrack(cachedId, trackToDisable)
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
    val ownsCameraCapturer = synchronized(lock) { capturer != null }
    if (ownsCameraCapturer) {
      stop()
    } else {
      // Wrapper GC/dispose must NEVER stop an external source (only explicit JS `track.stop()` does).
      val shouldUnregister: Boolean
      val trackToUnregister: NativeVideoTrack
      synchronized(lock) {
        shouldUnregister = !hasUnregistered
        hasUnregistered = true
        trackToUnregister = nativeVideoTrack
        onStopCallback = null
        endedListeners.clear()
        muteListeners.clear()
      }
      if (shouldUnregister) {
        WebRTCEngine.unregisterManagedVideoTrack(this)
        WebRTCEngine.unregisterVideoTrack(cachedId, trackToUnregister)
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
        maxZoom = 1.0,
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
    if (!zoom.isFinite() || zoom < 1.0) {
      return Promise.rejected(
        IllegalArgumentException("Zoom factor must be a finite number >= 1.0.")
      )
    }
    if (abs(zoom - 1.0) <= 1e-6) {
      return Promise.resolved(Unit)
    }
    return Promise.rejected(
      UnsupportedOperationException(
        "UNSUPPORTED: Camera zoom (> 1.0x) is not supported on the active Android Camera2 capture session."
      )
    )
  }

  override fun setTorch(enabled: Boolean): Promise<Unit> {
    return Promise.parallel(WebRTCEngine.captureExecutor) {
      val cameraId: String
      val hasTorch: Boolean
      val currentlyOn: Boolean
      synchronized(lock) {
        if (capturer == null || currentDeviceName == null) {
          throw IllegalStateException("Torch is only available on local camera VideoTracks.")
        }
        cameraId = currentDeviceName!!
        hasTorch = cachedHasTorch
        currentlyOn = torchEnabled
      }
      if (!hasTorch) {
        throw UnsupportedOperationException("UNSUPPORTED: Torch is not available on the current camera.")
      }
      val manager = WebRTCEngine.requireContext().getSystemService(Context.CAMERA_SERVICE) as CameraManager
      try {
        manager.setTorchMode(cameraId, enabled)
        synchronized(lock) { torchEnabled = enabled }
      } catch (e: CameraAccessException) {
        if (e.reason == CameraAccessException.CAMERA_IN_USE ||
          e.reason == CameraAccessException.MAX_CAMERAS_IN_USE
        ) {
          if (!enabled && !currentlyOn) {
            return@parallel
          }
          throw UnsupportedOperationException(
            "UNSUPPORTED: Torch cannot be toggled while the Android Camera2 capture session exclusively owns camera '$cameraId'."
          )
        }
        throw RuntimeException("Failed to toggle torch on camera '$cameraId': ${e.message}", e)
      } catch (e: IllegalArgumentException) {
        throw UnsupportedOperationException("UNSUPPORTED: Torch is not available on camera '$cameraId'.", e)
      }
    }
  }

  private fun refreshCameraMetadataAsync(isFrontCamera: Boolean, explicitDeviceName: String? = null) {
    WebRTCEngine.captureExecutor.execute {
      try {
        val ctx = WebRTCEngine.requireContext()
        val enumerator = if (Camera2Enumerator.isSupported(ctx)) {
          Camera2Enumerator(ctx)
        } else {
          Camera1Enumerator(false)
        }
        val matchedName = explicitDeviceName ?: enumerator.deviceNames.firstOrNull {
          enumerator.isFrontFacing(it) == isFrontCamera
        }
        val (hasFlash, maxZoomRatio) = queryCamera2Capabilities(ctx, matchedName)
        synchronized(lock) {
          if (!isStopped) {
            if (matchedName != null) {
              currentDeviceName = matchedName
            }
            cachedHasTorch = hasFlash
            hardwareMaxZoom = maxZoomRatio
          }
        }
      } catch (_: Throwable) {
      }
    }
  }

  override fun applyConstraints(constraints: VideoConstraints): Promise<Unit> {
    val activeCapturer: CameraVideoCapturer
    val curDevice: String?
    val curFacing: CameraFacing
    val targetWidth: Int
    val targetHeight: Int
    val targetFps: Int

    synchronized(lock) {
      activeCapturer = capturer
        ?: return Promise.rejected(
          IllegalStateException("Cannot applyConstraints() on a non-camera, remote, or stopped VideoTrack.")
        )
      curDevice = currentDeviceName
      curFacing = currentFacing
      targetWidth = constraints.width?.toInt() ?: currentWidth
      targetHeight = constraints.height?.toInt() ?: currentHeight
      targetFps = constraints.fps?.toInt() ?: currentFps
    }

    val promise = Promise<Unit>()
    WebRTCEngine.captureExecutor.execute {
      try {
        val ctx = WebRTCEngine.requireContext()
        val enumerator = if (Camera2Enumerator.isSupported(ctx)) {
          Camera2Enumerator(ctx)
        } else {
          Camera1Enumerator(false)
        }

        val desiredDevice: String? = when {
          constraints.deviceId != null -> {
            enumerator.deviceNames.firstOrNull { it == constraints.deviceId }
              ?: throw IllegalArgumentException("Camera device '${constraints.deviceId}' not found.")
          }
          constraints.facing != null && constraints.facing != curFacing -> {
            val wantFront = constraints.facing == CameraFacing.FRONT
            enumerator.deviceNames.firstOrNull { enumerator.isFrontFacing(it) == wantFront }
              ?: throw IllegalStateException("No ${constraints.facing} camera device available.")
          }
          else -> null
        }

        val applyFormat: () -> Unit = {
          try {
            activeCapturer.changeCaptureFormat(targetWidth, targetHeight, targetFps)
            synchronized(lock) {
              currentWidth = targetWidth
              currentHeight = targetHeight
              currentFps = targetFps
            }
            promise.resolve(Unit)
          } catch (error: Throwable) {
            promise.reject(error)
          }
        }

        if (desiredDevice != null && desiredDevice != curDevice) {
          activeCapturer.switchCamera(
            object : CameraVideoCapturer.CameraSwitchHandler {
              override fun onCameraSwitchDone(isFrontCamera: Boolean) {
                val newFacing = if (isFrontCamera) CameraFacing.FRONT else CameraFacing.BACK
                synchronized(lock) {
                  currentDeviceName = desiredDevice
                  currentFacing = newFacing
                  torchEnabled = false
                }
                refreshCameraMetadataAsync(isFrontCamera, explicitDeviceName = desiredDevice)
                WebRTCEngine.captureExecutor.execute(applyFormat)
              }

              override fun onCameraSwitchError(errorDescription: String?) {
                promise.reject(RuntimeException(errorDescription ?: "Failed to switch camera."))
              }
            },
            desiredDevice
          )
        } else {
          applyFormat()
        }
      } catch (error: Throwable) {
        promise.reject(error)
      }
    }
    return promise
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
