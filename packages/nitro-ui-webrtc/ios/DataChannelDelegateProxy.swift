internal import Foundation
internal import WebRTC

final class DataChannelDelegateProxy: NSObject, RTCDataChannelDelegate {
  weak var owner: HybridDataChannel?

  init(owner: HybridDataChannel) {
    self.owner = owner
    super.init()
  }

  func dataChannelDidChangeState(_ dataChannel: RTCDataChannel) {
    owner?.handleStateChange(dataChannel.readyState)
  }

  func dataChannel(_ dataChannel: RTCDataChannel, didReceiveMessageWith buffer: RTCDataBuffer) {
    owner?.handleMessage(buffer)
  }

  func dataChannel(_ dataChannel: RTCDataChannel, didChangeBufferedAmount amount: UInt64) {
    owner?.handleBufferedAmountChange(amount)
  }
}
