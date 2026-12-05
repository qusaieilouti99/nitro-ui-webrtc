internal import Foundation
internal import NitroModules
internal import NitroUIRenderer
internal import UIKit
internal import WebRTC

final class HybridNativeRTCVideoView: HybridNativeRTCVideoViewSpec {
  typealias AllowedChildrenType = any View

  private static let snapshotQueue = DispatchQueue(label: "com.nitroui.webrtcview.snapshot", qos: .userInitiated)

  let view = SampleBufferVideoView(frame: .zero)
  let layoutNode = LayoutNode()
  var parentReference: (any HybridViewSpec)?
  var gestureRecognizers: [any HybridGestureRecognizerSpec] = []

  private var attachedNativeTrack: RTCVideoTrack?

  override init() throws {
    try super.init()
    Self.notifyVideoViewsDelta(1)
    view.onFirstFrameCallback = { [weak self] in
      self?.onFirstFrameRendered?.callAndForget(())
    }
    view.onVideoSizeCallback = { [weak self] width, height, rotation in
      let dims = VideoDimensions(
        width: Double(width),
        height: Double(height),
        rotation: Double(rotation)
      )
      self?.onVideoSizeChanged?.callAndForget(dims)
    }
  }

  deinit {
    let track = attachedNativeTrack
    let videoView = view
    attachedNativeTrack = nil
    track?.remove(videoView)
    DispatchQueue.main.async {
      videoView.stopPiP()
      videoView.isPiPEnabled = false
      videoView.resetFrameState()
    }
    Self.notifyVideoViewsDelta(-1)
  }

  var memorySize: Int {
    return 65536 + view.estimatedPoolMemoryBytes
  }

  var trackId: String? {
    didSet {
      guard trackId != oldValue else { return }
      detachCurrentTrack()
      if let id = trackId, let resolved = Self.resolveVideoTrack(id: id) {
        attachedNativeTrack = resolved
        resolved.add(view)
      }
    }
  }

  var mirror: Bool = false {
    didSet { view.isMirrored = mirror }
  }

  var objectFit: VideoFit = .cover {
    didSet { view.videoFit = objectFit }
  }

  var androidRenderMode: AndroidRenderMode = .texture

  var enablePiP: Bool = false {
    didSet { view.isPiPEnabled = enablePiP }
  }

  var onFirstFrameRendered: (any Callback<(), Void>)?
  var onVideoSizeChanged: (any Callback<(VideoDimensions), Void>)?

  func startPiP() throws -> any Promise<Void> {
    let promise = Promise_void.pending()
    DispatchQueue.main.async { [weak self] in
      guard let self else {
        promise.reject(error: RuntimeError("RTCVideoView was deallocated."))
        return
      }
      do {
        try self.view.startPiP()
        promise.resolve(result: ())
      } catch {
        promise.reject(error: RuntimeError(error.localizedDescription))
      }
    }
    return promise
  }

  func stopPiP() throws -> any Promise<Void> {
    let promise = Promise_void.pending()
    DispatchQueue.main.async { [weak self] in
      self?.view.stopPiP()
      promise.resolve(result: ())
    }
    return promise
  }

  func captureFrameToFile() throws -> any Promise<String> {
    return Promise_swift__String.parallel(Self.snapshotQueue) { [weak self] in
      guard let self else {
        throw RuntimeError("RTCVideoView was deallocated.")
      }
      guard let data = self.view.capturePNGData() else {
        throw RuntimeError("No video frame has been rendered yet.")
      }
      let url = FileManager.default.temporaryDirectory
        .appendingPathComponent("webrtc-frame-\(UUID().uuidString).png")
      try data.write(to: url, options: .atomic)
      return url.path
    }
  }

  private func detachCurrentTrack() {
    if let existing = attachedNativeTrack {
      existing.remove(view)
      attachedNativeTrack = nil
    }
    view.resetFrameState()
  }

  private static func resolveVideoTrack(id: String) -> RTCVideoTrack? {
    guard let registryClass = NSClassFromString("NitroWebRTCTrackRegistry") as? NSObject.Type else {
      return nil
    }
    let selector = NSSelectorFromString("trackForId:")
    guard registryClass.responds(to: selector) else { return nil }
    let unmanaged = registryClass.perform(selector, with: id)
    return unmanaged?.takeUnretainedValue() as? RTCVideoTrack
  }

  private static func notifyVideoViewsDelta(_ delta: Int) {
    guard let registryClass = NSClassFromString("NitroWebRTCTrackRegistry") as? NSObject.Type else {
      return
    }
    let selector = NSSelectorFromString("adjustVideoViews:")
    if registryClass.responds(to: selector) {
      _ = registryClass.perform(selector, with: NSNumber(value: delta))
    }
  }

  func appendChild(child: any HybridViewSpec) throws {
    view.addSubview(child.view)
    child.parentReference = self
  }

  func insertBefore(child: any HybridViewSpec, beforeChild: any HybridViewSpec) throws {
    if child === beforeChild {
      return
    }
    view.insertSubview(child.view, belowSubview: beforeChild.view)
    child.parentReference = self
  }

  func removeChild(child: any HybridViewSpec) throws {
    child.view.removeFromSuperview()
    child.parentReference = nil
  }
}
