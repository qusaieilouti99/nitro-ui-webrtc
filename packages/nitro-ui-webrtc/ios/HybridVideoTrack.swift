internal import AVFoundation
internal import Foundation
internal import NitroModules
internal import NitroWebRTCSPI
internal import WebRTC

final class HybridVideoTrack: HybridVideoTrackSpec {
  let nativeVideoTrack: RTCVideoTrack
  let isLocal: Bool

  private let cachedId: String
  private let lock = NSLock()
  private var capturer: RTCCameraVideoCapturer?
  private var capturerDelegateProxy: ProcessingCapturerDelegate?
  private var currentDevice: AVCaptureDevice?
  private var currentWidth: Int = 1280
  private var currentHeight: Int = 720
  private var currentFps: Int = 30
  private var currentFacing: CameraFacing = .front
  private var onStopCallback: (() -> Void)?
  private var _muted: Bool = false
  private var isStopped = false
  private var hasUnregistered = false

  private var nextListenerId: UInt64 = 1
  private var endedListeners: [UInt64: any Callback<(), Void>] = [:]
  private var muteListeners: [UInt64: any Callback<(Bool), Void>] = [:]

  init(
    nativeTrack: RTCVideoTrack,
    capturer: RTCCameraVideoCapturer? = nil,
    capturerDelegateProxy: ProcessingCapturerDelegate? = nil,
    device: AVCaptureDevice? = nil,
    facing: CameraFacing = .front,
    width: Int = 1280,
    height: Int = 720,
    fps: Int = 30,
    isLocal: Bool? = nil,
    onStop: (() -> Void)? = nil
  ) throws {
    self.nativeVideoTrack = nativeTrack
    self.cachedId = nativeTrack.trackId
    self.capturer = capturer
    self.capturerDelegateProxy = capturerDelegateProxy
    self.currentDevice = device
    self.isLocal = isLocal ?? (capturer != nil)
    self.currentFacing = facing
    self.currentWidth = width
    self.currentHeight = height
    self.currentFps = fps
    self.onStopCallback = onStop
    try super.init()
    NitroWebRTCTrackRegistry.register(nativeTrack)
    WebRTCEngine.shared.adjustVideoTracks(1)
    WebRTCEngine.shared.registerVideoTrack(self)
  }

  deinit {
    let shouldUnregister: Bool
    let capturerToStop: RTCCameraVideoCapturer?

    lock.lock()
    shouldUnregister = !hasUnregistered
    hasUnregistered = true
    capturerToStop = isStopped ? nil : capturer
    // Wrapper GC/deinit must NEVER stop an external source (only explicit JS `track.stop()` does).
    isStopped = true
    capturer = nil
    capturerDelegateProxy = nil
    onStopCallback = nil
    lock.unlock()

    if let capturerToStop {
      WebRTCEngine.shared.captureQueue.async {
        capturerToStop.stopCapture()
      }
    }
    if shouldUnregister {
      WebRTCEngine.shared.unregisterVideoTrack(id: cachedId, identity: ObjectIdentifier(self))
      NitroWebRTCTrackRegistry.unregister(nativeVideoTrack)
      WebRTCEngine.shared.adjustVideoTracks(-1)
    }
  }

  var memorySize: Int {
    return 4096
  }

  var id: String {
    return cachedId
  }

  var kind: MediaKind {
    return .video
  }

  var label: String {
    lock.lock()
    defer { lock.unlock() }
    if let device = currentDevice {
      return device.localizedName
    }
    if capturer != nil {
      return "Local Camera"
    }
    return isLocal ? "Local Video" : "Remote Video"
  }

  var muted: Bool {
    lock.lock()
    defer { lock.unlock() }
    return _muted
  }

  var readyState: TrackReadyState {
    lock.lock()
    let stopped = isStopped
    lock.unlock()
    if stopped {
      return .ended
    }
    return WebRTCConverters.toTrackReadyState(nativeVideoTrack.readyState)
  }

  var enabled: Bool {
    get { return nativeVideoTrack.isEnabled }
    set {
      let changed = (nativeVideoTrack.isEnabled != newValue)
      nativeVideoTrack.isEnabled = newValue
      if changed {
        WebRTCEngine.shared.updateVideoTrack(self)
      }
    }
  }

  func spiTrackInfo() -> NitroTrackInfo {
    lock.lock()
    let currentMuted = _muted
    let stopped = isStopped
    lock.unlock()
    let state: NitroTrackState = (stopped || nativeVideoTrack.readyState != .live) ? .ended : .live
    return NitroTrackInfo(
      id: cachedId,
      kind: .video,
      isLocal: isLocal,
      enabled: nativeVideoTrack.isEnabled,
      muted: currentMuted,
      readyState: state
    )
  }

