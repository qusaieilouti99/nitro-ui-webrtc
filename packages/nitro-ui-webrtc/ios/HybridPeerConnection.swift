internal import Foundation
internal import NitroModules
internal import WebRTC

final class HybridPeerConnection: HybridPeerConnectionSpec {
  private static let baseMemoryBytes = 512 * 1024
  private static let maxPendingIceCandidates = 128
  private static let maxPendingTrackEvents = 64
  private static let maxPendingDataChannels = 64

  private let nativePeerConnection: RTCPeerConnection
  private var delegateProxy: PeerConnectionDelegateProxy?

  private let lock = NSLock()
  private var isClosed = false
  private var hasClosedNative = false
  private var _connectionState: PeerConnectionState = .new
  private var _iceConnectionState: IceConnectionState = .new
  private var _iceGatheringState: IceGatheringState = .new
  private var _signalingState: SignalingState = .stable

  private var nextListenerId: UInt64 = 1
  private var hasIceCandidateListener = false
  private var pendingIceCandidates: [IceCandidate?] = []
  private var hasTrackListener = false
  private var pendingTrackEvents: [TrackEvent] = []
  private var hasDataChannelListener = false
  private var pendingDataChannels: [any HybridDataChannelSpec] = []
  private var receiverStreamIds: [String: [String]] = [:]

  private var iceCandidateListeners: [UInt64: any Callback<(IceCandidate?), Void>] = [:]
  private var trackListeners: [UInt64: any Callback<(TrackEvent), Void>] = [:]
  private var dataChannelListeners: [UInt64: any Callback<(any HybridDataChannelSpec), Void>] = [:]
  private var negotiationListeners: [UInt64: any Callback<(), Void>] = [:]
  private var connectionStateListeners: [UInt64: any Callback<(PeerConnectionState), Void>] = [:]
  private var iceConnectionStateListeners: [UInt64: any Callback<(IceConnectionState), Void>] = [:]
  private var iceGatheringStateListeners: [UInt64: any Callback<(IceGatheringState), Void>] = [:]
  private var signalingStateListeners: [UInt64: any Callback<(SignalingState), Void>] = [:]

  init(configuration: RTCConfiguration) throws {
    let nativeConfig = WebRTCConverters.toNativeConfiguration(configuration)
    let constraints = RTCMediaConstraints(mandatoryConstraints: nil, optionalConstraints: nil)
    guard let pc = WebRTCEngine.shared.factory.peerConnection(
      with: nativeConfig,
      constraints: constraints,
      delegate: nil
    ) else {
      throw RuntimeError("Failed to create Chromium RTCPeerConnection.")
    }
    self.nativePeerConnection = pc
    try super.init()

    let proxy = PeerConnectionDelegateProxy(owner: self)
    self.delegateProxy = proxy
    self.nativePeerConnection.delegate = proxy
    WebRTCEngine.shared.adjustPeerConnections(1)
  }

  deinit {
    let shouldDecrement: Bool
    let shouldCloseNative: Bool
    lock.lock()
    shouldDecrement = !isClosed
    isClosed = true
    shouldCloseNative = !hasClosedNative
    hasClosedNative = true
    lock.unlock()

    nativePeerConnection.delegate = nil
    if shouldCloseNative {
      let pc = nativePeerConnection
      WebRTCEngine.shared.signalingQueue.async {
        pc.close()
      }
    }
    if shouldDecrement {
      WebRTCEngine.shared.adjustPeerConnections(-1)
    }
  }

  var memorySize: Int {
    lock.lock()
    let pendingBytes =
      (pendingIceCandidates.count * 256) +
      (pendingTrackEvents.count * 4096) +
      (pendingDataChannels.count * 2048)
    lock.unlock()
    return Self.baseMemoryBytes + pendingBytes
  }

  var connectionState: PeerConnectionState {
    lock.lock()
    defer { lock.unlock() }
    return _connectionState
  }

  var iceConnectionState: IceConnectionState {
    lock.lock()
    defer { lock.unlock() }
    return _iceConnectionState
  }

