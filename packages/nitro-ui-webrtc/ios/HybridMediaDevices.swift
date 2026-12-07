internal import AVFoundation
internal import Foundation
internal import NitroModules
internal import WebRTC

final class HybridMediaDevices: HybridMediaDevicesSpec {
  static func enumerateDevices() throws -> any Promise<[MediaDeviceInfo]> {
    return Promise___NitroWebRTC__SwiftContainer_swift__Array___NitroWebRTC__MediaDeviceInfo_.parallel(
      WebRTCEngine.shared.captureQueue
    ) {
      var results: [MediaDeviceInfo] = []

      let cameras = RTCCameraVideoCapturer.captureDevices()
      for camera in cameras {
        let facing: CameraFacing = (camera.position == .front) ? .front : .back
        results.append(
          MediaDeviceInfo(
            deviceId: camera.uniqueID,
            kind: .videoinput,
            label: camera.localizedName,
            facing: facing
          )
        )
      }

      let session = AVAudioSession.sharedInstance()
      if let inputs = session.availableInputs {
        for input in inputs {
          results.append(
            MediaDeviceInfo(
              deviceId: input.uid,
              kind: .audioinput,
              label: input.portName,
              facing: nil
            )
          )
        }
      }

      for output in session.currentRoute.outputs {
        results.append(
          MediaDeviceInfo(
            deviceId: output.uid,
            kind: .audiooutput,
            label: output.portName,
            facing: nil
          )
        )
      }

      return results
    }
  }

  static func checkPermissions() throws -> any Promise<MediaPermissions> {
    WebRTCEngine.shared.warmUpAsync()
    let cameraStatus = mapAVAuthorizationStatus(AVCaptureDevice.authorizationStatus(for: .video))
    let micStatus = mapAVAuthorizationStatus(AVCaptureDevice.authorizationStatus(for: .audio))
    return Promise___NitroWebRTC__MediaPermissions.resolved(
      with: MediaPermissions(camera: cameraStatus, microphone: micStatus)
    )
  }

  static func requestPermissions(camera: Bool, microphone: Bool) throws -> any Promise<MediaPermissions> {
    WebRTCEngine.shared.warmUpAsync()
    return Promise___NitroWebRTC__MediaPermissions.async {
      if camera && AVCaptureDevice.authorizationStatus(for: .video) == .notDetermined {
        _ = await AVCaptureDevice.requestAccess(for: .video)
      }
      if microphone && AVCaptureDevice.authorizationStatus(for: .audio) == .notDetermined {
        _ = await AVCaptureDevice.requestAccess(for: .audio)
      }
      let cameraStatus = mapAVAuthorizationStatus(AVCaptureDevice.authorizationStatus(for: .video))
      let micStatus = mapAVAuthorizationStatus(AVCaptureDevice.authorizationStatus(for: .audio))
      return MediaPermissions(camera: cameraStatus, microphone: micStatus)
    }
  }

