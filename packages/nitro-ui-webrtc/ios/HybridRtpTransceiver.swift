internal import Foundation
internal import NitroModules
internal import WebRTC

final class HybridRtpTransceiver: HybridRtpTransceiverSpec {
  let nativeTransceiver: RTCRtpTransceiver
  private weak var peerConnection: RTCPeerConnection?
  private let ownerLock = NSLock()
  private weak var ownerPeerConnection: HybridPeerConnection?

  init(
    nativeTransceiver: RTCRtpTransceiver,
    peerConnection: RTCPeerConnection?,
    ownerPeerConnection: HybridPeerConnection? = nil
  ) throws {
    self.nativeTransceiver = nativeTransceiver
    self.peerConnection = peerConnection
    self.ownerPeerConnection = ownerPeerConnection
    try super.init()
  }

  func attachOwnerPeerConnection(_ owner: HybridPeerConnection) {
    ownerLock.lock()
    if ownerPeerConnection == nil {
      ownerPeerConnection = owner
    }
    ownerLock.unlock()
  }

  var mid: String? {
    let value = nativeTransceiver.mid
    return value.isEmpty ? nil : value
  }

  var mediaType: MediaKind {
    return WebRTCConverters.toMediaKind(nativeTransceiver.mediaType)
  }

  var direction: TransceiverDirection {
    get { return WebRTCConverters.toTransceiverDirection(nativeTransceiver.direction) }
    set {
      var error: NSError?
      nativeTransceiver.setDirection(WebRTCConverters.toNativeTransceiverDirection(newValue), error: &error)
    }
  }

  var currentDirection: TransceiverDirection? {
    var dir = RTCRtpTransceiverDirection.inactive
    if nativeTransceiver.currentDirection(&dir) {
      return WebRTCConverters.toTransceiverDirection(dir)
    }
    return nil
  }

  var sender: any HybridRtpSenderSpec {
    ownerLock.lock()
    let owner = ownerPeerConnection
    ownerLock.unlock()
    return try! WebRTCConverters.wrapSender(
      nativeTransceiver.sender,
      peerConnection: peerConnection,
      ownerPeerConnection: owner
    )
  }

  var receiver: any HybridRtpReceiverSpec {
    ownerLock.lock()
    let owner = ownerPeerConnection
    ownerLock.unlock()
    return try! WebRTCConverters.wrapReceiver(
      nativeTransceiver.receiver,
      peerConnection: peerConnection,
      ownerPeerConnection: owner
    )
  }

  func setCodecPreferences(codecs: [RtpCodecCapability]) throws {
    let kindString = nativeTransceiver.mediaType == .audio
      ? kRTCMediaStreamTrackKindAudio
      : kRTCMediaStreamTrackKindVideo
    let senderCaps = WebRTCEngine.shared.factory.rtpSenderCapabilities(forKind: kindString).codecs
    let receiverCaps = WebRTCEngine.shared.factory.rtpReceiverCapabilities(forKind: kindString).codecs
    let available = senderCaps + receiverCaps

    var matched: [RTCRtpCodecCapability] = []
    for requested in codecs {
      let targetMime = requested.mimeType.lowercased()
      if let found = available.first(where: { cap in
        guard cap.mimeType.lowercased() == targetMime else { return false }
        if let cr = cap.clockRate, cr.intValue != Int(requested.clockRate) {
          return false
        }
        if let wantedFmtp = requested.sdpFmtpLine, !wantedFmtp.isEmpty {
          let actualFmtp = Self.formatFmtp(cap.parameters)
          if actualFmtp != wantedFmtp {
            return false
          }
        }
        return true
      }) {
        matched.append(found)
      }
    }

    try nativeTransceiver.setCodecPreferences(matched)
  }

  static func getSenderCapabilities(kind: MediaKind) throws -> [RtpCodecCapability] {
    let kindString = kind == .audio
      ? kRTCMediaStreamTrackKindAudio
      : kRTCMediaStreamTrackKindVideo
    let caps = WebRTCEngine.shared.factory.rtpSenderCapabilities(forKind: kindString).codecs
    return Self.mapCapabilities(caps)
  }

  static func getReceiverCapabilities(kind: MediaKind) throws -> [RtpCodecCapability] {
    let kindString = kind == .audio
      ? kRTCMediaStreamTrackKindAudio
      : kRTCMediaStreamTrackKindVideo
    let caps = WebRTCEngine.shared.factory.rtpReceiverCapabilities(forKind: kindString).codecs
    return Self.mapCapabilities(caps)
  }

  static func getCapabilities(kind: MediaKind) throws -> [RtpCodecCapability] {
    return try getSenderCapabilities(kind: kind)
  }

  private static func mapCapabilities(_ caps: [RTCRtpCodecCapability]) -> [RtpCodecCapability] {
    return caps.map { cap in
      let fmtp = Self.formatFmtp(cap.parameters)
      return RtpCodecCapability(
        mimeType: cap.mimeType,
        clockRate: cap.clockRate?.doubleValue ?? 0,
        channels: cap.numChannels?.doubleValue,
        sdpFmtpLine: fmtp.isEmpty ? nil : fmtp
      )
    }
  }

  func stop() throws {
    nativeTransceiver.stopInternal()
  }

  private static func formatFmtp(_ parameters: [String: String]) -> String {
    guard !parameters.isEmpty else { return "" }
    return parameters
      .sorted { $0.key < $1.key }
      .map { "\($0.key)=\($0.value)" }
      .joined(separator: ";")
  }
}