  var iceGatheringState: IceGatheringState {
    lock.lock()
    defer { lock.unlock() }
    return _iceGatheringState
  }

  var signalingState: SignalingState {
    lock.lock()
    defer { lock.unlock() }
    return _signalingState
  }

  var localDescription: SessionDescription? {
    guard let desc = nativePeerConnection.localDescription else { return nil }
    return WebRTCConverters.toSessionDescription(desc)
  }

  var remoteDescription: SessionDescription? {
    guard let desc = nativePeerConnection.remoteDescription else { return nil }
    return WebRTCConverters.toSessionDescription(desc)
  }

  func createOffer(options: OfferOptions?) throws -> any Promise<SessionDescription> {
    let promise = Promise___NitroWebRTC__SessionDescription.pending()
    let constraints = WebRTCConverters.toMediaConstraints(offerOptions: options)
    nativePeerConnection.offer(for: constraints) { sdp, error in
      if let error {
        promise.reject(error: RuntimeError(error.localizedDescription))
      } else if let sdp {
        promise.resolve(result: WebRTCConverters.toSessionDescription(sdp))
      } else {
        promise.reject(error: RuntimeError("createOffer() returned nil SDP."))
      }
    }
    return promise
  }

  func createAnswer(options: AnswerOptions?) throws -> any Promise<SessionDescription> {
    let promise = Promise___NitroWebRTC__SessionDescription.pending()
    let constraints = WebRTCConverters.toMediaConstraints(answerOptions: options)
    nativePeerConnection.answer(for: constraints) { sdp, error in
      if let error {
        promise.reject(error: RuntimeError(error.localizedDescription))
      } else if let sdp {
        promise.resolve(result: WebRTCConverters.toSessionDescription(sdp))
      } else {
        promise.reject(error: RuntimeError("createAnswer() returned nil SDP."))
      }
    }
    return promise
  }

  func setLocalDescription(description: SessionDescription?) throws -> any Promise<Void> {
    let promise = Promise_void.pending()
    if let description {
      let native = WebRTCConverters.toNativeSessionDescription(description)
      nativePeerConnection.setLocalDescription(native) { error in
        if let error {
          promise.reject(error: RuntimeError(error.localizedDescription))
        } else {
          promise.resolve(result: ())
        }
      }
    } else {
      nativePeerConnection.setLocalDescriptionWithCompletionHandler { error in
        if let error {
          promise.reject(error: RuntimeError(error.localizedDescription))
        } else {
          promise.resolve(result: ())
        }
      }
    }
    return promise
  }

  func setRemoteDescription(description: SessionDescription) throws -> any Promise<Void> {
    let promise = Promise_void.pending()
    let native = WebRTCConverters.toNativeSessionDescription(description)
    nativePeerConnection.setRemoteDescription(native) { error in
      if let error {
        promise.reject(error: RuntimeError(error.localizedDescription))
      } else {
        promise.resolve(result: ())
      }
    }
    return promise
  }

  func addIceCandidate(candidate: IceCandidate) throws -> any Promise<Void> {
    let promise = Promise_void.pending()
    let native = WebRTCConverters.toNativeIceCandidate(candidate)
    nativePeerConnection.add(native) { error in
      if let error {
        promise.reject(error: RuntimeError(error.localizedDescription))
      } else {
        promise.resolve(result: ())
      }
    }
    return promise
  }

  func restartIce() throws {
    nativePeerConnection.restartIce()
  }

  func getStats(track: (any HybridMediaStreamTrackSpec)?) throws -> any Promise<RTCStatsReport> {
    let promise = Promise___NitroWebRTC__RTCStatsReport.pending()
    if let track {
      let nativeId = track.id
      if let sender = nativePeerConnection.senders.first(where: { $0.track?.trackId == nativeId }) {
        nativePeerConnection.statistics(for: sender) { report in
          promise.resolve(result: WebRTCConverters.toStatsReport(report))
        }
        return promise
      }
      if let receiver = nativePeerConnection.receivers.first(where: { $0.track?.trackId == nativeId }) {
        nativePeerConnection.statistics(for: receiver) { report in
          promise.resolve(result: WebRTCConverters.toStatsReport(report))
        }
        return promise
      }
    }
    nativePeerConnection.statistics { report in
      promise.resolve(result: WebRTCConverters.toStatsReport(report))
    }
    return promise
  }

