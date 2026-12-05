internal import Foundation
internal import NitroModules
internal import WebRTC

enum WebRTCConverters {
  static func toNativeConfiguration(_ config: RTCConfiguration) -> WebRTC.RTCConfiguration {
    let native = WebRTC.RTCConfiguration()
    // Enforce modern Unified Plan semantics.
    native.sdpSemantics = .unifiedPlan

    if let servers = config.iceServers {
      native.iceServers = servers.map { server in
        if let username = server.username, let credential = server.credential {
          return RTCIceServer(urlStrings: server.urls, username: username, credential: credential)
        }
        return RTCIceServer(urlStrings: server.urls)
      }
    }

    if let policy = config.iceTransportPolicy {
      switch policy {
      case .all: native.iceTransportPolicy = .all
      case .relay: native.iceTransportPolicy = .relay
      }
    }

    if let bundle = config.bundlePolicy {
      switch bundle {
      case .balanced: native.bundlePolicy = .balanced
      case .maxCompat: native.bundlePolicy = .maxCompat
      case .maxBundle: native.bundlePolicy = .maxBundle
      }
    }

    if let rtcpMux = config.rtcpMuxPolicy {
      switch rtcpMux {
      case .negotiate: native.rtcpMuxPolicy = .negotiate
      case .require: native.rtcpMuxPolicy = .require
      }
    }

    if let poolSize = config.iceCandidatePoolSize {
      native.iceCandidatePoolSize = Int32(max(0, Int(poolSize)))
    }

    if let gathering = config.continualGatheringPolicy {
      switch gathering {
      case .gatherOnce: native.continualGatheringPolicy = .gatherOnce
      case .gatherContinually: native.continualGatheringPolicy = .gatherContinually
      }
    }

    if config.requireFrameEncryption == true {
      native.cryptoOptions = RTCCryptoOptions(
        srtpEnableGcmCryptoSuites: true,
        srtpPreferGcmCryptoSuites: true,
        srtpEnableAes128Sha1_32CryptoCipher: false,
        srtpEnableAes128Sha1_80CryptoCipher: false,
        srtpEnableEncryptedRtpHeaderExtensions: false,
        sframeRequireFrameEncryption: true
      )
    }

    return native
  }

  static func toSdpType(_ type: RTCSdpType) -> SdpType {
    switch type {
    case .offer: return .offer
    case .prAnswer: return .pranswer
    case .answer: return .answer
    case .rollback: return .rollback
    @unknown default: return .offer
    }
  }

  static func toNativeSdpType(_ type: SdpType) -> RTCSdpType {
    switch type {
    case .offer: return .offer
    case .pranswer: return .prAnswer
    case .answer: return .answer
    case .rollback: return .rollback
    }
  }

  static func toSessionDescription(_ desc: RTCSessionDescription) -> SessionDescription {
    return SessionDescription(type: toSdpType(desc.type), sdp: desc.sdp)
  }

  static func toNativeSessionDescription(_ desc: SessionDescription) -> RTCSessionDescription {
    return RTCSessionDescription(type: toNativeSdpType(desc.type), sdp: desc.sdp)
  }

  static func toIceCandidate(_ candidate: RTCIceCandidate) -> IceCandidate {
    return IceCandidate(
      candidate: candidate.sdp,
      sdpMid: candidate.sdpMid,
      sdpMLineIndex: Double(candidate.sdpMLineIndex)
    )
  }

  static func toNativeIceCandidate(_ candidate: IceCandidate) -> RTCIceCandidate {
    return RTCIceCandidate(
      sdp: candidate.candidate,
      sdpMLineIndex: Int32(candidate.sdpMLineIndex ?? 0),
      sdpMid: candidate.sdpMid
    )
  }

  static func toPeerConnectionState(_ state: RTCPeerConnectionState) -> PeerConnectionState {
    switch state {
    case .new: return .new
    case .connecting: return .connecting
    case .connected: return .connected
    case .disconnected: return .disconnected
    case .failed: return .failed
    case .closed: return .closed
    @unknown default: return .new
    }
  }

