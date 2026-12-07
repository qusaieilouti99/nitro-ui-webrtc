internal import Foundation
internal import NitroWebRTCSPI
internal import NitroWebRTCSPIC
internal import WebRTC

/// Process-wide singleton managing the upstream Chromium WebRTC factory, dedicated
/// off-main-thread queues, live track/connection registries for `NitroWebRTCSPI`,
/// on-demand stats-backed audio level metering, and live resource counters for diagnostics.
final class WebRTCEngine {
  static let shared = WebRTCEngine()
  static let chromiumMilestone = "M159"

  private struct WeakAudioTrackBox {
    let identity: ObjectIdentifier
    weak var track: HybridAudioTrack?
  }

  private struct WeakVideoTrackBox {
    let identity: ObjectIdentifier
    weak var track: HybridVideoTrack?
  }

  private struct WeakPeerConnectionBox {
    let identity: ObjectIdentifier
    weak var peerConnection: HybridPeerConnection?
  }

  private struct WeakTrackLifecycleListener {
    weak var listener: NitroTrackLifecycleListener?
  }

  private struct WeakConnectionCountListener {
    weak var listener: NitroConnectionCountListener?
  }

  let signalingQueue = DispatchQueue(label: "com.nitroui.webrtc.signaling", qos: .userInitiated)
  let captureQueue = DispatchQueue(label: "com.nitroui.webrtc.capture", qos: .userInitiated)
  let audioQueue = DispatchQueue(label: "com.nitroui.webrtc.audio", qos: .userInitiated)
  let renderQueue = DispatchQueue(label: "com.nitroui.webrtc.render", qos: .userInteractive)
  private let spiEventQueue = DispatchQueue(label: "com.nitroui.webrtc.spi-events", qos: .userInitiated)

  private static let defaultAudioStageId = "default"

  private let lock = NSLock()
  private let factoryLock = NSLock()
  private let audioBridgeLock = NSLock()
  private var _factory: RTCPeerConnectionFactory?
  private var _hasScheduledWarmUp = false
  private var attachedCompositeAudioBridgePtr: Int64 = 0
  private var nextAudioStageGeneration: UInt64 = 1
  private var audioStageGenerations: [String: UInt64] = [:]

  private var _activePeerConnections = 0
  private var _activeVideoTracks = 0
  private var _activeAudioTracks = 0
  private var _activeDataChannels = 0
  private var _activeVideoViews = 0

  private var liveAudioTracks: [ObjectIdentifier: WeakAudioTrackBox] = [:]
  private var liveVideoTracks: [ObjectIdentifier: WeakVideoTrackBox] = [:]
  private var livePeerConnections: [ObjectIdentifier: WeakPeerConnectionBox] = [:]
  private var trackLifecycleListeners: [UUID: WeakTrackLifecycleListener] = [:]
  private var connectionCountListeners: [UUID: WeakConnectionCountListener] = [:]

  private var audioLevelListenerCount = 0
  private var audioLevelPollInFlight = false
  private var audioLevelTimer: DispatchSourceTimer?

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

  var supportsNativeAudioProcessing: Bool {
    return RTCPeerConnectionFactory.instancesRespond(
      to: NSSelectorFromString("setNitroAudioBridgePointer:")
    )
  }