  func addTrack(track: any HybridMediaStreamTrackSpec, streamIds: [String]?) throws -> any HybridRtpSenderSpec {
    let nativeTrack: RTCMediaStreamTrack
    if let video = track as? HybridVideoTrack {
      nativeTrack = video.nativeVideoTrack
    } else if let audio = track as? HybridAudioTrack {
      nativeTrack = audio.nativeAudioTrack
    } else {
      throw RuntimeError("Unsupported MediaStreamTrack passed to addTrack().")
    }
    guard let sender = nativePeerConnection.add(nativeTrack, streamIds: streamIds ?? []) else {
      throw RuntimeError("addTrack() failed to create RTCRtpSender.")
    }
    return try HybridRtpSender(nativeSender: sender, peerConnection: nativePeerConnection)
  }

  func removeTrack(sender: any HybridRtpSenderSpec) throws {
    guard let hybridSender = sender as? HybridRtpSender else {
      throw RuntimeError("Invalid RtpSender passed to removeTrack().")
    }
    nativePeerConnection.removeTrack(hybridSender.nativeSender)
  }

  func addTransceiver(
    trackOrKind: Variant__any_HybridMediaStreamTrackSpec__MediaKind,
    options transceiverInit: RtpTransceiverInit?
  ) throws -> any HybridRtpTransceiverSpec {
    let nativeInit = RTCRtpTransceiverInit()
    if let dir = transceiverInit?.direction {
      nativeInit.direction = WebRTCConverters.toNativeTransceiverDirection(dir)
    }
    if let streamIds = transceiverInit?.streamIds {
      nativeInit.streamIds = streamIds
    }
    if let encodings = transceiverInit?.sendEncodings {
      nativeInit.sendEncodings = encodings.map { enc in
        let native = RTCRtpEncodingParameters()
        native.rid = enc.rid
        native.isActive = enc.active
        native.maxBitrateBps = enc.maxBitrateBps.map { NSNumber(value: Int($0)) }
        native.maxFramerate = enc.maxFramerate.map { NSNumber(value: $0) }
        native.scaleResolutionDownBy = enc.scaleResolutionDownBy.map { NSNumber(value: $0) }
        if let mode = enc.scalabilityMode {
          native.scalabilityMode = mode
        }
        return native
      }
    }

    let transceiver: RTCRtpTransceiver?
    switch trackOrKind {
    case .first(let track):
      let nativeTrack: RTCMediaStreamTrack
      if let video = track as? HybridVideoTrack {
        nativeTrack = video.nativeVideoTrack
      } else if let audio = track as? HybridAudioTrack {
        nativeTrack = audio.nativeAudioTrack
      } else {
        throw RuntimeError("Unsupported MediaStreamTrack passed to addTransceiver().")
      }
      transceiver = nativePeerConnection.addTransceiver(with: nativeTrack, init: nativeInit)
    case .second(let kind):
      transceiver = nativePeerConnection.addTransceiver(
        of: WebRTCConverters.toNativeMediaType(kind),
        init: nativeInit
      )
    }

    guard let transceiver else {
      throw RuntimeError("addTransceiver() failed to create RTCRtpTransceiver.")
    }
    return try HybridRtpTransceiver(nativeTransceiver: transceiver, peerConnection: nativePeerConnection)
  }

  func getSenders() throws -> [any HybridRtpSenderSpec] {
    return try nativePeerConnection.senders.map {
      try HybridRtpSender(nativeSender: $0, peerConnection: nativePeerConnection)
    }
  }

  func getReceivers() throws -> [any HybridRtpReceiverSpec] {
    return try nativePeerConnection.receivers.map {
      try HybridRtpReceiver(nativeReceiver: $0, peerConnection: nativePeerConnection)
    }
  }

