package com.margelo.nitro.webrtc

import com.margelo.nitro.core.Promise
import org.webrtc.RtpSender as NativeRtpSender
import java.lang.ref.WeakReference
import java.lang.reflect.Method

class HybridRtpSender(
  nativeSender: NativeRtpSender,
  ownerPc: HybridPeerConnection?,
  initialTrack: HybridMediaStreamTrackSpec? = null,
) : HybridRtpSenderSpec() {
  internal val ownerPcId: Long = ownerPc?.instanceId ?: 0L

  @Volatile
  internal var nativeSender: NativeRtpSender = nativeSender
    private set

  @Volatile
  private var ownerPcRef: WeakReference<HybridPeerConnection>? =
    ownerPc?.let { WeakReference(it) }

  private val pcNativeLock: Any = ownerPc?.pcNativeLock ?: Any()
  @Volatile
  private var cachedRequiresFrameEncryption: Boolean = ownerPc?.requiresFrameEncryption ?: false

  /// Strongly retains the canonical `HybridMediaStreamTrackSpec` wrapper while attached
  /// so a local camera capturer stays alive even if JS drops its own track reference.
  @Volatile
  private var retainedTrack: HybridMediaStreamTrackSpec? = initialTrack

  private val cachedId: String = nativeSender.id()

  internal fun updateNativeSender(
    freshSender: NativeRtpSender,
    ownerPc: HybridPeerConnection?,
  ) {
    nativeSender = freshSender
    if (ownerPc != null) {
      ownerPcRef = WeakReference(ownerPc)
      cachedRequiresFrameEncryption = ownerPc.requiresFrameEncryption
    }
  }

  internal fun setRetainedTrack(track: HybridMediaStreamTrackSpec?) {
    retainedTrack = track
  }

  private inline fun <T> withLiveSender(block: (NativeRtpSender, HybridPeerConnection?) -> T): T {
    return synchronized(pcNativeLock) {
      val owner = ownerPcRef?.get()
      if (owner != null && owner.isDisposed()) {
        throw IllegalStateException("PeerConnection is closed.")
      }
      val current = nativeSender
      if (!WebRTCConverters.isSenderAlive(current)) {
        throw IllegalStateException("RtpSender has been disposed.")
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
      val current = nativeSender
      if (!WebRTCConverters.isSenderAlive(current)) return@synchronized null
      val nativeTrack = try { current.track() } catch (_: Throwable) { null } ?: return@synchronized null
      if (!WebRTCConverters.isTrackAlive(nativeTrack)) return@synchronized null
      WebRTCConverters.wrapTrack(nativeTrack)
    }

  override val supportsNativeFrameEncryption: Boolean
    get() = bridgeMethod != null

  override val supportsNativeFrameTransform: Boolean
    get() = transformerBridgeMethod != null

  override val requiresFrameEncryption: Boolean
    get() = ownerPcRef?.get()?.requiresFrameEncryption ?: cachedRequiresFrameEncryption

  override fun replaceTrack(track: HybridMediaStreamTrackSpec?): Promise<Unit> {
    return Promise.parallel(WebRTCEngine.signalingExecutor) {
      val nativeTrack = when (track) {
        null -> null
        is HybridVideoTrack -> track.nativeVideoTrack
        is HybridAudioTrack -> track.nativeAudioTrack
        else -> throw IllegalArgumentException("Unsupported track passed to replaceTrack().")
      }
      val owner = withLiveSender { currentSender, pc ->
        if (!currentSender.setTrack(nativeTrack, false)) {
          throw RuntimeException("replaceTrack() failed on native RtpSender.")
        }
        pc
      }
      retainedTrack = track
      if (track != null) {
        owner?.retainSender(this)
      } else {
        owner?.releaseRetainedSender(cachedId)
      }
    }
  }

  override fun getParameters(): RtpSendParameters {
    return withLiveSender { currentSender, _ ->
      WebRTCConverters.toSendParameters(currentSender.parameters)
    }
  }

  override fun setParameters(parameters: RtpSendParameters): Promise<Unit> {
    return Promise.parallel(WebRTCEngine.signalingExecutor) {
      withLiveSender { currentSender, _ ->
        val native = currentSender.parameters
        WebRTCConverters.applySendParameters(parameters, native)
        if (!currentSender.setParameters(native)) {
          throw RuntimeException("setParameters() rejected by Chromium RtpSender.")
        }
      }
    }
  }

  override fun getStats(): Promise<RTCStatsReport> {
    val owner = ownerPcRef?.get()
    if (owner == null || owner.isDisposed()) {
      return Promise.rejected(IllegalStateException("PeerConnection is no longer active."))
    }
    val promise = Promise<RTCStatsReport>()
    WebRTCEngine.signalingExecutor.execute {
      try {
        withLiveSender { currentSender, pc ->
          val nativePc = pc?.nativePeerConnection
            ?: throw IllegalStateException("PeerConnection is no longer active.")
          nativePc.getStats(currentSender) { report ->
            promise.resolve(WebRTCConverters.toStatsReport(report))
          }
        }
      } catch (error: Throwable) {
        promise.reject(error)
      }
    }
    return promise
  }

  override fun setNativeFrameEncryptor(nativePointer: Long) {
    val method = bridgeMethod
    if (nativePointer == 0L) {
      withLiveSender { currentSender, _ ->
        if (method != null) {
          method.invoke(currentSender, 0L)
        } else {
          currentSender.setFrameEncryptor(null)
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
      withLiveSender { currentSender, _ ->
        method.invoke(currentSender, verifiedPtr)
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
      withLiveSender { currentSender, _ ->
        method?.invoke(currentSender, 0L)
      }
      return
    }
    if (method == null) {
      throw UnsupportedOperationException(
        "Native FrameTransformer attachment requires a Chromium M159+ build with NitroEncodedFrameTransformerBridge hooks."
      )
    }
    val attached = WebRTCEngine.withRetainedTransformerBridge(handle) { verifiedPtr ->
      withLiveSender { currentSender, _ ->
        method.invoke(currentSender, verifiedPtr)
      }
      true
    }
    if (attached != true) {
      throw IllegalArgumentException(
        "Invalid or unregistered FrameTransformer handle. Obtain a handle from FrameCryptor or register your custom native bridge via nitro_webrtc_register_frame_transformer_bridge()."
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

    private val transformerBridgeMethod: Method? by lazy {
      try {
        NativeRtpSender::class.java.getMethod(
          "setNativeFrameTransformerPointer",
          Long::class.javaPrimitiveType
        )
      } catch (_: NoSuchMethodException) {
        null
      }
    }
  }
}