  func attachAudioStage(
    id: String,
    stage: NitroAudioStage,
    handle: Int64
  ) throws -> NitroRegistrationToken {
    guard !id.isEmpty else {
      throw NitroWebRTCSPIError.invalidBridgeHandle("Audio stage id must not be empty.")
    }
    let selector = NSSelectorFromString("setNitroAudioBridgePointer:")
    guard RTCPeerConnectionFactory.instancesRespond(to: selector) else {
      throw NitroWebRTCSPIError.unsupported(
        "Native AudioBridge attachment requires a Chromium build with NitroAudioBridge (NWA1) hooks enabled."
      )
    }
    let activeFactory = factory
    audioBridgeLock.lock()
    let attached = id.withCString { cId in
      nitro_webrtc_attach_audio_stage(cId, stage.rawValue, handle)
    }
    guard attached != 0 else {
      audioBridgeLock.unlock()
      throw NitroWebRTCSPIError.invalidBridgeHandle(
        "Invalid or unregistered NitroAudioBridge handle (or audio stage table full). Register a NitroAudioBridge (NWA1) via nitro_webrtc_register_audio_bridge()."
      )
    }
    let compositePtr = nitro_webrtc_get_composite_audio_bridge_ptr()
    if compositePtr != attachedCompositeAudioBridgePtr {
      _ = activeFactory.perform(selector, with: NSNumber(value: compositePtr))
      attachedCompositeAudioBridgePtr = compositePtr
    }
    let generation = nextAudioStageGeneration
    nextAudioStageGeneration &+= 1
    audioStageGenerations[id] = generation
    audioBridgeLock.unlock()

    return ClosureRegistrationToken { [weak self] in
      self?.detachAudioStageIfMatching(id: id, generation: generation)
    }
  }

  func detachAudioStage(id: String) {
    guard !id.isEmpty else { return }
    audioBridgeLock.lock()
    audioStageGenerations.removeValue(forKey: id)
    id.withCString { cId in
      nitro_webrtc_detach_audio_stage(cId)
    }
    syncCompositeAudioBridgeOnDetachLocked()
    audioBridgeLock.unlock()
  }

  private func detachAudioStageIfMatching(id: String, generation: UInt64) {
    audioBridgeLock.lock()
    guard audioStageGenerations[id] == generation else {
      audioBridgeLock.unlock()
      return
    }
    audioStageGenerations.removeValue(forKey: id)
    id.withCString { cId in
      nitro_webrtc_detach_audio_stage(cId)
    }
    syncCompositeAudioBridgeOnDetachLocked()
    audioBridgeLock.unlock()
  }

  private func syncCompositeAudioBridgeOnDetachLocked() {
    let compositePtr = nitro_webrtc_get_composite_audio_bridge_ptr()
    guard compositePtr != attachedCompositeAudioBridgePtr else { return }
    let selector = NSSelectorFromString("setNitroAudioBridgePointer:")
    factoryLock.lock()
    let existingFactory = _factory
    factoryLock.unlock()
    if let existingFactory, RTCPeerConnectionFactory.instancesRespond(to: selector) {
      _ = existingFactory.perform(selector, with: NSNumber(value: compositePtr))
    }
    attachedCompositeAudioBridgePtr = compositePtr
  }

  func setNativeAudioBridge(token: Int64) throws {
    if token == 0 {
      detachAudioStage(id: Self.defaultAudioStageId)
      return
    }
    _ = try attachAudioStage(id: Self.defaultAudioStageId, stage: .denoise, handle: token)
  }

  // MARK: - Live PeerConnection & Track Registries

  func registerPeerConnection(_ pc: HybridPeerConnection) {
    let key = ObjectIdentifier(pc)
    lock.lock()
    livePeerConnections[key] = WeakPeerConnectionBox(identity: key, peerConnection: pc)
    lock.unlock()
  }

  func unregisterPeerConnection(_ pc: HybridPeerConnection) {
    let key = ObjectIdentifier(pc)
    lock.lock()
    livePeerConnections.removeValue(forKey: key)
    lock.unlock()
  }

  func registerAudioTrack(_ track: HybridAudioTrack) {
    let key = ObjectIdentifier(track)
    let info = track.spiTrackInfo()
    lock.lock()
    liveAudioTracks[key] = WeakAudioTrackBox(identity: key, track: track)
    let listeners = collectTrackLifecycleListenersLocked()
    if !listeners.isEmpty {
      spiEventQueue.async {
        for listener in listeners {
          listener.onTrackAdded(info)
        }
      }
    }
    lock.unlock()
  }