  func getTransceivers() throws -> [any HybridRtpTransceiverSpec] {
    return try nativePeerConnection.transceivers.map {
      try HybridRtpTransceiver(nativeTransceiver: $0, peerConnection: nativePeerConnection)
    }
  }

  func createDataChannel(label: String, options channelInit: DataChannelInit?) throws -> any HybridDataChannelSpec {
    let config = RTCDataChannelConfiguration()
    if let ordered = channelInit?.ordered { config.isOrdered = ordered }
    if let maxLife = channelInit?.maxPacketLifeTime { config.maxPacketLifeTime = Int32(maxLife) }
    if let maxRetrans = channelInit?.maxRetransmits { config.maxRetransmits = Int32(maxRetrans) }
    if let proto = channelInit?.subprotocol { config.`protocol` = proto }
    if let negotiated = channelInit?.negotiated { config.isNegotiated = negotiated }
    if let id = channelInit?.id { config.channelId = Int32(id) }

    guard let channel = nativePeerConnection.dataChannel(forLabel: label, configuration: config) else {
      throw RuntimeError("Failed to create DataChannel '\(label)'.")
    }
    return try HybridDataChannel(nativeChannel: channel)
  }

  func addOnIceCandidateListener(listener: any Callback<(IceCandidate?), Void>) throws -> ListenerSubscription {
    let buffered: [IceCandidate?]
    lock.lock()
    let id = nextListenerId
    nextListenerId += 1
    iceCandidateListeners[id] = listener
    hasIceCandidateListener = true
    buffered = pendingIceCandidates
    pendingIceCandidates.removeAll()
    lock.unlock()

    for candidate in buffered {
      listener.callAndForget(candidate)
    }

    return ListenerSubscription(remove: Callback_void.native { [weak self] in
      guard let self else { return }
      self.lock.lock()
      self.iceCandidateListeners.removeValue(forKey: id)
      self.lock.unlock()
    })
  }

  func addOnTrackListener(listener: any Callback<(TrackEvent), Void>) throws -> ListenerSubscription {
    let buffered: [TrackEvent]
    lock.lock()
    let id = nextListenerId
    nextListenerId += 1
    trackListeners[id] = listener
    hasTrackListener = true
    buffered = pendingTrackEvents
    pendingTrackEvents.removeAll()
    lock.unlock()

    for event in buffered {
      listener.callAndForget(event)
    }

    return ListenerSubscription(remove: Callback_void.native { [weak self] in
      guard let self else { return }
      self.lock.lock()
      self.trackListeners.removeValue(forKey: id)
      self.lock.unlock()
    })
  }

  func addOnDataChannelListener(listener: any Callback<(any HybridDataChannelSpec), Void>) throws -> ListenerSubscription {
    let buffered: [any HybridDataChannelSpec]
    lock.lock()
    let id = nextListenerId
    nextListenerId += 1
    dataChannelListeners[id] = listener
    hasDataChannelListener = true
    buffered = pendingDataChannels
    pendingDataChannels.removeAll()
    lock.unlock()

    for channel in buffered {
      listener.callAndForget(channel)
    }

    return ListenerSubscription(remove: Callback_void.native { [weak self] in
      guard let self else { return }
      self.lock.lock()
      self.dataChannelListeners.removeValue(forKey: id)
      self.lock.unlock()
    })
  }

  func addOnNegotiationNeededListener(listener: any Callback<(), Void>) throws -> ListenerSubscription {
    lock.lock()
    let id = nextListenerId
    nextListenerId += 1
    negotiationListeners[id] = listener
    lock.unlock()

    return ListenerSubscription(remove: Callback_void.native { [weak self] in
      guard let self else { return }
      self.lock.lock()
      self.negotiationListeners.removeValue(forKey: id)
      self.lock.unlock()
    })
  }

  func addOnConnectionStateChangeListener(listener: any Callback<(PeerConnectionState), Void>) throws -> ListenerSubscription {
    lock.lock()
    let id = nextListenerId
    nextListenerId += 1
    connectionStateListeners[id] = listener
    lock.unlock()

    return ListenerSubscription(remove: Callback_void.native { [weak self] in
      guard let self else { return }
      self.lock.lock()
      self.connectionStateListeners.removeValue(forKey: id)
      self.lock.unlock()
    })
  }