  /// Updates the source-driven `muted` state independently of `enabled` and notifies listeners.
  func setSourceMuted(_ muted: Bool) {
    lock.lock()
    let changed = (_muted != muted)
    _muted = muted
    lock.unlock()
    if changed {
      WebRTCEngine.shared.updateVideoTrack(self)
      emitMuteChange(muted: muted)
    }
  }

  /// Propagates dynamic resolution/fps updates from an external SPI video source.
  func updateExternalSettings(width: Int32, height: Int32, fps: Int32) {
    lock.lock()
    currentWidth = Int(width)
    currentHeight = Int(height)
    currentFps = Int(fps)
    lock.unlock()
  }

  /// Marks this track ended when its backing external SPI video source terminates natively.
  func notifyExternalEnded() {
    let listenersToNotify: [any Callback<(), Void>]
    let shouldUnregister: Bool
    lock.lock()
    if isStopped {
      lock.unlock()
      return
    }
    isStopped = true
    shouldUnregister = !hasUnregistered
    hasUnregistered = true
    onStopCallback = nil
    listenersToNotify = Array(endedListeners.values)
    endedListeners.removeAll()
    muteListeners.removeAll()
    lock.unlock()

    nativeVideoTrack.isEnabled = false
    if shouldUnregister {
      WebRTCEngine.shared.unregisterVideoTrack(id: cachedId, identity: ObjectIdentifier(self))
      NitroWebRTCTrackRegistry.unregister(nativeVideoTrack)
      WebRTCEngine.shared.adjustVideoTracks(-1)
    }
    for listener in listenersToNotify {
      listener.callAndForget(())
    }
  }

  func stop() throws {
    let listenersToNotify: [any Callback<(), Void>]
    let capturerToStop: RTCCameraVideoCapturer?
    let stopHandler: (() -> Void)?
    let shouldUnregister: Bool

    lock.lock()
    if isStopped {
      lock.unlock()
      return
    }
    isStopped = true
    shouldUnregister = !hasUnregistered
    hasUnregistered = true
    capturerToStop = capturer
    stopHandler = onStopCallback
    capturer = nil
    capturerDelegateProxy = nil
    onStopCallback = nil
    listenersToNotify = Array(endedListeners.values)
    endedListeners.removeAll()
    muteListeners.removeAll()
    lock.unlock()

    nativeVideoTrack.isEnabled = false
    if shouldUnregister {
      WebRTCEngine.shared.unregisterVideoTrack(id: cachedId, identity: ObjectIdentifier(self))
      NitroWebRTCTrackRegistry.unregister(nativeVideoTrack)
      WebRTCEngine.shared.adjustVideoTracks(-1)
    }
    stopHandler?()
    if let capturerToStop {
      WebRTCEngine.shared.captureQueue.async {
        capturerToStop.stopCapture()
      }
    }

    for listener in listenersToNotify {
      listener.callAndForget(())
    }
  }

  func addOnEndedListener(listener: any Callback<(), Void>) throws -> ListenerSubscription {
    lock.lock()
    if isStopped {
      lock.unlock()
      listener.callAndForget(())
      return ListenerSubscription(remove: Callback_void.native {})
    }
    let id = nextListenerId
    nextListenerId += 1
    endedListeners[id] = listener
    lock.unlock()

    return ListenerSubscription(remove: Callback_void.native { [weak self] in
      guard let self else { return }
      self.lock.lock()
      self.endedListeners.removeValue(forKey: id)
      self.lock.unlock()
    })
  }

  func addOnMuteChangeListener(listener: any Callback<(Bool), Void>) throws -> ListenerSubscription {
    lock.lock()
    let id = nextListenerId
    nextListenerId += 1
    muteListeners[id] = listener
    lock.unlock()

    return ListenerSubscription(remove: Callback_void.native { [weak self] in
      guard let self else { return }
      self.lock.lock()
      self.muteListeners.removeValue(forKey: id)
      self.lock.unlock()
    })
  }

  func getSettings() throws -> VideoTrackSettings {
    lock.lock()
    let device = currentDevice
    let hasCapturer = capturer != nil
    let width = currentWidth
    let height = currentHeight
    let fps = currentFps
    let facing = currentFacing
    lock.unlock()

    let zoom = Double(device?.videoZoomFactor ?? 1.0)
    let minZoom = Double(device?.minAvailableVideoZoomFactor ?? 1.0)
    let maxZoom = Double(min(device?.maxAvailableVideoZoomFactor ?? 1.0, 16.0))
    let hasTorch = device?.hasTorch ?? false
    let torchEnabled = (device?.torchMode ?? .off) == .on

    return VideoTrackSettings(
      width: Double(width),
      height: Double(height),
      fps: Double(fps),
      facing: hasCapturer ? facing : nil,
      deviceId: device?.uniqueID,
      zoom: zoom,
      minZoom: minZoom,
      maxZoom: maxZoom,
      hasTorch: hasTorch,
      torchEnabled: torchEnabled
    )
  }

