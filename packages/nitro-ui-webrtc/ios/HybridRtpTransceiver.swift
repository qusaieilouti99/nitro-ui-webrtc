internal import Foundation
internal import NitroModules
internal import WebRTC

final class HybridRtpTransceiver: HybridRtpTransceiverSpec {
  let nativeTransceiver: RTCRtpTransceiver
  private weak var peerConnection: RTCPeerConnection?

  init(nativeTransceiver: RTCRtpTransceiver, peerConnection: RTCPeerConnection?) throws {
    self.nativeTransceiver = nativeTransceiver
    self.peerConnection = peerConnection
    try super.init()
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
    return try! HybridRtpSender(nativeSender: nativeTransceiver.sender, peerConnection: peerConnection)
  }

  var receiver: any HybridRtpReceiverSpec {
    return try! HybridRtpReceiver(nativeReceiver: nativeTransceiver.receiver, peerConnection: peerConnection)
  }

  func stop() throws {
    nativeTransceiver.stopInternal()
  }
}