  static func toIceConnectionState(_ state: RTCIceConnectionState) -> IceConnectionState {
    switch state {
    case .new: return .new
    case .checking: return .checking
    case .connected: return .connected
    case .completed: return .completed
    case .failed: return .failed
    case .disconnected: return .disconnected
    case .closed: return .closed
    case .count: return .new
    @unknown default: return .new
    }
  }

  static func toIceGatheringState(_ state: RTCIceGatheringState) -> IceGatheringState {
    switch state {
    case .new: return .new
    case .gathering: return .gathering
    case .complete: return .complete
    @unknown default: return .new
    }
  }

  static func toSignalingState(_ state: RTCSignalingState) -> SignalingState {
    switch state {
    case .stable: return .stable
    case .haveLocalOffer: return .haveLocalOffer
    case .haveLocalPrAnswer: return .haveLocalPranswer
    case .haveRemoteOffer: return .haveRemoteOffer
    case .haveRemotePrAnswer: return .haveRemotePranswer
    case .closed: return .closed
    @unknown default: return .stable
    }
  }

  static func toDataChannelState(_ state: RTCDataChannelState) -> DataChannelState {
    switch state {
    case .connecting: return .connecting
    case .open: return .open
    case .closing: return .closing
    case .closed: return .closed
    @unknown default: return .closed
    }
  }

  static func toTransceiverDirection(_ direction: RTCRtpTransceiverDirection) -> TransceiverDirection {
    switch direction {
    case .sendRecv: return .sendrecv
    case .sendOnly: return .sendonly
    case .recvOnly: return .recvonly
    case .inactive: return .inactive
    case .stopped: return .stopped
    @unknown default: return .inactive
    }
  }

  static func toNativeTransceiverDirection(_ direction: TransceiverDirection) -> RTCRtpTransceiverDirection {
    switch direction {
    case .sendrecv: return .sendRecv
    case .sendonly: return .sendOnly
    case .recvonly: return .recvOnly
    case .inactive: return .inactive
    case .stopped: return .stopped
    }
  }

  static func toMediaKind(_ mediaType: RTCRtpMediaType) -> MediaKind {
    switch mediaType {
    case .video: return .video
    default: return .audio
    }
  }

  static func toNativeMediaType(_ kind: MediaKind) -> RTCRtpMediaType {
    switch kind {
    case .audio: return .audio
    case .video: return .video
    }
  }

  static func toTrackReadyState(_ state: RTCMediaStreamTrackState) -> TrackReadyState {
    switch state {
    case .live: return .live
    case .ended: return .ended
    @unknown default: return .ended
    }
  }

  static func toMediaConstraints(offerOptions: OfferOptions?) -> RTCMediaConstraints {
    var mandatory: [String: String] = [:]
    if let opts = offerOptions {
      if let iceRestart = opts.iceRestart {
        mandatory["IceRestart"] = iceRestart ? "true" : "false"
      }
      if let offerAudio = opts.offerToReceiveAudio {
        mandatory["OfferToReceiveAudio"] = offerAudio ? "true" : "false"
      }
      if let offerVideo = opts.offerToReceiveVideo {
        mandatory["OfferToReceiveVideo"] = offerVideo ? "true" : "false"
      }
      if let vad = opts.voiceActivityDetection {
        mandatory["VoiceActivityDetection"] = vad ? "true" : "false"
      }
    }
    return RTCMediaConstraints(mandatoryConstraints: mandatory, optionalConstraints: nil)
  }

  static func toMediaConstraints(answerOptions: AnswerOptions?) -> RTCMediaConstraints {
    var mandatory: [String: String] = [:]
    if let vad = answerOptions?.voiceActivityDetection {
      mandatory["VoiceActivityDetection"] = vad ? "true" : "false"
    }
    return RTCMediaConstraints(mandatoryConstraints: mandatory, optionalConstraints: nil)
  }