  func addOnIceConnectionStateChangeListener(listener: any Callback<(IceConnectionState), Void>) throws -> ListenerSubscription {
    lock.lock()
    let id = nextListenerId
    nextListenerId += 1
    iceConnectionStateListeners[id] = listener
    lock.unlock()

    return ListenerSubscription(remove: Callback_void.native { [weak self] in
      guard let self else { return }
      self.lock.lock()
      self.iceConnectionStateListeners.removeValue(forKey: id)
      self.lock.unlock()
    })
  }

  func addOnIceGatheringStateChangeListener(listener: any Callback<(IceGatheringState), Void>) throws -> ListenerSubscription {
    lock.lock()
    let id = nextListenerId
    nextListenerId += 1
    iceGatheringStateListeners[id] = listener
    lock.unlock()

    return ListenerSubscription(remove: Callback_void.native { [weak self] in
      guard let self else { return }
      self.lock.lock()
      self.iceGatheringStateListeners.removeValue(forKey: id)
      self.lock.unlock()
    })
  }

  func addOnSignalingStateChangeListener(listener: any Callback<(SignalingState), Void>) throws -> ListenerSubscription {
    lock.lock()
    let id = nextListenerId
    nextListenerId += 1
    signalingStateListeners[id] = listener
    lock.unlock()

    return ListenerSubscription(remove: Callback_void.native { [weak self] in
      guard let self else { return }
      self.lock.lock()
      self.signalingStateListeners.removeValue(forKey: id)
      self.lock.unlock()
    })
  }

  func close() throws {
    let shouldDecrement: Bool
    let shouldCloseNative: Bool
    lock.lock()
    shouldDecrement = !isClosed
    isClosed = true
    shouldCloseNative = !hasClosedNative
    hasClosedNative = true
    _connectionState = .closed
    _iceConnectionState = .closed
    _signalingState = .closed
    pendingIceCandidates.removeAll()
    pendingTrackEvents.removeAll()
    pendingDataChannels.removeAll()
    receiverStreamIds.removeAll()
    iceCandidateListeners.removeAll()
    trackListeners.removeAll()
    dataChannelListeners.removeAll()
    negotiationListeners.removeAll()
    connectionStateListeners.removeAll()
    iceConnectionStateListeners.removeAll()
    iceGatheringStateListeners.removeAll()
    signalingStateListeners.removeAll()
    lock.unlock()

    nativePeerConnection.delegate = nil
    if shouldCloseNative {
      let pc = nativePeerConnection
      WebRTCEngine.shared.signalingQueue.async {
        pc.close()
      }
    }
    if shouldDecrement {
      WebRTCEngine.shared.adjustPeerConnections(-1)
    }
  }

  // MARK: - Delegate Handlers

  func handleSignalingStateChange(_ state: RTCSignalingState) {
    let mapped = WebRTCConverters.toSignalingState(state)
    lock.lock()
    if isClosed {
      lock.unlock()
      return
    }
    _signalingState = mapped
    let listeners = Array(signalingStateListeners.values)
    lock.unlock()
    for listener in listeners {
      listener.callAndForget(mapped)
    }
  }

  func handleConnectionStateChange(_ state: RTCPeerConnectionState) {
    let mapped = WebRTCConverters.toPeerConnectionState(state)
    lock.lock()
    if isClosed {
      lock.unlock()
      return
    }
    _connectionState = mapped
    let listeners = Array(connectionStateListeners.values)
    lock.unlock()
    for listener in listeners {
      listener.callAndForget(mapped)
    }
  }

  func handleIceConnectionStateChange(_ state: RTCIceConnectionState) {
    let mapped = WebRTCConverters.toIceConnectionState(state)
    lock.lock()
    if isClosed {
      lock.unlock()
      return
    }
    _iceConnectionState = mapped
    let listeners = Array(iceConnectionStateListeners.values)
    lock.unlock()
    for listener in listeners {
      listener.callAndForget(mapped)
    }
  }

