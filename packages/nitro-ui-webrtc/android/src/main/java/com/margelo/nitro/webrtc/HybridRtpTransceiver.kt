package com.margelo.nitro.webrtc

import org.webrtc.PeerConnection as NativePeerConnection
import org.webrtc.RtpTransceiver as NativeRtpTransceiver

class HybridRtpTransceiver(
  internal val nativeTransceiver: NativeRtpTransceiver,
  private val peerConnection: NativePeerConnection?,
) : HybridRtpTransceiverSpec() {
  override val mid: String?
    get() = nativeTransceiver.mid?.takeIf { it.isNotEmpty() }

  override val mediaType: MediaKind
    get() = WebRTCConverters.toMediaKind(nativeTransceiver.mediaType)

  override var direction: TransceiverDirection
    get() = WebRTCConverters.toTransceiverDirection(nativeTransceiver.direction)
    set(value) {
      nativeTransceiver.setDirection(WebRTCConverters.toNativeTransceiverDirection(value))
    }

  override val currentDirection: TransceiverDirection?
    get() = nativeTransceiver.currentDirection?.let { WebRTCConverters.toTransceiverDirection(it) }

  override val sender: HybridRtpSenderSpec
    get() = HybridRtpSender(nativeTransceiver.sender, peerConnection)

  override val receiver: HybridRtpReceiverSpec
    get() = HybridRtpReceiver(nativeTransceiver.receiver, peerConnection)

  override fun stop() {
    nativeTransceiver.stopInternal()
  }

  companion object : HybridRtpTransceiverSpec.Companion
}