  func switchCamera() throws -> any Promise<Void> {
    lock.lock()
    let hasCapturer = capturer != nil
    let targetFacing: CameraFacing = (currentFacing == .front) ? .back : .front
    let targetWidth = currentWidth
    let targetHeight = currentHeight
    let targetFps = currentFps
    lock.unlock()

    guard hasCapturer else {
      return Promise_void.rejected(
        with: RuntimeError("Cannot switchCamera() on a non-camera, remote, or stopped VideoTrack.")
      )
    }

    return try applyConstraints(
      constraints: VideoConstraints(
        facing: targetFacing,
        deviceId: nil,
        width: Double(targetWidth),
        height: Double(targetHeight),
        fps: Double(targetFps)
      )
    )
  }

  func setZoom(zoom: Double) throws -> any Promise<Void> {
    return Promise_void.parallel(WebRTCEngine.shared.captureQueue) { [weak self] in
      guard let self else { throw RuntimeError("VideoTrack was deallocated.") }
      self.lock.lock()
      let device = self.currentDevice
      self.lock.unlock()
      guard let device else {
        throw RuntimeError("Zoom is only supported on local camera VideoTracks.")
      }
      let clamped = max(
        device.minAvailableVideoZoomFactor,
        min(CGFloat(zoom), min(device.maxAvailableVideoZoomFactor, 16.0))
      )
      try device.lockForConfiguration()
      defer { device.unlockForConfiguration() }
      device.videoZoomFactor = clamped
    }
  }

  func setTorch(enabled: Bool) throws -> any Promise<Void> {
    return Promise_void.parallel(WebRTCEngine.shared.captureQueue) { [weak self] in
      guard let self else { throw RuntimeError("VideoTrack was deallocated.") }
      self.lock.lock()
      let device = self.currentDevice
      self.lock.unlock()
      guard let device, device.hasTorch else {
        throw RuntimeError("Torch is not available on the current camera.")
      }
      try device.lockForConfiguration()
      defer { device.unlockForConfiguration() }
      device.torchMode = enabled ? .on : .off
    }
  }

  func applyConstraints(constraints: VideoConstraints) throws -> any Promise<Void> {
    let promise = Promise_void.pending()
    WebRTCEngine.shared.captureQueue.async { [weak self] in
      guard let self else {
        promise.reject(error: RuntimeError("VideoTrack was deallocated."))
        return
      }
      self.lock.lock()
      let activeCapturer = self.capturer
      let fallbackFacing = self.currentFacing
      let fallbackWidth = self.currentWidth
      let fallbackHeight = self.currentHeight
      let fallbackFps = self.currentFps
      self.lock.unlock()

      guard let activeCapturer else {
        promise.reject(
          error: RuntimeError("Cannot applyConstraints() on a non-camera, remote, or stopped VideoTrack.")
        )
        return
      }

      let targetFacing = constraints.facing ?? fallbackFacing
      let targetWidth = Int(constraints.width ?? Double(fallbackWidth))
      let targetHeight = Int(constraints.height ?? Double(fallbackHeight))
      let targetFps = Int(constraints.fps ?? Double(fallbackFps))

      guard let device = CameraCaptureHelper.findDevice(
        deviceId: constraints.deviceId,
        facing: targetFacing
      ) else {
        promise.reject(error: RuntimeError("No matching camera device found."))
        return
      }

      guard let selection = CameraCaptureHelper.selectFormat(
        for: device,
        targetWidth: targetWidth,
        targetHeight: targetHeight,
        targetFps: targetFps
      ) else {
        promise.reject(error: RuntimeError("No supported capture format found for camera."))
        return
      }

      activeCapturer.startCapture(with: device, format: selection.format, fps: selection.fps) { error in
        if let error {
          promise.reject(error: RuntimeError(error.localizedDescription))
          return
        }
        self.lock.lock()
        self.currentDevice = device
        self.currentFacing = device.position == .front ? .front : .back
        self.currentWidth = selection.width
        self.currentHeight = selection.height
        self.currentFps = selection.fps
        self.lock.unlock()
        promise.resolve(result: ())
      }
    }
    return promise
  }

  private func emitMuteChange(muted: Bool) {
    lock.lock()
    let listeners = Array(muteListeners.values)
    lock.unlock()
    for listener in listeners {
      listener.callAndForget(muted)
    }
  }
}
