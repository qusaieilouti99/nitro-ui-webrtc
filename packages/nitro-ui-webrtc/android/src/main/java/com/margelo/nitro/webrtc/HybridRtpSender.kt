package com.margelo.nitro.webrtc

import com.margelo.nitro.core.Promise
import org.webrtc.PeerConnection as NativePeerConnection
import org.webrtc.RtpSender as NativeRtpSender
import java.lang.ref.WeakReference
import java.lang.reflect.Method

class HybridRtpSender(
  nativeSender: NativeRtpSender,
  peerConnection: NativePeerConnection?,
) : HybridRtpSenderSpec() {
  @Volatile
  internal var nativeSender: NativeRtpSender = nativeSender
    private set

  @Volatile
  private var peerConnectionRef: WeakReference<NativePeerConnection>? =
    peerConnection?.let { WeakReference(it) }

  private val cachedId: String = nativeSender.id()

  internal fun updateNativeSender(
    freshSender: NativeRtpSender,
    peerConnection: NativePeerConnection?,
  ) {
    nativeSender = freshSender
    if (peerConnection != null) {
      peerConnectionRef = WeakReference(peerConnection)
    }
  }

  override val id: String
    get() = cachedId

  override val track: HybridMediaStreamTrackSpec?
    get() = nativeSender.track()?.let { WebRTCConverters.wrapTrack(it) }

  override val supportsNativeFrameEncryption: Boolean
    get() = bridgeMethod != null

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
    val pc = peerConnectionRef?.get()
      ?: return Promise.rejected(IllegalStateException("PeerConnection is no longer active."))
    val promise = Promise<RTCStatsReport>()
    WebRTCEngine.signalingExecutor.execute {
      try {
        val currentSender = nativeSender
        pc.getStats(currentSender) { report ->
          promise.resolve(WebRTCConverters.toStatsReport(report))
        }
      } catch (error: Throwable) {
        promise.reject(error)
      }
    }
    return promise
  }

  override fun setNativeFrameEncryptor(nativePointer: Long) {
    val method = bridgeMethod
    val currentSender = nativeSender
    if (nativePointer == 0L) {
      if (method != null) {
        method.invoke(currentSender, 0L)
      } else {
        currentSender.setFrameEncryptor(null)
      }
      return
    }
    if (method == null) {
      throw UnsupportedOperationException(
        "Native RTP frame encryption/decryption requires the nitro-ui-webrtc Chromium build with NitroFrameCryptorBridge hooks."
      )
    }
    val attached = WebRTCEngine.withRetainedCryptorBridge(nativePointer) { verifiedPtr ->
      method.invoke(currentSender, verifiedPtr)
      true
    }
    if (attached != true) {
      throw IllegalArgumentException(
        "Invalid or unregistered FrameCryptor handle. Obtain a handle from FrameCryptor or register your custom native bridge via nitro_webrtc_register_frame_cryptor_bridge()."
      )
    }
  }

  companion object : HybridRtpSenderSpec.Companion {
    private val bridgeMethod: Method? by lazy {
      try {
        NativeRtpSender::class.java.getMethod(
          "setNitroFrameEncryptorBridge",
          Long::class.javaPrimitiveType
        )
      } catch (_: NoSuchMethodException) {
        null
      }
    }
  }
}