  static func toSendParameters(_ params: RTCRtpParameters) -> RtpSendParameters {
    let encodings = params.encodings.map { enc -> RtpEncodingParameters in
      RtpEncodingParameters(
        rid: enc.rid,
        active: enc.isActive,
        maxBitrateBps: enc.maxBitrateBps?.doubleValue,
        maxFramerate: enc.maxFramerate?.doubleValue,
        scaleResolutionDownBy: enc.scaleResolutionDownBy?.doubleValue,
        scalabilityMode: enc.scalabilityMode
      )
    }
    let degradation: DegradationPreference?
    if let raw = params.degradationPreference {
      switch raw.intValue {
      case RTCDegradationPreference.maintainFramerate.rawValue:
        degradation = .maintainFramerate
      case RTCDegradationPreference.maintainResolution.rawValue:
        degradation = .maintainResolution
      case RTCDegradationPreference.balanced.rawValue:
        degradation = .balanced
      default:
        degradation = nil
      }
    } else {
      degradation = nil
    }
    return RtpSendParameters(encodings: encodings, degradationPreference: degradation)
  }

  static func applySendParameters(_ input: RtpSendParameters, to native: RTCRtpParameters) {
    let existingByRid = Dictionary(
      native.encodings.compactMap { enc -> (String, RTCRtpEncodingParameters)? in
        guard let rid = enc.rid else { return nil }
        return (rid, enc)
      },
      uniquingKeysWith: { first, _ in first }
    )

    var updated: [RTCRtpEncodingParameters] = []
    for (index, item) in input.encodings.enumerated() {
      let target: RTCRtpEncodingParameters
      if let rid = item.rid, let found = existingByRid[rid] {
        target = found
      } else if index < native.encodings.count {
        target = native.encodings[index]
      } else {
        target = RTCRtpEncodingParameters()
      }
      target.rid = item.rid
      target.isActive = item.active
      target.maxBitrateBps = item.maxBitrateBps.map { NSNumber(value: Int($0)) }
      target.maxFramerate = item.maxFramerate.map { NSNumber(value: $0) }
      target.scaleResolutionDownBy = item.scaleResolutionDownBy.map { NSNumber(value: $0) }
      if let mode = item.scalabilityMode {
        target.scalabilityMode = mode
      }
      updated.append(target)
    }
    if !updated.isEmpty {
      native.encodings = updated
    }

    if let pref = input.degradationPreference {
      switch pref {
      case .maintainFramerate:
        native.degradationPreference = NSNumber(value: RTCDegradationPreference.maintainFramerate.rawValue)
      case .maintainResolution:
        native.degradationPreference = NSNumber(value: RTCDegradationPreference.maintainResolution.rawValue)
      case .balanced:
        native.degradationPreference = NSNumber(value: RTCDegradationPreference.balanced.rawValue)
      }
    }
  }

  static func toStatsReport(_ report: RTCStatisticsReport) -> RTCStatsReport {
    var entries: [RTCStatsEntry] = []
    entries.reserveCapacity(report.statistics.count)

    for (key, stat) in report.statistics {
      var values: [String: StatsValue] = [:]
      values.reserveCapacity(stat.values.count)
      for (fieldKey, rawVal) in stat.values {
        if let num = rawVal as? NSNumber {
          if CFGetTypeID(num) == CFBooleanGetTypeID() {
            values[fieldKey] = .first(num.boolValue)
          } else {
            values[fieldKey] = .third(num.doubleValue)
          }
        } else if let str = rawVal as? String {
          values[fieldKey] = .second(str)
        } else {
          values[fieldKey] = .second(String(describing: rawVal))
        }
      }
      entries.append(
        RTCStatsEntry(
          id: key,
          type: stat.type,
          timestampMs: stat.timestamp_us / 1000.0,
          values: values
        )
      )
    }

    return RTCStatsReport(
      timestampMs: report.timestamp_us / 1000.0,
      entries: entries
    )
  }

  static func wrapTrack(_ nativeTrack: RTCMediaStreamTrack) throws -> any HybridMediaStreamTrackSpec {
    if let videoTrack = nativeTrack as? RTCVideoTrack {
      return try HybridVideoTrack(nativeTrack: videoTrack)
    }
    if let audioTrack = nativeTrack as? RTCAudioTrack {
      return try HybridAudioTrack(nativeTrack: audioTrack)
    }
    throw RuntimeError("Unsupported RTCMediaStreamTrack subclass: \(nativeTrack.kind)")
  }
}