  func updateAudioTrack(_ track: HybridAudioTrack) {
    let key = ObjectIdentifier(track)
    let info = track.spiTrackInfo()
    lock.lock()
    guard liveAudioTracks[key] != nil else {
      lock.unlock()
      return
    }
    let listeners = collectTrackLifecycleListenersLocked()
    if !listeners.isEmpty {
      spiEventQueue.async {
        for listener in listeners {
          listener.onTrackUpdated(info)
        }
      }
    }
    lock.unlock()
  }

  func unregisterAudioTrack(id: String, identity: ObjectIdentifier) {
    lock.lock()
    guard liveAudioTracks.removeValue(forKey: identity) != nil else {
      lock.unlock()
      return
    }
    let listeners = collectTrackLifecycleListenersLocked()
    if !listeners.isEmpty {
      spiEventQueue.async {
        for listener in listeners {
          listener.onTrackRemoved(trackId: id, kind: .audio)
        }
      }
    }
    lock.unlock()
  }

  func registerVideoTrack(_ track: HybridVideoTrack) {
    let key = ObjectIdentifier(track)
    let info = track.spiTrackInfo()
    lock.lock()
    liveVideoTracks[key] = WeakVideoTrackBox(identity: key, track: track)
    let listeners = collectTrackLifecycleListenersLocked()
    if !listeners.isEmpty {
      spiEventQueue.async {
        for listener in listeners {
          listener.onTrackAdded(info)
        }
      }
    }
    lock.unlock()
  }

  func updateVideoTrack(_ track: HybridVideoTrack) {
    let key = ObjectIdentifier(track)
    let info = track.spiTrackInfo()
    lock.lock()
    guard liveVideoTracks[key] != nil else {
      lock.unlock()
      return
    }
    let listeners = collectTrackLifecycleListenersLocked()
    if !listeners.isEmpty {
      spiEventQueue.async {
        for listener in listeners {
          listener.onTrackUpdated(info)
        }
      }
    }
    lock.unlock()
  }

  func unregisterVideoTrack(id: String, identity: ObjectIdentifier) {
    lock.lock()
    guard liveVideoTracks.removeValue(forKey: identity) != nil else {
      lock.unlock()
      return
    }
    let listeners = collectTrackLifecycleListenersLocked()
    if !listeners.isEmpty {
      spiEventQueue.async {
        for listener in listeners {
          listener.onTrackRemoved(trackId: id, kind: .video)
        }
      }
    }
    lock.unlock()
  }

  func listAudioTracks() -> [NitroTrackInfo] {
    let tracks: [HybridAudioTrack]
    lock.lock()
    var deadKeys: [ObjectIdentifier] = []
    var active: [HybridAudioTrack] = []
    for (key, box) in liveAudioTracks {
      if let track = box.track {
        active.append(track)
      } else {
        deadKeys.append(key)
      }
    }
    for key in deadKeys {
      liveAudioTracks.removeValue(forKey: key)
    }
    lock.unlock()
    tracks = active
    return tracks.map { $0.spiTrackInfo() }
  }

  func listVideoTracks() -> [NitroTrackInfo] {
    let tracks: [HybridVideoTrack]
    lock.lock()
    var deadKeys: [ObjectIdentifier] = []
    var active: [HybridVideoTrack] = []
    for (key, box) in liveVideoTracks {
      if let track = box.track {
        active.append(track)
      } else {
        deadKeys.append(key)
      }
    }
    for key in deadKeys {
      liveVideoTracks.removeValue(forKey: key)
    }
    lock.unlock()
    tracks = active
    return tracks.map { $0.spiTrackInfo() }
  }

  var activePeerConnectionCount: Int {
    lock.lock()
    defer { lock.unlock() }
    return _activePeerConnections
  }

