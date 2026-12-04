internal import Foundation
internal import WebRTC

final class PeerConnectionDelegateProxy: NSObject, RTCPeerConnectionDelegate {
  weak var owner: HybridPeerConnection?

  init(owner: HybridPeerConnection) {
    self.owner = owner
    super.init()
  }

  func peerConnection(_ peerConnection: RTCPeerConnection, didChange stateChanged: RTCSignalingState) {
    owner?.handleSignalingStateChange(stateChanged)
  }

  func peerConnection(_ peerConnection: RTCPeerConnection, didAdd stream: RTCMediaStream) {
    // Unified Plan uses `didStartReceivingOn transceiver:` instead of legacy Plan B stream callbacks.
  }

  func peerConnection(_ peerConnection: RTCPeerConnection, didRemove stream: RTCMediaStream) {}

  func peerConnectionShouldNegotiate(_ peerConnection: RTCPeerConnection) {
    owner?.handleNegotiationNeeded()
  }

  func peerConnection(_ peerConnection: RTCPeerConnection, didChange newState: RTCIceConnectionState) {
    owner?.handleIceConnectionStateChange(newState)
  }

  func peerConnection(_ peerConnection: RTCPeerConnection, didChange newState: RTCIceGatheringState) {
    owner?.handleIceGatheringStateChange(newState)
  }

  func peerConnection(_ peerConnection: RTCPeerConnection, didGenerate candidate: RTCIceCandidate) {
    owner?.handleIceCandidate(candidate)
  }

  func peerConnection(_ peerConnection: RTCPeerConnection, didRemove candidates: [RTCIceCandidate]) {}

  func peerConnection(_ peerConnection: RTCPeerConnection, didOpen dataChannel: RTCDataChannel) {
    owner?.handleDataChannel(dataChannel)
  }

  func peerConnection(_ peerConnection: RTCPeerConnection, didChange newState: RTCPeerConnectionState) {
    owner?.handleConnectionStateChange(newState)
  }

  func peerConnection(
    _ peerConnection: RTCPeerConnection,
    didStartReceivingOn transceiver: RTCRtpTransceiver
  ) {
    owner?.handleTrack(transceiver: transceiver)
  }
}
