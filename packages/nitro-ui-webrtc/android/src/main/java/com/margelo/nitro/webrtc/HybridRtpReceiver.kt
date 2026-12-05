package com.margelo.nitro.webrtc

import com.margelo.nitro.core.Promise
import org.webrtc.RtpReceiver as NativeRtpReceiver
import java.lang.ref.WeakReference
import java.lang.reflect.Method

class HybridRtpReceiver(
  nativeReceiver: NativeRtpReceiver,
  ownerPc: HybridPeerConnection?,
) : HybridRtpReceiverSpec() {
  internal val ownerPcId: Long = ownerPc?.instanceId ?: 0L

  @Volatile
  internal var nativeReceiver: NativeRtpReceiver = nativeReceiver
    private set

  @Volatile
  private var ownerPcRef: WeakReference<HybridPeerConnection>? =
    ownerPc?.let { WeakReference(it) }

  private val pcNativeLock: Any = ownerPc?.pcNativeLock ?: Any()
  @Volatile
  private var cachedRequiresFrameEncryption: Boolean = ownerPc?.requiresFrameEncryption ?: false

  private val cachedId: String = nativeReceiver.id()

  internal fun updateNativeReceiver(
    freshReceiver: NativeRtpReceiver,
    ownerPc: HybridPeerConnection?,
  ) {
    nativeReceiver = freshReceiver
    if (ownerPc != null) {
      ownerPcRef = WeakReference(ownerPc)
      cachedRequiresFrameEncryption = ownerPc.requiresFrameEncryption
    }
  }

  private inline fun <T> withLiveReceiver(block: (NativeRtpReceiver, HybridPeerConnection?) -> T): T {
    return synchronized(pcNativeLock) {
      val owner = ownerPcRef?.get()
      if (owner != null && owner.isDisposed()) {
        throw IllegalStateException("PeerConnection is closed.")
      }
      val current = nativeReceiver
      if (!WebRTCConverters.isReceiverAlive(current)) {
        throw IllegalStateException("RtpReceiver has been disposed.")
      }
      block(current, owner)
    }
  }

  override val id: String
    get() = cachedId

  override val track: HybridMediaStreamTrackSpec?
    get() = synchronized(pcNativeLock) {
      val owner = ownerPcRef?.get()
      if (owner != null && owner.isDisposed()) return@synchronized null
      val current = nativeReceiver
      if (!WebRTCConverters.isReceiverAlive(current)) return@synchronized null
      val nativeTrack = try { current.track() } catch (_: Throwable) { null } ?: return@synchronized null
      if (!WebRTCConverters.isTrackAlive(nativeTrack)) return@synchronized null
      WebRTCConverters.wrapTrack(nativeTrack, ownerPcId = owner?.instanceId)
    }

  override val supportsNativeFrameDecryption: Boolean
    get() = bridgeMethod != null

  override val supportsNativeFrameTransform: Boolean
    get() = transformerBridgeMethod != null

  override val requiresFrameEncryption: Boolean
    get() = ownerPcRef?.get()?.requiresFrameEncryption ?: cachedRequiresFrameEncryption

  override fun getStats(): Promise<RTCStatsReport> {
    val owner = ownerPcRef?.get()
    if (owner == null || owner.isDisposed()) {
      return Promise.rejected(IllegalStateException("PeerConnection is no longer active."))
    }
    val promise = Promise<RTCStatsReport>()
    WebRTCEngine.signalingExecutor.execute {
      try {
        withLiveReceiver { currentReceiver, pc ->
          val nativePc = pc?.nativePeerConnection
            ?: throw IllegalStateException("PeerConnection is no longer active.")
          nativePc.getStats(currentReceiver) { report ->
            promise.resolve(WebRTCConverters.toStatsReport(report))
          }
        }
      } catch (error: Throwable) {
        promise.reject(error)
      }
    }
    return promise
  }

  override fun setNativeFrameDecryptor(nativePointer: Long) {
    val method = bridgeMethod
    if (nativePointer == 0L) {
      withLiveReceiver { currentReceiver, _ ->
        if (method != null) {
          method.invoke(currentReceiver, 0L)
        } else {
          currentReceiver.setFrameDecryptor(null)
        }
      }
      return
    }
    if (method == null) {
      throw UnsupportedOperationException(
        "Native RTP frame encryption/decryption requires the nitro-ui-webrtc Chromium build with NitroFrameCryptorBridge hooks."
      )
    }
    val attached = WebRTCEngine.withRetainedCryptorBridge(nativePointer) { verifiedPtr ->
      withLiveReceiver { currentReceiver, _ ->
        method.invoke(currentReceiver, verifiedPtr)
      }
      true
    }
    if (attached != true) {
      throw IllegalArgumentException(
        "Invalid or unregistered FrameCryptor handle. Obtain a handle from FrameCryptor or register your custom native bridge via nitro_webrtc_register_frame_cryptor_bridge()."
      )
    }
  }

  override fun setNativeFrameTransformer(handle: Long) {
    val method = transformerBridgeMethod
    if (handle == 0L) {
      withLiveReceiver { currentReceiver, _ ->
        method?.invoke(currentReceiver, 0L)
      }
      return
    }
    if (method == null) {
      throw UnsupportedOperationException(
        "Native FrameTransformer attachment requires a Chromium M159+ build with NitroEncodedFrameTransformerBridge hooks."
      )
    }
    val attached = WebRTCEngine.withRetainedTransformerBridge(handle) { verifiedPtr ->
      withLiveReceiver { currentReceiver, _ ->
        method.invoke(currentReceiver, verifiedPtr)
      }
      true
    }
    if (attached != true) {
      throw IllegalArgumentException(
        "Invalid or unregistered FrameTransformer handle. Obtain a handle from FrameCryptor or register your custom native bridge via nitro_webrtc_register_frame_transformer_bridge()."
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

    private val transformerBridgeMethod: Method? by lazy {
      try {
        NativeRtpReceiver::class.java.getMethod(
          "setNativeFrameTransformerPointer",
          Long::class.javaPrimitiveType
        )
      } catch (_: NoSuchMethodException) {
        null
      }
    }
  }
}