  func handleIceGatheringStateChange(_ state: RTCIceGatheringState) {
    let mapped = WebRTCConverters.toIceGatheringState(state)
    lock.lock()
    if isClosed {
      lock.unlock()
      return
    }
    _iceGatheringState = mapped
    let listeners = Array(iceGatheringStateListeners.values)
    lock.unlock()
    for listener in listeners {
      listener.callAndForget(mapped)
    }
    if mapped == .complete {
      emitIceCandidate(nil)
    }
  }

  func handleIceCandidate(_ candidate: RTCIceCandidate) {
    emitIceCandidate(WebRTCConverters.toIceCandidate(candidate))
  }

  private func emitIceCandidate(_ candidate: IceCandidate?) {
    lock.lock()
    if isClosed {
      lock.unlock()
      return
    }
    let listeners = Array(iceCandidateListeners.values)
    if listeners.isEmpty && !hasIceCandidateListener {
      if pendingIceCandidates.count < Self.maxPendingIceCandidates {
        pendingIceCandidates.append(candidate)
      }
      lock.unlock()
      return
    }
    lock.unlock()
    for listener in listeners {
      listener.callAndForget(candidate)
    }
  }

  func handleNegotiationNeeded() {
    lock.lock()
    if isClosed {
      lock.unlock()
      return
    }
    let listeners = Array(negotiationListeners.values)
    lock.unlock()
    for listener in listeners {
      listener.callAndForget(())
    }
  }

  func handleDataChannel(_ channel: RTCDataChannel) {
    guard let wrapped = try? HybridDataChannel(nativeChannel: channel) else { return }
    lock.lock()
    if isClosed {
      lock.unlock()
      return
    }
    let listeners = Array(dataChannelListeners.values)
    if listeners.isEmpty && !hasDataChannelListener {
      if pendingDataChannels.count < Self.maxPendingDataChannels {
        pendingDataChannels.append(wrapped)
      }
      lock.unlock()
      return
    }
    lock.unlock()
    for listener in listeners {
      listener.callAndForget(wrapped)
    }
  }

  func handleAddReceiver(_ receiver: RTCRtpReceiver, streams: [RTCMediaStream]) {
    let ids = streams.map { $0.streamId }
    lock.lock()
    if isClosed {
      lock.unlock()
      return
    }
    if receiverStreamIds.count >= Self.maxPendingTrackEvents * 2 {
      receiverStreamIds.removeAll()
    }
    receiverStreamIds[receiver.receiverId] = ids
    lock.unlock()
  }

  func handleTrack(transceiver: RTCRtpTransceiver) {
    guard let nativeTrack = transceiver.receiver.track else {
      return
    }
    lock.lock()
    if isClosed {
      lock.unlock()
      return
    }
    let streamIds = receiverStreamIds.removeValue(forKey: transceiver.receiver.receiverId) ?? []
    lock.unlock()

    guard let wrappedTrack = try? WebRTCConverters.wrapTrack(nativeTrack),
          let wrappedReceiver = try? HybridRtpReceiver(
            nativeReceiver: transceiver.receiver,
            peerConnection: nativePeerConnection
          ),
          let wrappedTransceiver = try? HybridRtpTransceiver(
            nativeTransceiver: transceiver,
            peerConnection: nativePeerConnection
          ) else {
      return
    }
    let event = TrackEvent(
      track: wrappedTrack,
      receiver: wrappedReceiver,
      transceiver: wrappedTransceiver,
      streamIds: streamIds
    )
    lock.lock()
    if isClosed {
      lock.unlock()
      return
    }
    let listeners = Array(trackListeners.values)
    if listeners.isEmpty && !hasTrackListener {
      if pendingTrackEvents.count < Self.maxPendingTrackEvents {
        pendingTrackEvents.append(event)
      }
      lock.unlock()
      return
    }
    lock.unlock()
    for listener in listeners {
      listener.callAndForget(event)
    }
  }
}
