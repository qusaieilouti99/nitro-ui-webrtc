package com.margelo.nitro.webrtc

import android.Manifest
import android.content.Context
import android.content.pm.PackageManager
import android.media.AudioDeviceInfo
import android.media.AudioManager
import androidx.activity.result.ActivityResultLauncher
import androidx.activity.result.contract.ActivityResultContracts
import androidx.core.content.ContextCompat
import com.margelo.nitro.core.Promise
import org.webrtc.Camera1Enumerator
import org.webrtc.Camera2Enumerator
import org.webrtc.CameraEnumerator
import org.webrtc.CapturerObserver
import org.webrtc.MediaConstraints
import org.webrtc.SurfaceTextureHelper
import org.webrtc.VideoFrame
import java.util.UUID

class HybridMediaDevices : HybridMediaDevicesSpec() {
  companion object : HybridMediaDevicesSpec.Companion {
    private const val PERMISSION_REQUEST_CODE = 0x5752

    override fun enumerateDevices(): Promise<Array<MediaDeviceInfo>> {
      return Promise.parallel(WebRTCEngine.captureExecutor) {
        val ctx = WebRTCEngine.requireContext()
        val results = ArrayList<MediaDeviceInfo>()

        val enumerator = createCameraEnumerator(ctx)
        for (name in enumerator.deviceNames) {
          val facing = if (enumerator.isFrontFacing(name)) CameraFacing.FRONT else CameraFacing.BACK
          val label = if (facing == CameraFacing.FRONT) "Front Camera ($name)" else "Back Camera ($name)"
          results.add(
            MediaDeviceInfo(
              deviceId = name,
              kind = MediaDeviceKind.VIDEOINPUT,
              label = label,
              facing = facing
            )
          )
        }

        val audioManager = ctx.getSystemService(Context.AUDIO_SERVICE) as AudioManager
        for (device in audioManager.getDevices(AudioManager.GET_DEVICES_INPUTS)) {
          results.add(
            MediaDeviceInfo(
              deviceId = "in-${device.id}",
              kind = MediaDeviceKind.AUDIOINPUT,
              label = device.productName?.toString() ?: "Microphone",
              facing = null
            )
          )
        }
        for (device in audioManager.getDevices(AudioManager.GET_DEVICES_OUTPUTS)) {
          if (device.type == AudioDeviceInfo.TYPE_BUILTIN_SPEAKER ||
            device.type == AudioDeviceInfo.TYPE_BUILTIN_EARPIECE ||
            device.type == AudioDeviceInfo.TYPE_BLUETOOTH_SCO ||
            device.type == AudioDeviceInfo.TYPE_BLUETOOTH_A2DP ||
            device.type == AudioDeviceInfo.TYPE_WIRED_HEADSET ||
            device.type == AudioDeviceInfo.TYPE_WIRED_HEADPHONES ||
            device.type == AudioDeviceInfo.TYPE_USB_HEADSET
          ) {
            results.add(
              MediaDeviceInfo(
                deviceId = "out-${device.id}",
                kind = MediaDeviceKind.AUDIOOUTPUT,
                label = device.productName?.toString() ?: "Audio Output",
                facing = null
              )
            )
          }
        }

        results.toTypedArray()
      }
    }

    override fun checkPermissions(): Promise<MediaPermissions> {
      return Promise.resolved(readCurrentPermissions())
    }

    override fun requestPermissions(camera: Boolean, microphone: Boolean): Promise<MediaPermissions> {
      val activity = WebRTCInitializer.currentActivity?.get()
        ?: return Promise.resolved(readCurrentPermissions())

      val toRequest = ArrayList<String>()
      if (camera && ContextCompat.checkSelfPermission(activity, Manifest.permission.CAMERA) != PackageManager.PERMISSION_GRANTED) {
        toRequest.add(Manifest.permission.CAMERA)
      }
      if (microphone && ContextCompat.checkSelfPermission(activity, Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
        toRequest.add(Manifest.permission.RECORD_AUDIO)
      }

      if (toRequest.isEmpty()) {
        return Promise.resolved(readCurrentPermissions())
      }

      val promise = Promise<MediaPermissions>()
      activity.runOnUiThread {
        var launcher: ActivityResultLauncher<Array<String>>? = null
        val key = "nitro-webrtc-permissions-${UUID.randomUUID()}"
        launcher = activity.activityResultRegistry.register(
          key,
          ActivityResultContracts.RequestMultiplePermissions()
        ) { grants ->
          launcher?.unregister()
          val cam = when {
            ContextCompat.checkSelfPermission(activity, Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED ->
              PermissionState.GRANTED
            grants.containsKey(Manifest.permission.CAMERA) ->
              PermissionState.DENIED
            else ->
              PermissionState.NOT_DETERMINED
          }
          val mic = when {
            ContextCompat.checkSelfPermission(activity, Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED ->
              PermissionState.GRANTED
            grants.containsKey(Manifest.permission.RECORD_AUDIO) ->
              PermissionState.DENIED
            else ->
              PermissionState.NOT_DETERMINED
          }
          promise.resolve(MediaPermissions(camera = cam, microphone = mic))
        }
        launcher.launch(toRequest.toTypedArray())
      }
      return promise
    }

    override fun getUserMedia(constraints: UserMediaConstraints): Promise<UserMediaResult> {
      val wantVideo = constraints.enableVideo ?: (constraints.video != null)
      val wantAudio = constraints.enableAudio ?: (constraints.audio != null)

      if (!wantVideo && !wantAudio) {
        return Promise.rejected(
          IllegalArgumentException("getUserMedia() requires at least audio or video to be enabled.")
        )
      }

      return Promise.parallel(WebRTCEngine.captureExecutor) {
        val ctx = WebRTCEngine.requireContext()
        val factory = WebRTCEngine.factory
        var audioTrack: HybridAudioTrackSpec? = null
        var videoTrack: HybridVideoTrackSpec? = null

        if (wantAudio) {
          if (ContextCompat.checkSelfPermission(ctx, Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
            throw SecurityException("PERMISSION_DENIED: RECORD_AUDIO permission is required.")
          }
          val audioConstraints = MediaConstraints()
          constraints.audio?.let { a ->
            a.echoCancellation?.let { audioConstraints.mandatory.add(MediaConstraints.KeyValuePair("googEchoCancellation", it.toString())) }
            a.noiseSuppression?.let { audioConstraints.mandatory.add(MediaConstraints.KeyValuePair("googNoiseSuppression", it.toString())) }
            a.autoGainControl?.let { audioConstraints.mandatory.add(MediaConstraints.KeyValuePair("googAutoGainControl", it.toString())) }
            a.highpassFilter?.let { audioConstraints.mandatory.add(MediaConstraints.KeyValuePair("googHighpassFilter", it.toString())) }
          }
          val audioSource = factory.createAudioSource(audioConstraints)
          val nativeAudio = factory.createAudioTrack("audio-${UUID.randomUUID()}", audioSource)
          val hybridAudio = HybridAudioTrack(nativeAudio, audioSource, isLocal = true)
          WebRTCConverters.registerCanonicalAudioTrack(hybridAudio)
          audioTrack = hybridAudio
        }

        if (wantVideo) {
          if (ContextCompat.checkSelfPermission(ctx, Manifest.permission.CAMERA) != PackageManager.PERMISSION_GRANTED) {
            throw SecurityException("PERMISSION_DENIED: CAMERA permission is required.")
          }
          val v = constraints.video
          val targetFacing = v?.facing ?: CameraFacing.FRONT
          val targetWidth = v?.width?.toInt() ?: 1280
          val targetHeight = v?.height?.toInt() ?: 720
          val targetFps = v?.fps?.toInt() ?: 30

          val enumerator = createCameraEnumerator(ctx)
          val deviceName = pickCameraName(enumerator, v?.deviceId, targetFacing)
            ?: throw IllegalStateException("HARDWARE_UNAVAILABLE: No camera device found.")

          val capturer = enumerator.createCapturer(deviceName, null)
            ?: throw IllegalStateException("HARDWARE_UNAVAILABLE: Failed to open camera $deviceName.")

          val (hasFlash, maxZoomRatio) = HybridVideoTrack.queryCamera2Capabilities(ctx, deviceName)

          val helper = SurfaceTextureHelper.create(
            "NitroWebRTC-Capture",
            WebRTCEngine.eglBase.eglBaseContext
          )
          val trackId = "video-${UUID.randomUUID()}"
          val videoSource = factory.createVideoSource(capturer.isScreencast)
          val downstreamObserver = videoSource.capturerObserver
          val processingObserver = object : CapturerObserver {
            override fun onCapturerStarted(success: Boolean) {
              downstreamObserver.onCapturerStarted(success)
            }
            override fun onCapturerStopped() {
              downstreamObserver.onCapturerStopped()
            }
            override fun onFrameCaptured(frame: VideoFrame) {
              val processed = WebRTCEngine.processCapturedFrameOrDrop(trackId, frame) ?: return
              downstreamObserver.onFrameCaptured(processed)
              if (processed !== frame) {
                processed.release()
              }
            }
          }
          capturer.initialize(helper, ctx, processingObserver)
          capturer.startCapture(targetWidth, targetHeight, targetFps)

          val nativeVideo = factory.createVideoTrack(trackId, videoSource)
          val resolvedFacing = if (enumerator.isFrontFacing(deviceName)) CameraFacing.FRONT else CameraFacing.BACK
          val hybridVideo = HybridVideoTrack(
            nativeVideoTrack = nativeVideo,
            capturer = capturer,
            surfaceTextureHelper = helper,
            videoSource = videoSource,
            currentDeviceName = deviceName,
            currentFacing = resolvedFacing,
            currentWidth = targetWidth,
            currentHeight = targetHeight,
            currentFps = targetFps,
            isLocalSource = true,
            initialHasTorch = hasFlash,
            initialMaxZoom = maxZoomRatio
          )
          WebRTCConverters.registerCanonicalVideoTrack(hybridVideo)
          videoTrack = hybridVideo
        }

        UserMediaResult(audioTrack = audioTrack, videoTrack = videoTrack)
      }
    }

    override fun getVideoTrack(trackId: String): HybridVideoTrackSpec? {
      val nativeTrack = WebRTCEngine.findVideoTrack(trackId) ?: return null
      return WebRTCConverters.getOrRegisterVideoTrack(nativeTrack) {
        val stopHandler = WebRTCEngine.findTrackStopHandler(trackId)
        val metadata = WebRTCEngine.findExternalTrackMetadata(trackId)
        HybridVideoTrack(
          nativeVideoTrack = nativeTrack,
          currentWidth = metadata?.width ?: 1280,
          currentHeight = metadata?.height ?: 720,
          currentFps = metadata?.fps ?: 30,
          isLocalSource = stopHandler != null,
          onStopCallback = stopHandler
        )
      }
    }

    private fun readCurrentPermissions(): MediaPermissions {
      val ctx = WebRTCEngine.requireContext()
      val cam = if (ContextCompat.checkSelfPermission(ctx, Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED) {
        PermissionState.GRANTED
      } else {
        PermissionState.NOT_DETERMINED
      }
      val mic = if (ContextCompat.checkSelfPermission(ctx, Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED) {
        PermissionState.GRANTED
      } else {
        PermissionState.NOT_DETERMINED
      }
      return MediaPermissions(camera = cam, microphone = mic)
    }

    private fun createCameraEnumerator(ctx: Context): CameraEnumerator {
      return if (Camera2Enumerator.isSupported(ctx)) Camera2Enumerator(ctx) else Camera1Enumerator(false)
    }

    private fun pickCameraName(
      enumerator: CameraEnumerator,
      deviceId: String?,
      facing: CameraFacing
    ): String? {
      val names = enumerator.deviceNames
      if (deviceId != null && names.contains(deviceId)) {
        return deviceId
      }
      val desiredFront = facing == CameraFacing.FRONT
      return names.firstOrNull { enumerator.isFrontFacing(it) == desiredFront } ?: names.firstOrNull()
    }
  }
}