  func addTrackLifecycleListener(_ listener: NitroTrackLifecycleListener) -> NitroRegistrationToken {
    let id = UUID()
    lock.lock()
    trackLifecycleListeners[id] = WeakTrackLifecycleListener(listener: listener)
    lock.unlock()
    return ClosureRegistrationToken { [weak self] in
      guard let self else { return }
      self.lock.lock()
      self.trackLifecycleListeners.removeValue(forKey: id)
      self.lock.unlock()
    }
  }

  func addConnectionCountListener(_ listener: NitroConnectionCountListener) -> NitroRegistrationToken {
    let id = UUID()
    lock.lock()
    connectionCountListeners[id] = WeakConnectionCountListener(listener: listener)
    lock.unlock()
    return ClosureRegistrationToken { [weak self] in
      guard let self else { return }
      self.lock.lock()
      self.connectionCountListeners.removeValue(forKey: id)
      self.lock.unlock()
    }
  }

  @discardableResult
  func setTrackEnabled(trackId: String, enabled: Bool) -> Bool {
    let matchingAudio: [HybridAudioTrack]
    let matchingVideo: [HybridVideoTrack]
    lock.lock()
    matchingAudio = liveAudioTracks.values.compactMap { $0.track }.filter { $0.id == trackId }
    matchingVideo = liveVideoTracks.values.compactMap { $0.track }.filter { $0.id == trackId }
    lock.unlock()

    var updated = false
    for track in matchingAudio {
      track.enabled = enabled
      updated = true
    }
    for track in matchingVideo {
      track.enabled = enabled
      updated = true
    }
    return updated
  }

  func setAllLocalAudioEnabled(_ enabled: Bool) {
    let tracks: [HybridAudioTrack]
    lock.lock()
    tracks = liveAudioTracks.values.compactMap { $0.track }
    lock.unlock()
    for track in tracks where track.isLocal && track.readyState == .live {
      track.enabled = enabled
    }
  }

  func setAllLocalVideoEnabled(_ enabled: Bool) {
    let tracks: [HybridVideoTrack]
    lock.lock()
    tracks = liveVideoTracks.values.compactMap { $0.track }
    lock.unlock()
    for track in tracks where track.isLocal && track.readyState == .live {
      track.enabled = enabled
    }
  }

  // MARK: - On-Demand Stats-Backed Audio Level Metering

  func adjustAudioLevelListeners(_ delta: Int) {
    var shouldStart = false
    var timerToCancel: DispatchSourceTimer?

    lock.lock()
    audioLevelListenerCount = max(0, audioLevelListenerCount + delta)
    if audioLevelListenerCount > 0 && audioLevelTimer == nil {
      shouldStart = true
    } else if audioLevelListenerCount == 0, let existing = audioLevelTimer {
      audioLevelTimer = nil
      timerToCancel = existing
    }
    lock.unlock()

    if let timerToCancel {
      timerToCancel.cancel()
    }
    if shouldStart {
      let timer = DispatchSource.makeTimerSource(queue: signalingQueue)
      timer.schedule(deadline: .now() + .milliseconds(25), repeating: .milliseconds(100), leeway: .milliseconds(20))
      timer.setEventHandler { [weak self] in
        self?.pollAudioLevelsFromActiveConnections()
      }
      lock.lock()
      if audioLevelListenerCount > 0 && audioLevelTimer == nil {
        audioLevelTimer = timer
        lock.unlock()
        timer.resume()
      } else {
        lock.unlock()
        timer.cancel()
      }
    }
  }

