internal import Foundation
internal import WebRTC

/// Process-wide singleton managing the upstream Chromium WebRTC factory, dedicated
/// off-main-thread queues, and live resource counters for diagnostics.
final class WebRTCEngine {
  static let shared = WebRTCEngine()
  static let chromiumMilestone = "M159"

  let signalingQueue = DispatchQueue(label: "com.nitroui.webrtc.signaling", qos: .userInitiated)
  let captureQueue = DispatchQueue(label: "com.nitroui.webrtc.capture", qos: .userInitiated)
  let audioQueue = DispatchQueue(label: "com.nitroui.webrtc.audio", qos: .userInitiated)
  let renderQueue = DispatchQueue(label: "com.nitroui.webrtc.render", qos: .userInteractive)

  private let lock = NSLock()
  private let factoryLock = NSLock()
  private var _factory: RTCPeerConnectionFactory?
  private var _hasScheduledWarmUp = false

  private var _activePeerConnections = 0
  private var _activeVideoTracks = 0
  private var _activeAudioTracks = 0
  private var _activeDataChannels = 0
  private var _activeVideoViews = 0

  private init() {
    NitroWebRTCSPIBootstrap.ensureRegistered()
    warmUpAsync()
  }

  /// Triggers background warmup of SSL and `RTCPeerConnectionFactory` on `signalingQueue`.
  static func warmUp() {
    shared.warmUpAsync()
  }

  /// Pre-warms SSL and the Chromium PeerConnectionFactory off the main thread.
  func warmUpAsync() {
    lock.lock()
    if _hasScheduledWarmUp {
      lock.unlock()
      return
    }
    _hasScheduledWarmUp = true
    lock.unlock()

    signalingQueue.async { [weak self] in
      guard let self else { return }
      _ = self.factory
    }
  }

  /// Lazily initializes SSL and the hardware-accelerated encoder/decoder factory.
  var factory: RTCPeerConnectionFactory {
    factoryLock.lock()
    defer { factoryLock.unlock() }
    if let existing = _factory {
      return existing
    }
    RTCInitializeSSL()
    let encoderFactory = RTCDefaultVideoEncoderFactory()
    let decoderFactory = RTCDefaultVideoDecoderFactory()
    let created = RTCPeerConnectionFactory(
      encoderFactory: encoderFactory,
      decoderFactory: decoderFactory
    )
    _factory = created
    return created
  }

  func adjustPeerConnections(_ delta: Int) {
    lock.lock()
    _activePeerConnections = max(0, _activePeerConnections + delta)
    lock.unlock()
  }

  func adjustVideoTracks(_ delta: Int) {
    lock.lock()
    _activeVideoTracks = max(0, _activeVideoTracks + delta)
    lock.unlock()
  }

  func adjustAudioTracks(_ delta: Int) {
    lock.lock()
    _activeAudioTracks = max(0, _activeAudioTracks + delta)
    lock.unlock()
  }

  func adjustDataChannels(_ delta: Int) {
    lock.lock()
    _activeDataChannels = max(0, _activeDataChannels + delta)
    lock.unlock()
  }

  func adjustVideoViews(_ delta: Int) {
    lock.lock()
    _activeVideoViews = max(0, _activeVideoViews + delta)
    lock.unlock()
  }

  func debugSnapshot() -> WebRTCDebugStats {
    lock.lock()
    defer { lock.unlock() }
    let hasE2EEHooks = RTCRtpSender.instancesRespond(
      to: NSSelectorFromString("setNativeFrameTransformerPointer:")
    ) || RTCRtpSender.instancesRespond(
      to: NSSelectorFromString("setNativeFrameEncryptorPointer:")
    )
    return WebRTCDebugStats(
      chromiumMilestone: Self.chromiumMilestone,
      platformEngine: "Chromium WebRTC (iOS)",
      supportsNativeFrameEncryption: hasE2EEHooks,
      activePeerConnections: Double(_activePeerConnections),
      activeVideoTracks: Double(_activeVideoTracks),
      activeAudioTracks: Double(_activeAudioTracks),
      activeDataChannels: Double(_activeDataChannels),
      activeVideoViews: Double(_activeVideoViews)
    )
  }
}
