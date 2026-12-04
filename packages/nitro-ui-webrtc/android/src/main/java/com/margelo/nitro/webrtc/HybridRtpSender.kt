package com.margelo.nitro.webrtc

import com.margelo.nitro.core.Promise
import org.webrtc.FrameEncryptor
import org.webrtc.PeerConnection as NativePeerConnection
import org.webrtc.RtpSender as NativeRtpSender

class HybridRtpSender(
  internal val nativeSender: NativeRtpSender,
  private val peerConnection: NativePeerConnection?,
) : HybridRtpSenderSpec() {
  override val id: String
    get() = nativeSender.id()

  override val track: HybridMediaStreamTrackSpec?
    get() = nativeSender.track()?.let { WebRTCConverters.wrapTrack(it) }

  override val supportsNativeFrameEncryption: Boolean
    get() = findBridgeMethod() != null

  private fun findBridgeMethod(): java.lang.reflect.Method? {
    return try {
      nativeSender.javaClass.getMethod("setNitroFrameEncryptorBridge", Long::class.javaPrimitiveType)
    } catch (_: NoSuchMethodException) {
      null
    }
  }

  override fun replaceTrack(track: HybridMediaStreamTrackSpec?): Promise<Unit> {
    return Promise.parallel(WebRTCEngine.signalingExecutor) {
      val nativeTrack = when (track) {
        null -> null
        is HybridVideoTrack -> track.nativeVideoTrack
        is HybridAudioTrack -> track.nativeAudioTrack
        else -> throw IllegalArgumentException("Unsupported track passed to replaceTrack().")
      }
      if (!nativeSender.setTrack(nativeTrack, false)) {
        throw RuntimeException("replaceTrack() failed on native RtpSender.")
      }
    }
  }

  override fun getParameters(): RtpSendParameters {
    return WebRTCConverters.toSendParameters(nativeSender.parameters)
  }

  override fun setParameters(parameters: RtpSendParameters): Promise<Unit> {
    return Promise.parallel(WebRTCEngine.signalingExecutor) {
      val native = nativeSender.parameters
      WebRTCConverters.applySendParameters(parameters, native)
      if (!nativeSender.setParameters(native)) {
        throw RuntimeException("setParameters() rejected by Chromium RtpSender.")
      }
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

  override fun setNativeFrameEncryptor(nativePointer: Long) {
    val bridgeMethod = findBridgeMethod()
    if (bridgeMethod != null) {
      bridgeMethod.invoke(nativeSender, nativePointer)
      return
    }
    if (nativePointer == 0L) {
      nativeSender.setFrameEncryptor(null)
    } else {
      nativeSender.setFrameEncryptor(FrameEncryptor { nativePointer })
    }
  }

  companion object : HybridRtpSenderSpec.Companion
}
