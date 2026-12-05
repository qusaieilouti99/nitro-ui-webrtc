package com.margelo.nitro.webrtc

import com.margelo.nitro.core.Promise
import org.webrtc.PeerConnection as NativePeerConnection
import org.webrtc.RtpReceiver as NativeRtpReceiver
import java.lang.ref.WeakReference
import java.lang.reflect.Method

class HybridRtpReceiver(
  internal val nativeReceiver: NativeRtpReceiver,
  peerConnection: NativePeerConnection?,
) : HybridRtpReceiverSpec() {
  private val peerConnectionRef: WeakReference<NativePeerConnection>? =
    peerConnection?.let { WeakReference(it) }
  private val cachedId: String = nativeReceiver.id()

  override val id: String
    get() = cachedId

  override val track: HybridMediaStreamTrackSpec?
    get() = nativeReceiver.track()?.let { WebRTCConverters.wrapTrack(it) }

  override val supportsNativeFrameDecryption: Boolean
    get() = bridgeMethod != null

  override fun getStats(): Promise<RTCStatsReport> {
    val pc = peerConnectionRef?.get()
      ?: return Promise.rejected(IllegalStateException("PeerConnection is no longer active."))
    val promise = Promise<RTCStatsReport>()
    pc.getStats { report ->
      promise.resolve(WebRTCConverters.toStatsReport(report))
    }
    return promise
  }

  override fun setNativeFrameDecryptor(nativePointer: Long) {
    val method = bridgeMethod
    if (method != null) {
      method.invoke(nativeReceiver, nativePointer)
      return
    }
    if (nativePointer == 0L) {
      nativeReceiver.setFrameDecryptor(null)
    } else {
      throw UnsupportedOperationException(
        "Native RTP frame encryption/decryption requires the nitro-ui-webrtc Chromium build with NitroFrameCryptorBridge hooks."
      )
    }
  }

  companion object : HybridRtpReceiverSpec.Companion {
    private val bridgeMethod: Method? by lazy {
      try {
        NativeRtpReceiver::class.java.getMethod(
          "setNitroFrameDecryptorBridge",
          Long::class.javaPrimitiveType
        )
      } catch (_: NoSuchMethodException) {
        null
      }
    }
  }
}