  static func getUserMedia(constraints: UserMediaConstraints) throws -> any Promise<UserMediaResult> {
    let wantVideo = constraints.enableVideo ?? (constraints.video != nil)
    let wantAudio = constraints.enableAudio ?? (constraints.audio != nil)

    if !wantVideo && !wantAudio {
      return Promise___NitroWebRTC__UserMediaResult.rejected(
        with: RuntimeError("getUserMedia() requires at least audio or video to be enabled.")
      )
    }

    let promise = Promise___NitroWebRTC__UserMediaResult.pending()

    WebRTCEngine.shared.captureQueue.async {
      do {
        var resultAudio: (any HybridAudioTrackSpec)? = nil
        var resultVideo: (any HybridVideoTrackSpec)? = nil
        let factory = WebRTCEngine.shared.factory

        if wantAudio {
          let audioStatus = AVCaptureDevice.authorizationStatus(for: .audio)
          if audioStatus == .denied || audioStatus == .restricted {
            throw RuntimeError("PERMISSION_DENIED: Microphone permission was denied.")
          }
          var mandatory: [String: String] = [:]
          if let a = constraints.audio {
            if let aec = a.echoCancellation { mandatory["googEchoCancellation"] = aec ? "true" : "false" }
            if let ns = a.noiseSuppression { mandatory["googNoiseSuppression"] = ns ? "true" : "false" }
            if let agc = a.autoGainControl { mandatory["googAutoGainControl"] = agc ? "true" : "false" }
            if let hp = a.highpassFilter { mandatory["googHighpassFilter"] = hp ? "true" : "false" }
          }
          let audioConstraints = RTCMediaConstraints(mandatoryConstraints: mandatory, optionalConstraints: nil)
          let source = factory.audioSource(with: audioConstraints)
          let track = factory.audioTrack(with: source, trackId: "audio-\(UUID().uuidString)")
          let hybridAudio = try HybridAudioTrack(nativeTrack: track, isLocal: true)
          WebRTCConverters.registerCanonicalAudioTrack(hybridAudio)
          resultAudio = hybridAudio
        }

        if wantVideo {
          let videoStatus = AVCaptureDevice.authorizationStatus(for: .video)
          if videoStatus == .denied || videoStatus == .restricted {
            throw RuntimeError("PERMISSION_DENIED: Camera permission was denied.")
          }
          let v = constraints.video
          let targetFacing = v?.facing ?? .front
          let targetWidth = Int(v?.width ?? 1280)
          let targetHeight = Int(v?.height ?? 720)
          let targetFps = Int(v?.fps ?? 30)

          let videoSource = factory.videoSource()
          let trackId = "video-\(UUID().uuidString)"
          let nativeVideoTrack = factory.videoTrack(
            with: videoSource,
            trackId: trackId
          )

          #if targetEnvironment(simulator)
          // iOS Simulator has no physical AVCaptureDevice; return a valid live track cleanly.
          let hybridVideo = try HybridVideoTrack(
            nativeTrack: nativeVideoTrack,
            capturer: nil,
            capturerDelegateProxy: nil,
            device: nil,
            facing: targetFacing,
            width: targetWidth,
            height: targetHeight,
            fps: targetFps,
            isLocal: true
          )
          WebRTCConverters.registerCanonicalVideoTrack(hybridVideo)
          resultVideo = hybridVideo
          promise.resolve(result: UserMediaResult(audioTrack: resultAudio, videoTrack: resultVideo))
          return
          #else
          guard let device = CameraCaptureHelper.findDevice(
            deviceId: v?.deviceId,
            facing: targetFacing
          ) else {
            throw RuntimeError("HARDWARE_UNAVAILABLE: No camera device found.")
          }
          guard let selection = CameraCaptureHelper.selectFormat(
            for: device,
            targetWidth: targetWidth,
            targetHeight: targetHeight,
            targetFps: targetFps
          ) else {
            throw RuntimeError("HARDWARE_UNAVAILABLE: No supported capture format found.")
          }

          let delegateProxy = ProcessingCapturerDelegate(target: videoSource, trackId: trackId)
          let capturer = RTCCameraVideoCapturer(delegate: delegateProxy)
          #if os(iOS)
          if #available(iOS 16.0, *), capturer.captureSession.isMultitaskingCameraAccessSupported {
            capturer.captureSession.isMultitaskingCameraAccessEnabled = true
          }
          #endif
          capturer.startCapture(with: device, format: selection.format, fps: selection.fps) { error in
            if let error {
              promise.reject(error: RuntimeError(error.localizedDescription))
              return
            }
            do {
              let hybridVideo = try HybridVideoTrack(
                nativeTrack: nativeVideoTrack,
                capturer: capturer,
                capturerDelegateProxy: delegateProxy,
                device: device,
                facing: device.position == .front ? .front : .back,
                width: selection.width,
                height: selection.height,
                fps: selection.fps,
                isLocal: true
              )
              WebRTCConverters.registerCanonicalVideoTrack(hybridVideo)
              promise.resolve(result: UserMediaResult(audioTrack: resultAudio, videoTrack: hybridVideo))
            } catch {
              capturer.stopCapture()
              promise.reject(error: error)
            }
          }
          return
          #endif
        }

        promise.resolve(result: UserMediaResult(audioTrack: resultAudio, videoTrack: resultVideo))
      } catch {
        promise.reject(error: error)
      }
    }

    return promise
  }

  static func getVideoTrack(trackId: String) throws -> (any HybridVideoTrackSpec)? {
    guard let nativeTrack = NitroWebRTCTrackRegistry.track(forId: trackId) as? RTCVideoTrack else {
      return nil
    }
    return try WebRTCConverters.getOrRegisterVideoTrack(for: nativeTrack) {
      let hasStopHandler = NitroWebRTCTrackRegistry.hasStopHandler(trackId: trackId)
      let metadata = NitroWebRTCTrackRegistry.externalTrackMetadata(trackId: trackId)
      let onStop: (() -> Void)? = hasStopHandler ? {
        NitroWebRTCTrackRegistry.invokeStopHandler(trackId: trackId)
      } : nil
      return try HybridVideoTrack(
        nativeTrack: nativeTrack,
        width: Int(metadata?.width ?? 1280),
        height: Int(metadata?.height ?? 720),
        fps: Int(metadata?.fps ?? 30),
        isLocal: hasStopHandler,
        onStop: onStop
      )
    }
  }

  private static func mapAVAuthorizationStatus(_ status: AVAuthorizationStatus) -> PermissionState {
    switch status {
    case .authorized: return .granted
    case .denied: return .denied
    case .restricted: return .restricted
    case .notDetermined: return .notDetermined
    @unknown default: return .notDetermined
    }
  }
}
