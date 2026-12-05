package com.margelo.nitro.webrtc

import org.webrtc.MediaStreamTrack as NativeMediaStreamTrack
import org.webrtc.PeerConnection as NativePeerConnection
import org.webrtc.RtpCapabilities
import org.webrtc.RtpTransceiver as NativeRtpTransceiver
import java.lang.ref.WeakReference

class HybridRtpTransceiver(
  internal val nativeTransceiver: NativeRtpTransceiver,
  peerConnection: NativePeerConnection?,
) : HybridRtpTransceiverSpec() {
  private val peerConnectionRef: WeakReference<NativePeerConnection>? =
    peerConnection?.let { WeakReference(it) }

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
    get() = HybridRtpSender(nativeTransceiver.sender, peerConnectionRef?.get())

  override val receiver: HybridRtpReceiverSpec
    get() = HybridRtpReceiver(nativeTransceiver.receiver, peerConnectionRef?.get())

  override fun setCodecPreferences(codecs: Array<RtpCodecCapability>) {
    val available = WebRTCEngine.factory.getRtpSenderCapabilities(nativeTransceiver.mediaType).codecs
    val matched = ArrayList<RtpCapabilities.CodecCapability>()
    for (requested in codecs) {
      val targetMime = requested.mimeType.lowercase()
      val found = available.firstOrNull { cap ->
        val capMime = cap.mimeType?.lowercase() ?: ""
        if (capMime != targetMime) return@firstOrNull false
        val cr = cap.clockRate
        if (cr != null && cr != requested.clockRate.toInt()) return@firstOrNull false
        val wantedFmtp = requested.sdpFmtpLine
        if (!wantedFmtp.isNullOrEmpty() && formatFmtp(cap.parameters) != wantedFmtp) {
          return@firstOrNull false
        }
        true
      }
      if (found != null) {
        matched.add(found)
      }
    }
    val err = nativeTransceiver.setCodecPreferences(matched)
    if (err != null && !err.isSuccess) {
      throw IllegalStateException("setCodecPreferences failed: ${err.error()}")
    }
  }

  override fun stop() {
    nativeTransceiver.stopInternal()
  }

  companion object : HybridRtpTransceiverSpec.Companion {
    override fun getCapabilities(kind: MediaKind): Array<RtpCodecCapability> {
      val mediaType = if (kind == MediaKind.AUDIO) {
        NativeMediaStreamTrack.MediaType.MEDIA_TYPE_AUDIO
      } else {
        NativeMediaStreamTrack.MediaType.MEDIA_TYPE_VIDEO
      }
      val caps = WebRTCEngine.factory.getRtpSenderCapabilities(mediaType).codecs
      return caps.map { cap ->
        val fmtp = formatFmtp(cap.parameters)
        RtpCodecCapability(
          mimeType = cap.mimeType ?: "${if (kind == MediaKind.AUDIO) "audio" else "video"}/${cap.name}",
          clockRate = (cap.clockRate ?: 0).toDouble(),
          channels = cap.numChannels?.toDouble(),
          sdpFmtpLine = fmtp.ifEmpty { null }
        )
      }.toTypedArray()
    }

    private fun formatFmtp(parameters: Map<String, String>?): String {
      if (parameters.isNullOrEmpty()) return ""
      return parameters.entries
        .sortedBy { it.key }
        .joinToString(";") { "${it.key}=${it.value}" }
    }
  }
}
