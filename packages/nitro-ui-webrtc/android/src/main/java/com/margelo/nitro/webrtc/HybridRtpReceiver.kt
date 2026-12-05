package com.margelo.nitro.webrtc

import com.margelo.nitro.core.Promise
import org.webrtc.PeerConnection as NativePeerConnection
import org.webrtc.RtpReceiver as NativeRtpReceiver
import java.lang.ref.WeakReference
import java.lang.reflect.Method

class HybridRtpReceiver(
  nativeReceiver: NativeRtpReceiver,
  peerConnection: NativePeerConnection?,
) : HybridRtpReceiverSpec() {
  @Volatile
  internal var nativeReceiver: NativeRtpReceiver = nativeReceiver
    private set

  @Volatile
  private var peerConnectionRef: WeakReference<NativePeerConnection>? =
    peerConnection?.let { WeakReference(it) }

  private val cachedId: String = nativeReceiver.id()

  internal fun updateNativeReceiver(
    freshReceiver: NativeRtpReceiver,
    peerConnection: NativePeerConnection?,
  ) {
    nativeReceiver = freshReceiver
    if (peerConnection != null) {
      peerConnectionRef = WeakReference(peerConnection)
    }
  }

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
    WebRTCEngine.signalingExecutor.execute {
      try {
        val currentReceiver = nativeReceiver
        pc.getStats(currentReceiver) { report ->
          promise.resolve(WebRTCConverters.toStatsReport(report))
        }
      } catch (error: Throwable) {
        promise.reject(error)
      }
    }
    return promise
  }

  override fun setNativeFrameDecryptor(nativePointer: Long) {
    val method = bridgeMethod
    val currentReceiver = nativeReceiver
    if (nativePointer == 0L) {
      if (method != null) {
        method.invoke(currentReceiver, 0L)
      } else {
        currentReceiver.setFrameDecryptor(null)
      }
      return
    }
    if (method == null) {
      throw UnsupportedOperationException(
        "Native RTP frame encryption/decryption requires the nitro-ui-webrtc Chromium build with NitroFrameCryptorBridge hooks."
      )
    }
    val attached = WebRTCEngine.withRetainedCryptorBridge(nativePointer) { verifiedPtr ->
      method.invoke(currentReceiver, verifiedPtr)
      true
    }
    if (attached != true) {
      throw IllegalArgumentException(
        "Invalid or unregistered FrameCryptor handle. Obtain a handle from FrameCryptor or register your custom native bridge via nitro_webrtc_register_frame_cryptor_bridge()."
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
