package com.margelo.nitro.webrtc

import com.margelo.nitro.core.Promise
import org.webrtc.FrameDecryptor
import org.webrtc.PeerConnection as NativePeerConnection
import org.webrtc.RtpReceiver as NativeRtpReceiver

class HybridRtpReceiver(
  internal val nativeReceiver: NativeRtpReceiver,
  private val peerConnection: NativePeerConnection?,
) : HybridRtpReceiverSpec() {
  override val id: String
    get() = nativeReceiver.id()

  override val track: HybridMediaStreamTrackSpec?
    get() = nativeReceiver.track()?.let { WebRTCConverters.wrapTrack(it) }

  override val supportsNativeFrameDecryption: Boolean
    get() = findBridgeMethod() != null

  private fun findBridgeMethod(): java.lang.reflect.Method? {
    return try {
      nativeReceiver.javaClass.getMethod("setNitroFrameDecryptorBridge", Long::class.javaPrimitiveType)
    } catch (_: NoSuchMethodException) {
      null
    }
  }

  override fun getStats(): Promise<RTCStatsReport> {
    val pc = peerConnection
      ?: return Promise.rejected(IllegalStateException("PeerConnection is no longer active."))
    val promise = Promise<RTCStatsReport>()
    pc.getStats { report ->
      promise.resolve(WebRTCConverters.toStatsReport(report))
    }
    return promise
  }

  override fun setNativeFrameDecryptor(nativePointer: Long) {
    val bridgeMethod = findBridgeMethod()
    if (bridgeMethod != null) {
      bridgeMethod.invoke(nativeReceiver, nativePointer)
      return
    }
    if (nativePointer == 0L) {
      nativeReceiver.setFrameDecryptor(null)
    } else {
      nativeReceiver.setFrameDecryptor(FrameDecryptor { nativePointer })
    }
  }

  companion object : HybridRtpReceiverSpec.Companion
}
