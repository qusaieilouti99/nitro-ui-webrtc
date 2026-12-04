internal import CoreMedia
internal import Foundation
internal import NitroModules
internal import ReplayKit
internal import UIKit
internal import WebRTC

final class HybridScreenCapture: HybridScreenCaptureSpec {
  private static let lock = NSLock()
  private static var currentState: ScreenCaptureState = .idle
  private static var activeTrackId: String?
  private static var activeTrack: RTCVideoTrack?
  private static var activeSource: RTCVideoSource?
  private static var activeFactory: RTCPeerConnectionFactory?
  private static var lastError: String?
  private static var nextListenerId: UInt64 = 1
  private static var listeners: [UInt64: any Callback<(ScreenCaptureStatus), Void>] = [:]

  static func isSupported() throws -> Bool {
    return RPScreenRecorder.shared().isAvailable
  }

  static func getStatus() throws -> ScreenCaptureStatus {
    return snapshotStatus()
  }

  static func startCapture(options: ScreenCaptureOptions) throws -> any Promise<ScreenCaptureStatus> {
    let promise = Promise___NitroWebRTCScreen__ScreenCaptureStatus.pending()

    if let extensionId = options.broadcastExtensionBundleId, !extensionId.isEmpty {
      // Trigger the system ReplayKit Broadcast Picker sheet for full system-wide screen sharing.
      DispatchQueue.main.async {
        updateStatus(state: .starting, trackId: nil, error: nil)
        let picker = RPSystemBroadcastPickerView(frame: CGRect(x: 0, y: 0, width: 1, height: 1))
        picker.preferredExtension = extensionId
        picker.showsMicrophoneButton = options.captureAudio ?? false
        for subview in picker.subviews {
          if let button = subview as? UIButton {
            button.sendActions(for: .allTouchEvents)
            break
          }
        }
        promise.resolve(result: snapshotStatus())
      }
      return promise
    }

    // Zero-setup in-app ReplayKit capture feeding a live Chromium RTCVideoTrack.
    let recorder = RPScreenRecorder.shared()
    guard recorder.isAvailable else {
      let err = "ReplayKit screen capture is unavailable on this device."
      updateStatus(state: .error, trackId: nil, error: err)
      promise.reject(error: RuntimeError(err))
      return promise
    }

    updateStatus(state: .starting, trackId: nil, error: nil)
    RTCInitializeSSL()
    let factory = RTCPeerConnectionFactory(
      encoderFactory: RTCDefaultVideoEncoderFactory(),
      decoderFactory: RTCDefaultVideoDecoderFactory()
    )
    let source = factory.videoSource()
    let trackId = "screen-\(UUID().uuidString)"
    let track = factory.videoTrack(with: source, trackId: trackId)
    let capturer = RTCVideoCapturer(delegate: source)

    lock.lock()
    activeFactory = factory
    activeSource = source
    activeTrack = track
    lock.unlock()

    registerTrackInCore(track)

    recorder.startCapture(handler: { sampleBuffer, sampleBufferType, error in
      if let error {
        updateStatus(state: .error, trackId: nil, error: error.localizedDescription)
        return
      }
      guard sampleBufferType == .video,
            let pixelBuffer = CMSampleBufferGetImageBuffer(sampleBuffer) else {
        return
      }
      let timestampNs = Int64(CMTimeGetSeconds(CMSampleBufferGetPresentationTimeStamp(sampleBuffer)) * 1_000_000_000)
      let rtcBuffer = RTCCVPixelBuffer(pixelBuffer: pixelBuffer)
      let frame = RTCVideoFrame(buffer: rtcBuffer, rotation: ._0, timeStampNs: timestampNs)
      source.capturer(capturer, didCapture: frame)
    }, completionHandler: { error in
      if let error {
        unregisterTrackInCore(trackId)
        updateStatus(state: .error, trackId: nil, error: error.localizedDescription)
        promise.reject(error: RuntimeError(error.localizedDescription))
      } else {
        updateStatus(state: .capturing, trackId: trackId, error: nil)
        promise.resolve(result: snapshotStatus())
      }
    })

    return promise
  }

  static func stopCapture() throws -> any Promise<Void> {
    let promise = Promise_void.pending()
    let recorder = RPScreenRecorder.shared()

    lock.lock()
    let oldTrackId = activeTrackId
    activeTrack = nil
    activeSource = nil
    activeFactory = nil
    lock.unlock()

    if let oldTrackId {
      unregisterTrackInCore(oldTrackId)
    }

    if recorder.isRecording {
      recorder.stopCapture { error in
        updateStatus(state: .stopped, trackId: nil, error: error?.localizedDescription)
        if let error {
          promise.reject(error: RuntimeError(error.localizedDescription))
        } else {
          promise.resolve(result: ())
        }
      }
    } else {
      updateStatus(state: .stopped, trackId: nil, error: nil)
      promise.resolve(result: ())
    }
    return promise
  }

  static func addOnStatusChangeListener(
    listener: any Callback<(ScreenCaptureStatus), Void>
  ) throws -> ListenerSubscription {
    lock.lock()
    let id = nextListenerId
    nextListenerId += 1
    listeners[id] = listener
    lock.unlock()

    return ListenerSubscription(remove: Callback_void.native {
      lock.lock()
      listeners.removeValue(forKey: id)
      lock.unlock()
    })
  }

  private static func snapshotStatus() -> ScreenCaptureStatus {
    lock.lock()
    defer { lock.unlock() }
    return ScreenCaptureStatus(
      state: currentState,
      isSupported: RPScreenRecorder.shared().isAvailable,
      activeTrackId: activeTrackId,
      errorMessage: lastError
    )
  }

  private static func updateStatus(state: ScreenCaptureState, trackId: String?, error: String?) {
    lock.lock()
    currentState = state
    activeTrackId = trackId
    lastError = error
    let status = ScreenCaptureStatus(
      state: currentState,
      isSupported: RPScreenRecorder.shared().isAvailable,
      activeTrackId: activeTrackId,
      errorMessage: lastError
    )
    let activeListeners = Array(listeners.values)
    lock.unlock()

    for listener in activeListeners {
      listener.callAndForget(status)
    }
  }

  private static func registerTrackInCore(_ track: RTCVideoTrack) {
    guard let cls = NSClassFromString("NitroWebRTCTrackRegistry") as? NSObject.Type else { return }
    let sel = NSSelectorFromString("registerTrack:")
    if cls.responds(to: sel) {
      _ = cls.perform(sel, with: track)
    }
  }

  private static func unregisterTrackInCore(_ trackId: String) {
    guard let cls = NSClassFromString("NitroWebRTCTrackRegistry") as? NSObject.Type else { return }
    let sel = NSSelectorFromString("unregisterTrackId:")
    if cls.responds(to: sel) {
      _ = cls.perform(sel, with: trackId)
    }
  }
}
