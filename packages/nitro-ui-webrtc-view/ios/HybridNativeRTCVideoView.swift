internal import Foundation
internal import NitroModules
internal import NitroUIRenderer
internal import NitroWebRTCSPI
internal import UIKit

final class HybridNativeRTCVideoView: HybridNativeRTCVideoViewSpec {
  typealias AllowedChildrenType = any View

  private static let snapshotQueue = DispatchQueue(label: "com.nitroui.webrtcview.snapshot", qos: .userInitiated)

  let view = SampleBufferVideoView(frame: .zero)
  let layoutNode = LayoutNode()
  var parentReference: (any HybridViewSpec)?
  var gestureRecognizers: [any HybridGestureRecognizerSpec] = []

  private let lock = NSLock()
  private var isDisposed = false
  private var isDetachedAfterAttach = false
  private var _trackId: String?
  private var sinkToken: NitroRegistrationToken?

  override init() throws {
    try super.init()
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
    view.onWindowAttachmentChanged = { [weak self] isAttached in
      self?.handleWindowAttachmentChanged(isAttached)
    }
  }

  deinit {
    teardown(markDisposed: true)
  }

  func dispose() {
    teardown(markDisposed: true)
  }

  var memorySize: Int {
    return 65536 + view.estimatedPoolMemoryBytes
  }

  var trackId: String? {
    get {
      lock.lock()
      defer { lock.unlock() }
      return _trackId
    }
    set {
      let oldToken: NitroRegistrationToken?
      let shouldAttach: Bool
      lock.lock()
      if isDisposed || _trackId == newValue {
        lock.unlock()
        return
      }
      _trackId = newValue
      oldToken = sinkToken
      sinkToken = nil
      shouldAttach = !isDetachedAfterAttach && (newValue != nil && !(newValue?.isEmpty ?? true))
      lock.unlock()

      oldToken?.cancel()
      view.resetFrameState()

      if shouldAttach, let id = newValue, !id.isEmpty {
        attachSink(for: id)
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

  private func handleWindowAttachmentChanged(_ isAttached: Bool) {
    if isAttached {
      let trackToReattach: String?
      lock.lock()
      isDetachedAfterAttach = false
      if !isDisposed, sinkToken == nil, let id = _trackId, !id.isEmpty {
        trackToReattach = id
      } else {
        trackToReattach = nil
      }
      lock.unlock()

      if let id = trackToReattach {
        attachSink(for: id)
      }
    } else {
      // Keep active PiP streaming if PiP is currently presenting while detached.
      guard !view.isCurrentlyInPiP else { return }
      let oldToken: NitroRegistrationToken?
      lock.lock()
      isDetachedAfterAttach = true
      oldToken = sinkToken
      sinkToken = nil
      lock.unlock()

      oldToken?.cancel()
    }
  }

  private func attachSink(for id: String) {
    let token = NitroWebRTCSPI.shared.attachVideoSink(trackId: id, sink: view)
    let staleToken: NitroRegistrationToken?
    lock.lock()
    if isDisposed || isDetachedAfterAttach || _trackId != id {
      staleToken = token
    } else {
      staleToken = sinkToken
      sinkToken = token
    }
    lock.unlock()
    staleToken?.cancel()
  }

  private func teardown(markDisposed: Bool) {
    let oldToken: NitroRegistrationToken?
    let alreadyDisposed: Bool
    lock.lock()
    alreadyDisposed = isDisposed
    if markDisposed {
      isDisposed = true
      _trackId = nil
    }
    oldToken = sinkToken
    sinkToken = nil
    lock.unlock()

    if alreadyDisposed && oldToken == nil {
      view.setWindowAttachmentCounted(false)
      return
    }

    onFirstFrameRendered = nil
    onVideoSizeChanged = nil
    let videoView = view
    videoView.onFirstFrameCallback = nil
    videoView.onVideoSizeCallback = nil
    videoView.onWindowAttachmentChanged = nil
    videoView.setWindowAttachmentCounted(false)
    oldToken?.cancel()

    DispatchQueue.main.async {
      videoView.stopPiP()
      videoView.isPiPEnabled = false
      videoView.resetFrameState()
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