  private func pollAudioLevelsFromActiveConnections() {
    let pcs: [HybridPeerConnection]
    lock.lock()
    guard audioLevelListenerCount > 0, !audioLevelPollInFlight else {
      lock.unlock()
      return
    }
    var deadKeys: [ObjectIdentifier] = []
    var active: [HybridPeerConnection] = []
    for (key, box) in livePeerConnections {
      if let pc = box.peerConnection {
        active.append(pc)
      } else {
        deadKeys.append(key)
      }
    }
    for key in deadKeys {
      livePeerConnections.removeValue(forKey: key)
    }
    guard !active.isEmpty else {
      lock.unlock()
      return
    }
    audioLevelPollInFlight = true
    lock.unlock()
    pcs = active

    let group = DispatchGroup()
    for pc in pcs {
      group.enter()
      pc.sampleAudioLevels { [weak self] localLevels, remoteLevels in
        self?.dispatchAudioLevels(localLevels: localLevels, remoteLevels: remoteLevels)
        group.leave()
      }
    }
    group.notify(queue: signalingQueue) { [weak self] in
      guard let self else { return }
      self.lock.lock()
      self.audioLevelPollInFlight = false
      self.lock.unlock()
    }
  }

  private func dispatchAudioLevels(localLevels: [String: Double], remoteLevels: [String: Double]) {
    guard !localLevels.isEmpty || !remoteLevels.isEmpty else { return }
    var matched: [(HybridAudioTrack, Double)] = []
    lock.lock()
    for box in liveAudioTracks.values {
      guard let track = box.track else { continue }
      if track.isLocal {
        if let level = localLevels[track.id] {
          matched.append((track, level))
        }
      } else {
        if let level = remoteLevels[track.id] {
          matched.append((track, level))
        }
      }
    }
    lock.unlock()
    for (track, level) in matched {
      track.updateAudioLevel(level)
    }
  }

  // MARK: - Live Resource Counters

  func adjustPeerConnections(_ delta: Int) {
    lock.lock()
    _activePeerConnections = max(0, _activePeerConnections + delta)
    let newCount = _activePeerConnections
    let listeners = collectConnectionCountListenersLocked()
    if !listeners.isEmpty {
      spiEventQueue.async {
        for listener in listeners {
          listener.onActivePeerConnectionCountChanged(newCount)
        }
      }
    }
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
    let activePCs = _activePeerConnections
    let activeVideos = _activeVideoTracks
    let activeAudios = _activeAudioTracks
    let activeDCs = _activeDataChannels
    let activeViews = _activeVideoViews
    lock.unlock()

    let hasE2EEHooks = RTCRtpSender.instancesRespond(
      to: NSSelectorFromString("setNativeFrameTransformerPointer:")
    ) || RTCRtpSender.instancesRespond(
      to: NSSelectorFromString("setNativeFrameEncryptorPointer:")
    )
    let hasAudioHooks = supportsNativeAudioProcessing

    return WebRTCDebugStats(
      chromiumMilestone: Self.chromiumMilestone,
      platformEngine: "Chromium WebRTC (iOS)",
      supportsNativeFrameEncryption: hasE2EEHooks,
      supportsNativeAudioProcessing: hasAudioHooks,
      activePeerConnections: Double(activePCs),
      activeVideoTracks: Double(activeVideos),
      activeAudioTracks: Double(activeAudios),
      activeDataChannels: Double(activeDCs),
      activeVideoViews: Double(activeViews)
    )
  }

  private func collectTrackLifecycleListenersLocked() -> [NitroTrackLifecycleListener] {
    var live: [NitroTrackLifecycleListener] = []
    var dead: [UUID] = []
    for (id, box) in trackLifecycleListeners {
      if let listener = box.listener {
        live.append(listener)
      } else {
        dead.append(id)
      }
    }
    for id in dead {
      trackLifecycleListeners.removeValue(forKey: id)
    }
    return live
  }

  private func collectConnectionCountListenersLocked() -> [NitroConnectionCountListener] {
    var live: [NitroConnectionCountListener] = []
    var dead: [UUID] = []
    for (id, box) in connectionCountListeners {
      if let listener = box.listener {
        live.append(listener)
      } else {
        dead.append(id)
      }
    }
    for id in dead {
      connectionCountListeners.removeValue(forKey: id)
    }
    return live
  }
}
