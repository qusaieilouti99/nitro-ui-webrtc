package com.margelo.nitro.webrtc

import org.webrtc.MediaStreamTrack as NativeMediaStreamTrack
import org.webrtc.RtpCapabilities
import org.webrtc.RtpTransceiver as NativeRtpTransceiver
import java.lang.ref.WeakReference

class HybridRtpTransceiver(
  nativeTransceiver: NativeRtpTransceiver,
  ownerPc: HybridPeerConnection?,
) : HybridRtpTransceiverSpec() {
  internal val ownerPcId: Long = ownerPc?.instanceId ?: 0L

  @Volatile
  internal var nativeTransceiver: NativeRtpTransceiver = nativeTransceiver
    private set

  @Volatile
  private var ownerPcRef: WeakReference<HybridPeerConnection>? =
    ownerPc?.let { WeakReference(it) }

  private val pcNativeLock: Any = ownerPc?.pcNativeLock ?: Any()
  private val cachedMediaType: MediaKind = WebRTCConverters.toMediaKind(nativeTransceiver.mediaType)

  internal fun updateNativeTransceiver(
    freshTransceiver: NativeRtpTransceiver,
    ownerPc: HybridPeerConnection?,
  ) {
    nativeTransceiver = freshTransceiver
    if (ownerPc != null) {
      ownerPcRef = WeakReference(ownerPc)
    }
  }

  private inline fun <T> withLiveTransceiver(block: (NativeRtpTransceiver, HybridPeerConnection?) -> T): T {
    return synchronized(pcNativeLock) {
      val owner = ownerPcRef?.get()
      if (owner != null && owner.isDisposed()) {
        throw IllegalStateException("PeerConnection is closed.")
      }
      val current = nativeTransceiver
      if (!WebRTCConverters.isTransceiverAlive(current)) {
        throw IllegalStateException("RtpTransceiver has been disposed.")
      }
      block(current, owner)
    }
  }

  override val mid: String?
    get() = synchronized(pcNativeLock) {
      val owner = ownerPcRef?.get()
      if (owner != null && owner.isDisposed()) return@synchronized null
      val current = nativeTransceiver
      if (!WebRTCConverters.isTransceiverAlive(current)) return@synchronized null
      current.mid?.takeIf { it.isNotEmpty() }
    }

  override val mediaType: MediaKind
    get() = cachedMediaType

  override var direction: TransceiverDirection
    get() = synchronized(pcNativeLock) {
      val owner = ownerPcRef?.get()
      if (owner != null && owner.isDisposed()) return@synchronized TransceiverDirection.STOPPED
      val current = nativeTransceiver
      if (!WebRTCConverters.isTransceiverAlive(current)) return@synchronized TransceiverDirection.STOPPED
      WebRTCConverters.toTransceiverDirection(current.direction)
    }
    set(value) {
      withLiveTransceiver { current, _ ->
        current.setDirection(WebRTCConverters.toNativeTransceiverDirection(value))
      }
    }

  override val currentDirection: TransceiverDirection?
    get() = synchronized(pcNativeLock) {
      val owner = ownerPcRef?.get()
      if (owner != null && owner.isDisposed()) return@synchronized null
      val current = nativeTransceiver
      if (!WebRTCConverters.isTransceiverAlive(current)) return@synchronized null
      current.currentDirection?.let { WebRTCConverters.toTransceiverDirection(it) }
    }

  override val sender: HybridRtpSenderSpec
    get() = withLiveTransceiver { current, owner ->
      WebRTCConverters.wrapSender(current.sender, owner)
    }

  override val receiver: HybridRtpReceiverSpec
    get() = withLiveTransceiver { current, owner ->
      WebRTCConverters.wrapReceiver(current.receiver, owner)
    }

  override fun setCodecPreferences(codecs: Array<RtpCodecCapability>) {
    val mediaType = withLiveTransceiver { current, _ -> current.mediaType }
    val senderCaps = WebRTCEngine.factory.getRtpSenderCapabilities(mediaType).codecs
    val receiverCaps = WebRTCEngine.factory.getRtpReceiverCapabilities(mediaType).codecs
    val available = ArrayList<RtpCapabilities.CodecCapability>(senderCaps.size + receiverCaps.size).apply {
      addAll(senderCaps)
      addAll(receiverCaps)
    }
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
    val err = withLiveTransceiver { current, _ ->
      current.setCodecPreferences(matched)
    }
    if (err != null && !err.isSuccess) {
      throw IllegalStateException("setCodecPreferences failed: ${err.error()}")
    }
  }

  override fun stop() {
    synchronized(pcNativeLock) {
      val owner = ownerPcRef?.get()
      if (owner != null && owner.isDisposed()) return
      val current = nativeTransceiver
      if (!WebRTCConverters.isTransceiverAlive(current)) return
      current.stopInternal()
    }
  }

  companion object : HybridRtpTransceiverSpec.Companion {
    override fun getSenderCapabilities(kind: MediaKind): Array<RtpCodecCapability> {
      val mediaType = toNativeMediaType(kind)
      val caps = WebRTCEngine.factory.getRtpSenderCapabilities(mediaType).codecs
      return mapCapabilities(kind, caps)
    }

    override fun getReceiverCapabilities(kind: MediaKind): Array<RtpCodecCapability> {
      val mediaType = toNativeMediaType(kind)
      val caps = WebRTCEngine.factory.getRtpReceiverCapabilities(mediaType).codecs
      return mapCapabilities(kind, caps)
    }

    override fun getCapabilities(kind: MediaKind): Array<RtpCodecCapability> {
      return getSenderCapabilities(kind)
    }

    private fun toNativeMediaType(kind: MediaKind): NativeMediaStreamTrack.MediaType {
      return if (kind == MediaKind.AUDIO) {
        NativeMediaStreamTrack.MediaType.MEDIA_TYPE_AUDIO
      } else {
        NativeMediaStreamTrack.MediaType.MEDIA_TYPE_VIDEO
      }
    }

    private fun mapCapabilities(
      kind: MediaKind,
      caps: List<RtpCapabilities.CodecCapability>,
    ): Array<RtpCodecCapability> {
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
