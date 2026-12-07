package com.margelo.nitro.webrtc

import com.margelo.nitro.core.Callback
import com.margelo.nitro.core.Promise
import com.margelo.nitro.core.callAndForget
import org.webrtc.AddIceObserver
import org.webrtc.DataChannel as NativeDataChannel
import org.webrtc.IceCandidate as NativeIceCandidate
import org.webrtc.MediaStream as NativeMediaStream
import org.webrtc.PeerConnection as NativePeerConnection
import org.webrtc.RtpParameters
import org.webrtc.RtpReceiver as NativeRtpReceiver
import org.webrtc.RtpTransceiver as NativeRtpTransceiver
import org.webrtc.SdpObserver
import org.webrtc.SessionDescription as NativeSessionDescription
import java.lang.ref.WeakReference
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicLong

class HybridPeerConnection private constructor(
  configuration: RTCConfiguration,
) : HybridPeerConnectionSpec() {
  internal val instanceId: Long = nextInstanceId.getAndIncrement()
  internal val pcNativeLock = Any()
  internal val requiresFrameEncryption: Boolean = configuration.requireFrameEncryption == true

  private val lock = Any()
  @Volatile private var isClosed = false
  private val nativeDisposed = AtomicBoolean(false)
  internal val nativePeerConnection: NativePeerConnection
  @Volatile private var lastNativeConfig: NativePeerConnection.RTCConfiguration

  @Volatile private var _connectionState: PeerConnectionState = PeerConnectionState.NEW
  @Volatile private var _iceConnectionState: IceConnectionState = IceConnectionState.NEW
  @Volatile private var _iceGatheringState: IceGatheringState = IceGatheringState.NEW
  @Volatile private var _signalingState: SignalingState = SignalingState.STABLE
  @Volatile private var _localDescription: SessionDescription? = null
  @Volatile private var _remoteDescription: SessionDescription? = null

  private val pendingQueueMemoryBytes = AtomicLong(0L)

  private var nextListenerId = 1L
  private var hasIceCandidateListener = false
  private var isDrainingIceCandidates = false
  private val pendingIceCandidates = ArrayDeque<IceCandidate?>()
  private var hasTrackListener = false
  private var isDrainingTrackEvents = false
  private val pendingTrackEvents = ArrayDeque<TrackEvent>()
  private var hasDataChannelListener = false
  private var isDrainingDataChannels = false
  private val pendingDataChannels = ArrayDeque<HybridDataChannelSpec>()
  private val pendingTrackTransceivers = HashMap<String, NativeRtpTransceiver>()
  private val pendingAddTrackStreamIds = HashMap<String, Array<String>>()
  /// Strongly retains active `HybridRtpSender`s (each holding its canonical `HybridMediaStreamTrackSpec`)
  /// so attached camera tracks keep capturing even if JS drops its references to both track and sender.
  private val retainedSenders = HashMap<String, HybridRtpSender>()
  /// Weakly tracks DataChannels created or received by this PeerConnection so `close()` closes
  /// any still-open channels immediately without waiting for JS/JVM GC.
  private val trackedDataChannels = ArrayList<WeakReference<HybridDataChannel>>()

  private val iceCandidateListeners = LinkedHashMap<Long, Callback<(IceCandidate?) -> Unit>>()
  private val trackListeners = LinkedHashMap<Long, Callback<(TrackEvent) -> Unit>>()
  private val dataChannelListeners = LinkedHashMap<Long, Callback<(HybridDataChannelSpec) -> Unit>>()
  private val negotiationListeners = LinkedHashMap<Long, Callback<() -> Unit>>()
  private val connectionStateListeners = LinkedHashMap<Long, Callback<(PeerConnectionState) -> Unit>>()
  private val iceConnectionStateListeners = LinkedHashMap<Long, Callback<(IceConnectionState) -> Unit>>()
  private val iceGatheringStateListeners = LinkedHashMap<Long, Callback<(IceGatheringState) -> Unit>>()
  private val signalingStateListeners = LinkedHashMap<Long, Callback<(SignalingState) -> Unit>>()

  init {
    val nativeConfig = WebRTCConverters.toNativeConfiguration(configuration)
    lastNativeConfig = nativeConfig
    nativePeerConnection = WebRTCEngine.factory.createPeerConnection(
      nativeConfig,
      PeerConnectionObserverProxy(this)
    ) ?: throw RuntimeException("Failed to create Chromium PeerConnection.")

    WebRTCEngine.registerPeerConnection(this)
    WebRTCEngine.adjustPeerConnections(1)
  }

  override val memorySize: Long
    get() = BASE_MEMORY_BYTES + pendingQueueMemoryBytes.get()

  override val connectionState: PeerConnectionState
    get() = _connectionState

  override val iceConnectionState: IceConnectionState
    get() = _iceConnectionState

  override val iceGatheringState: IceGatheringState
    get() = _iceGatheringState

  override val signalingState: SignalingState
    get() = _signalingState

  override val localDescription: SessionDescription?
    get() = _localDescription

  override val remoteDescription: SessionDescription?
    get() = _remoteDescription

  internal fun isDisposed(): Boolean = nativeDisposed.get()

  private fun isClosedOrDisposed(): Boolean = isClosed || nativeDisposed.get()

  override fun createOffer(options: OfferOptions?): Promise<SessionDescription> {
    if (isClosedOrDisposed()) {
      return Promise.rejected(IllegalStateException("PeerConnection is closed."))
    }
    val promise = Promise<SessionDescription>()
    val constraints = WebRTCConverters.toOfferConstraints(options)
    WebRTCEngine.signalingExecutor.execute {
      if (isClosedOrDisposed()) {
        promise.reject(IllegalStateException("PeerConnection is closed."))
        return@execute
      }
      try {
        nativePeerConnection.createOffer(object : SdpObserver {
          override fun onCreateSuccess(sdp: NativeSessionDescription) {
            promise.resolve(WebRTCConverters.toSessionDescription(sdp))
          }
          override fun onSetSuccess() {}
          override fun onCreateFailure(error: String?) {
            promise.reject(RuntimeException(error ?: "createOffer() failed"))
          }
          override fun onSetFailure(error: String?) {}
        }, constraints)
      } catch (error: Throwable) {
        promise.reject(error)
      }
    }
    return promise
  }

  override fun createAnswer(options: AnswerOptions?): Promise<SessionDescription> {
    if (isClosedOrDisposed()) {
      return Promise.rejected(IllegalStateException("PeerConnection is closed."))
    }
    val promise = Promise<SessionDescription>()
    val constraints = WebRTCConverters.toAnswerConstraints(options)
    WebRTCEngine.signalingExecutor.execute {
      if (isClosedOrDisposed()) {
        promise.reject(IllegalStateException("PeerConnection is closed."))
        return@execute
      }
      try {
        nativePeerConnection.createAnswer(object : SdpObserver {
          override fun onCreateSuccess(sdp: NativeSessionDescription) {
            promise.resolve(WebRTCConverters.toSessionDescription(sdp))
          }
          override fun onSetSuccess() {}
          override fun onCreateFailure(error: String?) {
            promise.reject(RuntimeException(error ?: "createAnswer() failed"))
          }
          override fun onSetFailure(error: String?) {}
        }, constraints)
      } catch (error: Throwable) {
        promise.reject(error)
      }
    }
    return promise
  }

  override fun setLocalDescription(description: SessionDescription?): Promise<Unit> {
    if (isClosedOrDisposed()) {
      return Promise.rejected(IllegalStateException("PeerConnection is closed."))
    }
    val promise = Promise<Unit>()
    val nativeDescription = description?.let { WebRTCConverters.toNativeSessionDescription(it) }
    WebRTCEngine.signalingExecutor.execute {
      if (isClosedOrDisposed()) {
        promise.reject(IllegalStateException("PeerConnection is closed."))
        return@execute
      }
      val observer = object : SdpObserver {
        override fun onCreateSuccess(sdp: NativeSessionDescription?) {}
        override fun onSetSuccess() {
          if (!isClosedOrDisposed()) {
            _localDescription = try {
              nativePeerConnection.localDescription?.let { WebRTCConverters.toSessionDescription(it) }
                ?: description
            } catch (_: Throwable) {
              description
            }
          }
          promise.resolve(Unit)
        }
        override fun onCreateFailure(error: String?) {}
        override fun onSetFailure(error: String?) {
          promise.reject(RuntimeException(error ?: "setLocalDescription() failed"))
        }
      }
      try {
        if (nativeDescription != null) {
          nativePeerConnection.setLocalDescription(observer, nativeDescription)
        } else {
          nativePeerConnection.setLocalDescription(observer)
        }
      } catch (error: Throwable) {
        promise.reject(error)
      }
    }
    return promise
  }

  override fun setRemoteDescription(description: SessionDescription): Promise<Unit> {
    if (isClosedOrDisposed()) {
      return Promise.rejected(IllegalStateException("PeerConnection is closed."))
    }
    val promise = Promise<Unit>()
    val nativeDescription = WebRTCConverters.toNativeSessionDescription(description)
    WebRTCEngine.signalingExecutor.execute {
      if (isClosedOrDisposed()) {
        promise.reject(IllegalStateException("PeerConnection is closed."))
        return@execute
      }
      try {
        nativePeerConnection.setRemoteDescription(object : SdpObserver {
          override fun onCreateSuccess(sdp: NativeSessionDescription?) {}
          override fun onSetSuccess() {
            if (!isClosedOrDisposed()) {
              _remoteDescription = try {
                nativePeerConnection.remoteDescription?.let { WebRTCConverters.toSessionDescription(it) }
                  ?: description
              } catch (_: Throwable) {
                description
              }
              // Race-free fallback: if Chromium emitted `onTrack` without a paired `onAddTrack`,
              // flush those tracks onto `signalingExecutor`, then resolve after all queued
              // `emitTrackEvent` tasks on the single-threaded serial executor complete.
              flushPendingTracksWithoutStreams()
            }
            WebRTCEngine.signalingExecutor.execute {
              promise.resolve(Unit)
            }
          }
          override fun onCreateFailure(error: String?) {}
          override fun onSetFailure(error: String?) {
            promise.reject(RuntimeException(error ?: "setRemoteDescription() failed"))
          }
        }, nativeDescription)
      } catch (error: Throwable) {
        promise.reject(error)
      }
    }
    return promise
  }

  override fun addIceCandidate(candidate: IceCandidate): Promise<Unit> {
    if (isClosedOrDisposed()) {
      return Promise.rejected(IllegalStateException("PeerConnection is closed."))
    }
    val promise = Promise<Unit>()
    val nativeCandidate = WebRTCConverters.toNativeIceCandidate(candidate)
    WebRTCEngine.signalingExecutor.execute {
      if (isClosedOrDisposed()) {
        promise.reject(IllegalStateException("PeerConnection is closed."))
        return@execute
      }
      try {
        nativePeerConnection.addIceCandidate(
          nativeCandidate,
          object : AddIceObserver {
            override fun onAddSuccess() { promise.resolve(Unit) }
            override fun onAddFailure(error: String?) {
              promise.reject(RuntimeException(error ?: "addIceCandidate() failed"))
            }
          }
        )
      } catch (error: Throwable) {
        promise.reject(error)
      }
    }
    return promise
  }

  override fun setConfiguration(configuration: RTCConfiguration) {
    synchronized(pcNativeLock) {
      if (isClosedOrDisposed()) {
        throw IllegalStateException("PeerConnection is closed.")
      }
      val nativeConfig = WebRTCConverters.toNativeConfiguration(configuration, base = lastNativeConfig)
      if (!nativePeerConnection.setConfiguration(nativeConfig)) {
        throw IllegalStateException("setConfiguration() rejected by Chromium PeerConnection.")
      }
      lastNativeConfig = nativeConfig
    }
  }

  override fun restartIce() {
    if (isClosedOrDisposed()) return
    WebRTCEngine.signalingExecutor.execute {
      if (isClosedOrDisposed()) return@execute
      try {
        nativePeerConnection.restartIce()
      } catch (_: Throwable) {
      }
    }
  }

  override fun getStats(track: HybridMediaStreamTrackSpec?): Promise<RTCStatsReport> {
    if (isClosedOrDisposed()) {
      return Promise.rejected(IllegalStateException("PeerConnection is closed."))
    }
    val promise = Promise<RTCStatsReport>()
    val filterTrackId = track?.id
    WebRTCEngine.signalingExecutor.execute {
      if (isClosedOrDisposed()) {
        promise.reject(IllegalStateException("PeerConnection is closed."))
        return@execute
      }
      try {
        nativePeerConnection.getStats { report ->
          promise.resolve(WebRTCConverters.toStatsReport(report, filterTrackId = filterTrackId))
        }
      } catch (error: Throwable) {
        promise.reject(error)
      }
    }
    return promise
  }

  internal fun retainSender(sender: HybridRtpSender) {
    val shouldClear = synchronized(lock) {
      if (isClosedOrDisposed()) {
        true
      } else {
        retainedSenders[sender.id] = sender
        false
      }
    }
    if (shouldClear) {
      sender.setRetainedTrack(null)
    }
  }

  internal fun releaseRetainedSender(senderId: String) {
    synchronized(lock) {
      retainedSenders.remove(senderId)
    }
  }

  override fun addTrack(track: HybridMediaStreamTrackSpec, streamIds: Array<String>?): HybridRtpSenderSpec {
    val nativeTrack = when (track) {
      is HybridVideoTrack -> track.nativeVideoTrack
      is HybridAudioTrack -> track.nativeAudioTrack
      else -> throw IllegalArgumentException("Unsupported MediaStreamTrack passed to addTrack().")
    }
    val wrappedSender = synchronized(pcNativeLock) {
      if (isClosedOrDisposed()) {
        throw IllegalStateException("PeerConnection is closed.")
      }
      val sender = nativePeerConnection.addTrack(nativeTrack, streamIds?.toList() ?: emptyList())
        ?: throw RuntimeException("addTrack() returned null RtpSender.")
      WebRTCConverters.wrapSender(sender, this, initialTrack = track)
    }
    retainSender(wrappedSender)
    return wrappedSender
  }

  override fun removeTrack(sender: HybridRtpSenderSpec) {
    val hybridSender = sender as? HybridRtpSender
      ?: throw IllegalArgumentException("Invalid RtpSender passed to removeTrack().")
    synchronized(pcNativeLock) {
      if (isClosedOrDisposed()) return
      val currentSender = hybridSender.nativeSender
      if (WebRTCConverters.isSenderAlive(currentSender)) {
        nativePeerConnection.removeTrack(currentSender)
      }
    }
    hybridSender.setRetainedTrack(null)
    releaseRetainedSender(hybridSender.id)
  }

  override fun addTransceiver(
    trackOrKind: Variant_HybridMediaStreamTrackSpec_MediaKind,
    options: RtpTransceiverInit?
  ): HybridRtpTransceiverSpec {
    val direction = options?.direction?.let { WebRTCConverters.toNativeTransceiverDirection(it) }
      ?: NativeRtpTransceiver.RtpTransceiverDirection.SEND_RECV
    val streamIds = options?.streamIds?.toList() ?: emptyList()
    val encodings = options?.sendEncodings?.map { enc ->
      RtpParameters.Encoding(enc.rid, enc.active, enc.scaleResolutionDownBy).apply {
        maxBitrateBps = enc.maxBitrateBps?.toInt()
        maxFramerate = enc.maxFramerate?.toInt()
        enc.scalabilityMode?.let { WebRTCConverters.setScalabilityMode(this, it) }
      }
    } ?: emptyList()

    val nativeInit = NativeRtpTransceiver.RtpTransceiverInit(direction, streamIds, encodings)
    var attachedTrack: HybridMediaStreamTrackSpec? = null
    val (wrappedTransceiver, wrappedSender) = synchronized(pcNativeLock) {
      if (isClosedOrDisposed()) {
        throw IllegalStateException("PeerConnection is closed.")
      }
      val transceiver = trackOrKind.match(
        first = { track ->
          val nativeTrack = when (track) {
            is HybridVideoTrack -> track.nativeVideoTrack
            is HybridAudioTrack -> track.nativeAudioTrack
            else -> throw IllegalArgumentException("Unsupported track passed to addTransceiver().")
          }
          attachedTrack = track
          nativePeerConnection.addTransceiver(nativeTrack, nativeInit)
        },
        second = { kind ->
          nativePeerConnection.addTransceiver(WebRTCConverters.toNativeMediaType(kind), nativeInit)
        }
      ) ?: throw RuntimeException("addTransceiver() failed.")

      val wrappedT = WebRTCConverters.wrapTransceiver(transceiver, this)
      val wrappedS = attachedTrack?.let { tr ->
        WebRTCConverters.wrapSender(transceiver.sender, this, initialTrack = tr)
      }
      Pair(wrappedT, wrappedS)
    }
    if (wrappedSender != null) {
      retainSender(wrappedSender)
    }
    return wrappedTransceiver
  }

  override fun getSenders(): Array<HybridRtpSenderSpec> {
    return synchronized(pcNativeLock) {
      if (isClosedOrDisposed()) return@synchronized emptyArray()
      nativePeerConnection.senders.map { WebRTCConverters.wrapSender(it, this) }.toTypedArray()
    }
  }

  override fun getReceivers(): Array<HybridRtpReceiverSpec> {
    return synchronized(pcNativeLock) {
      if (isClosedOrDisposed()) return@synchronized emptyArray()
      nativePeerConnection.receivers.map { WebRTCConverters.wrapReceiver(it, this) }.toTypedArray()
    }
  }

  override fun getTransceivers(): Array<HybridRtpTransceiverSpec> {
    return synchronized(pcNativeLock) {
      if (isClosedOrDisposed()) return@synchronized emptyArray()
      nativePeerConnection.transceivers.map { WebRTCConverters.wrapTransceiver(it, this) }.toTypedArray()
    }
  }

  private fun trackDataChannel(channel: HybridDataChannel) {
    val shouldCloseImmediately = synchronized(lock) {
      if (isClosedOrDisposed()) {
        true
      } else {
        trackedDataChannels.removeAll { it.get() == null }
        trackedDataChannels.add(WeakReference(channel))
        false
      }
    }
    if (shouldCloseImmediately) {
      try {
        channel.close()
      } catch (_: Throwable) {
      }
    }
  }

  override fun createDataChannel(label: String, options: DataChannelInit?): HybridDataChannelSpec {
    val config = NativeDataChannel.Init().apply {
      options?.ordered?.let { ordered = it }
      options?.maxPacketLifeTime?.let { maxRetransmitTimeMs = it.toInt() }
      options?.maxRetransmits?.let { maxRetransmits = it.toInt() }
      options?.subprotocol?.let { protocol = it }
      options?.negotiated?.let { negotiated = it }
      options?.id?.let { id = it.toInt() }
    }
    val channel = synchronized(pcNativeLock) {
      if (isClosedOrDisposed()) {
        throw IllegalStateException("PeerConnection is closed.")
      }
      nativePeerConnection.createDataChannel(label, config)
        ?: throw RuntimeException("Failed to create DataChannel '$label'.")
    }
    val wrapped = HybridDataChannel(
      nativeChannel = channel,
      subprotocol = config.protocol ?: "",
      ordered = config.ordered
    )
    trackDataChannel(wrapped)
    return wrapped
  }

  override fun addOnIceCandidateListener(listener: Callback<(IceCandidate?) -> Unit>): ListenerSubscription {
    val shouldDrain: Boolean
    val id: Long
    synchronized(lock) {
      if (isClosed) {
        return ListenerSubscription(Callback.native {})
      }
      id = nextListenerId++
      iceCandidateListeners[id] = listener
      hasIceCandidateListener = true
      if (!isDrainingIceCandidates && pendingIceCandidates.isNotEmpty()) {
        isDrainingIceCandidates = true
        shouldDrain = true
      } else {
        shouldDrain = false
      }
    }
    if (shouldDrain) {
      drainIceCandidates()
    }
    return ListenerSubscription(Callback.native {
      synchronized(lock) { iceCandidateListeners.remove(id) }
    })
  }

  override fun addOnTrackListener(listener: Callback<(TrackEvent) -> Unit>): ListenerSubscription {
    val shouldDrain: Boolean
    val id: Long
    synchronized(lock) {
      if (isClosed) {
        return ListenerSubscription(Callback.native {})
      }
      id = nextListenerId++
      trackListeners[id] = listener
      hasTrackListener = true
      if (!isDrainingTrackEvents && pendingTrackEvents.isNotEmpty()) {
        isDrainingTrackEvents = true
        shouldDrain = true
      } else {
        shouldDrain = false
      }
    }
    if (shouldDrain) {
      drainTrackEvents()
    }
    return ListenerSubscription(Callback.native {
      synchronized(lock) { trackListeners.remove(id) }
    })
  }

  override fun addOnDataChannelListener(listener: Callback<(HybridDataChannelSpec) -> Unit>): ListenerSubscription {
    val shouldDrain: Boolean
    val id: Long
    synchronized(lock) {
      if (isClosed) {
        return ListenerSubscription(Callback.native {})
      }
      id = nextListenerId++
      dataChannelListeners[id] = listener
      hasDataChannelListener = true
      if (!isDrainingDataChannels && pendingDataChannels.isNotEmpty()) {
        isDrainingDataChannels = true
        shouldDrain = true
      } else {
        shouldDrain = false
      }
    }
    if (shouldDrain) {
      drainDataChannels()
    }
    return ListenerSubscription(Callback.native {
      synchronized(lock) { dataChannelListeners.remove(id) }
    })
  }

  override fun addOnNegotiationNeededListener(listener: Callback<() -> Unit>): ListenerSubscription {
    val id = synchronized(lock) {
      val next = nextListenerId++
      negotiationListeners[next] = listener
      next
    }
    return ListenerSubscription(Callback.native {
      synchronized(lock) { negotiationListeners.remove(id) }
    })
  }

  override fun addOnConnectionStateChangeListener(listener: Callback<(PeerConnectionState) -> Unit>): ListenerSubscription {
    val id = synchronized(lock) {
      val next = nextListenerId++
      connectionStateListeners[next] = listener
      next
    }
    return ListenerSubscription(Callback.native {
      synchronized(lock) { connectionStateListeners.remove(id) }
    })
  }

  override fun addOnIceConnectionStateChangeListener(listener: Callback<(IceConnectionState) -> Unit>): ListenerSubscription {
    val id = synchronized(lock) {
      val next = nextListenerId++
      iceConnectionStateListeners[next] = listener
      next
    }
    return ListenerSubscription(Callback.native {
      synchronized(lock) { iceConnectionStateListeners.remove(id) }
    })
  }

  override fun addOnIceGatheringStateChangeListener(listener: Callback<(IceGatheringState) -> Unit>): ListenerSubscription {
    val id = synchronized(lock) {
      val next = nextListenerId++
      iceGatheringStateListeners[next] = listener
      next
    }
    return ListenerSubscription(Callback.native {
      synchronized(lock) { iceGatheringStateListeners.remove(id) }
    })
  }

  override fun addOnSignalingStateChangeListener(listener: Callback<(SignalingState) -> Unit>): ListenerSubscription {
    val id = synchronized(lock) {
      val next = nextListenerId++
      signalingStateListeners[next] = listener
      next
    }
    return ListenerSubscription(Callback.native {
      synchronized(lock) { signalingStateListeners.remove(id) }
    })
  }

  override fun close() {
    val shouldDecrement: Boolean
    val sendersToRelease: List<HybridRtpSender>
    val dataChannelsToClose: List<HybridDataChannel>
    synchronized(lock) {
      shouldDecrement = !isClosed
      isClosed = true
      _connectionState = PeerConnectionState.CLOSED
      _iceConnectionState = IceConnectionState.CLOSED
      _signalingState = SignalingState.CLOSED
      _localDescription = null
      _remoteDescription = null
      sendersToRelease = retainedSenders.values.toList()
      retainedSenders.clear()
      dataChannelsToClose = trackedDataChannels.mapNotNull { it.get() }
      trackedDataChannels.clear()
      pendingIceCandidates.clear()
      pendingTrackEvents.clear()
      pendingDataChannels.clear()
      pendingTrackTransceivers.clear()
      pendingAddTrackStreamIds.clear()
      iceCandidateListeners.clear()
      trackListeners.clear()
      dataChannelListeners.clear()
      negotiationListeners.clear()
      connectionStateListeners.clear()
      iceConnectionStateListeners.clear()
      iceGatheringStateListeners.clear()
      signalingStateListeners.clear()
      pendingQueueMemoryBytes.set(0L)
    }
    sendersToRelease.forEach { it.setRetainedTrack(null) }
    dataChannelsToClose.forEach { ch ->
      try {
        ch.close()
      } catch (_: Throwable) {
      }
    }
    if (shouldDecrement) {
      WebRTCEngine.unregisterPeerConnection(instanceId)
      WebRTCEngine.adjustPeerConnections(-1)
    }
    disposeNativeOnce()
  }

  /**
   * Samples per-track normalized `[0.0, 1.0]` audio levels for active remote `inbound-rtp`
   * audio tracks without blocking the UI thread. Always invokes [onComplete] exactly once
   * so in-flight poll guards can release cleanly even if the PC closes mid-flight.
   */
  internal fun sampleRemoteAudioLevels(
    onLevels: (Long, Map<String, Double>) -> Unit,
    onComplete: () -> Unit,
  ) {
    if (isClosedOrDisposed()) {
      onComplete()
      return
    }
    try {
      WebRTCEngine.signalingExecutor.execute {
        var dispatchedCallback = false
        try {
          synchronized(pcNativeLock) {
            if (isClosedOrDisposed()) return@execute
            nativePeerConnection.getStats { report ->
              try {
                val levels = HashMap<String, Double>()
                for (stat in report.statsMap.values) {
                  if (stat.type != "inbound-rtp") continue
                  val members = stat.members
                  if (members["kind"]?.toString() != "audio") continue
                  val trackId = members["trackIdentifier"]?.toString()
                    ?: members["trackId"]?.toString()
                    ?: continue
                  if (trackId.isEmpty()) continue
                  val rawLevel = (members["audioLevel"] as? Number)?.toDouble() ?: continue
                  val clamped = rawLevel.coerceIn(0.0, 1.0)
                  val prev = levels[trackId]
                  levels[trackId] = if (prev != null) maxOf(prev, clamped) else clamped
                }
                if (levels.isNotEmpty()) {
                  onLevels(instanceId, levels)
                }
              } finally {
                onComplete()
              }
            }
            dispatchedCallback = true
          }
        } catch (_: Throwable) {
        } finally {
          if (!dispatchedCallback) {
            onComplete()
          }
        }
      }
    } catch (_: Throwable) {
      onComplete()
    }
  }

  override fun dispose() {
    close()
    super.dispose()
  }

  private fun disposeNativeOnce() {
    if (!nativeDisposed.compareAndSet(false, true)) return
    WebRTCConverters.evictPeerConnection(instanceId)
    val pc = nativePeerConnection
    WebRTCEngine.signalingExecutor.execute {
      // Barrier: wait for any thread currently inside `pcNativeLock` to finish before disposing `pc`.
      synchronized(pcNativeLock) {
      }
      try {
        pc.close()
      } catch (_: Throwable) {
      }
      try {
        pc.dispose()
      } catch (_: Throwable) {
      }
    }
  }

  // MARK: - Observer Handlers

  internal fun handleSignalingChange(newState: NativePeerConnection.SignalingState) {
    if (isClosedOrDisposed()) return
    val mapped = WebRTCConverters.toSignalingState(newState)
    val listeners = synchronized(lock) {
      if (isClosedOrDisposed()) return
      _signalingState = mapped
      signalingStateListeners.values.toList()
    }
    listeners.forEach { it.callAndForget(mapped) }
  }

  internal fun handleIceConnectionChange(newState: NativePeerConnection.IceConnectionState) {
    if (isClosedOrDisposed()) return
    val mapped = WebRTCConverters.toIceConnectionState(newState)
    val listeners = synchronized(lock) {
      if (isClosedOrDisposed()) return
      _iceConnectionState = mapped
      iceConnectionStateListeners.values.toList()
    }
    listeners.forEach { it.callAndForget(mapped) }
  }

  internal fun handleConnectionChange(newState: NativePeerConnection.PeerConnectionState) {
    if (isClosedOrDisposed()) return
    val mapped = WebRTCConverters.toPeerConnectionState(newState)
    val listeners = synchronized(lock) {
      if (isClosedOrDisposed()) return
      _connectionState = mapped
      connectionStateListeners.values.toList()
    }
    listeners.forEach { it.callAndForget(mapped) }
  }

  internal fun handleIceGatheringChange(newState: NativePeerConnection.IceGatheringState) {
    if (isClosedOrDisposed()) return
    val mapped = WebRTCConverters.toIceGatheringState(newState)
    val listeners = synchronized(lock) {
      if (isClosedOrDisposed()) return
      _iceGatheringState = mapped
      iceGatheringStateListeners.values.toList()
    }
    listeners.forEach { it.callAndForget(mapped) }
    if (mapped == IceGatheringState.COMPLETE && !isClosedOrDisposed()) {
      emitIceCandidate(null)
    }
  }

  internal fun handleIceCandidate(candidate: NativeIceCandidate) {
    if (isClosedOrDisposed()) return
    emitIceCandidate(WebRTCConverters.toIceCandidate(candidate))
  }

  private fun drainDataChannels() {
    var completedCleanly = false
    try {
      while (true) {
        val nextChannel: HybridDataChannelSpec
        val listeners: List<Callback<(HybridDataChannelSpec) -> Unit>>
        synchronized(lock) {
          if (isClosed || pendingDataChannels.isEmpty()) {
            pendingDataChannels.clear()
            recomputePendingMemoryLocked()
            isDrainingDataChannels = false
            completedCleanly = true
            return
          }
          listeners = dataChannelListeners.values.toList()
          if (listeners.isEmpty()) {
            pendingDataChannels.clear()
            recomputePendingMemoryLocked()
            isDrainingDataChannels = false
            completedCleanly = true
            return
          }
          nextChannel = pendingDataChannels.removeFirst()
          recomputePendingMemoryLocked()
        }
        listeners.forEach {
          try { it.callAndForget(nextChannel) } catch (_: Throwable) {}
        }
      }
    } finally {
      if (!completedCleanly) {
        synchronized(lock) { isDrainingDataChannels = false }
      }
    }
  }

  internal fun handleDataChannel(dataChannel: NativeDataChannel) {
    if (isClosedOrDisposed()) return
    val wrapped = HybridDataChannel(dataChannel)
    val directListeners: List<Callback<(HybridDataChannelSpec) -> Unit>>?
    var shouldStartDrain = false
    var closedEarly = false
    synchronized(lock) {
      if (isClosedOrDisposed()) {
        closedEarly = true
        directListeners = null
      } else {
        trackedDataChannels.removeAll { it.get() == null }
        trackedDataChannels.add(WeakReference(wrapped))
        if (dataChannelListeners.isEmpty()) {
          if (!hasDataChannelListener && pendingDataChannels.size < MAX_PENDING_DATA_CHANNELS) {
            pendingDataChannels.addLast(wrapped)
            recomputePendingMemoryLocked()
          }
          return
        }
        if (isDrainingDataChannels || pendingDataChannels.isNotEmpty()) {
          pendingDataChannels.addLast(wrapped)
          recomputePendingMemoryLocked()
          if (!isDrainingDataChannels) {
            isDrainingDataChannels = true
            shouldStartDrain = true
          }
          directListeners = null
        } else {
          isDrainingDataChannels = true
          directListeners = dataChannelListeners.values.toList()
        }
      }
    }
    if (closedEarly) {
      try {
        wrapped.close()
      } catch (_: Throwable) {
      }
      return
    }
    if (shouldStartDrain) {
      drainDataChannels()
      return
    }
    if (directListeners != null) {
      try {
        directListeners.forEach {
          try { it.callAndForget(wrapped) } catch (_: Throwable) {}
        }
      } finally {
        drainDataChannels()
      }
    }
  }

  internal fun handleRenegotiationNeeded() {
    if (isClosedOrDisposed()) return
    val listeners = synchronized(lock) {
      if (isClosedOrDisposed()) return
      negotiationListeners.values.toList()
    }
    listeners.forEach { it.callAndForget() }
  }

  internal fun handleAddTrack(receiver: NativeRtpReceiver, mediaStreams: Array<NativeMediaStream>?) {
    if (isClosedOrDisposed()) return
    val receiverId = try {
      if (!WebRTCConverters.isReceiverAlive(receiver)) return
      receiver.id()
    } catch (_: Throwable) {
      return
    }
    val streamIds = mediaStreams?.mapNotNull { it?.id }?.toTypedArray() ?: emptyArray()
    val matchedTransceiver: NativeRtpTransceiver? = synchronized(lock) {
      if (isClosedOrDisposed()) return
      val stashed = pendingTrackTransceivers.remove(receiverId)
      if (stashed != null) {
        stashed
      } else {
        if (pendingAddTrackStreamIds.size >= MAX_PENDING_TRACK_EVENTS * 2) {
          pendingAddTrackStreamIds.clear()
        }
        pendingAddTrackStreamIds[receiverId] = streamIds
        null
      }
    }
    if (matchedTransceiver != null) {
      emitTrackEvent(matchedTransceiver, streamIds)
    }
  }

  private fun flushPendingTracksWithoutStreams() {
    val remaining: List<NativeRtpTransceiver> = synchronized(lock) {
      if (isClosedOrDisposed() || pendingTrackTransceivers.isEmpty()) {
        pendingAddTrackStreamIds.clear()
        return
      }
      val list = pendingTrackTransceivers.values.toList()
      pendingTrackTransceivers.clear()
      pendingAddTrackStreamIds.clear()
      list
    }
    for (transceiver in remaining) {
      emitTrackEvent(transceiver, emptyArray())
    }
  }

  private fun drainTrackEvents() {
    var completedCleanly = false
    try {
      while (true) {
        val nextEvent: TrackEvent
        val listeners: List<Callback<(TrackEvent) -> Unit>>
        synchronized(lock) {
          if (isClosed || pendingTrackEvents.isEmpty()) {
            pendingTrackEvents.clear()
            recomputePendingMemoryLocked()
            isDrainingTrackEvents = false
            completedCleanly = true
            return
          }
          listeners = trackListeners.values.toList()
          if (listeners.isEmpty()) {
            pendingTrackEvents.clear()
            recomputePendingMemoryLocked()
            isDrainingTrackEvents = false
            completedCleanly = true
            return
          }
          nextEvent = pendingTrackEvents.removeFirst()
          recomputePendingMemoryLocked()
        }
        listeners.forEach {
          try { it.callAndForget(nextEvent) } catch (_: Throwable) {}
        }
      }
    } finally {
      if (!completedCleanly) {
        synchronized(lock) { isDrainingTrackEvents = false }
      }
    }
  }

  internal fun handleTrack(transceiver: NativeRtpTransceiver) {
    if (isClosedOrDisposed()) return
    val receiverId = try {
      if (!WebRTCConverters.isTransceiverAlive(transceiver)) return
      val receiver = transceiver.receiver
      if (!WebRTCConverters.isReceiverAlive(receiver)) return
      receiver.id()
    } catch (_: Throwable) {
      return
    }
    val matchedStreamIds: Array<String>? = synchronized(lock) {
      if (isClosedOrDisposed()) return
      val ids = pendingAddTrackStreamIds.remove(receiverId)
      if (ids != null) {
        ids
      } else {
        if (pendingTrackTransceivers.size >= MAX_PENDING_TRACK_EVENTS * 2) {
          pendingTrackTransceivers.clear()
        }
        pendingTrackTransceivers[receiverId] = transceiver
        null
      }
    }
    if (matchedStreamIds != null) {
      emitTrackEvent(transceiver, matchedStreamIds)
    }
  }

  private fun emitTrackEvent(transceiver: NativeRtpTransceiver, streamIds: Array<String>) {
    // Hop off WebRTC's signaling thread before acquiring `pcNativeLock` so JS-thread calls
    // that hold `pcNativeLock` across proxied WebRTC calls (e.g. `getSenders()`, `addTrack()`)
    // can NEVER ABBA-deadlock with an observer callback arriving from WebRTC's signaling thread.
    WebRTCEngine.signalingExecutor.execute {
      val event = synchronized(pcNativeLock) {
        if (isClosedOrDisposed()) return@execute
        if (!WebRTCConverters.isTransceiverAlive(transceiver)) return@execute
        val nativeReceiver = try { transceiver.receiver } catch (_: Throwable) { return@execute }
        if (!WebRTCConverters.isReceiverAlive(nativeReceiver)) return@execute
        val nativeTrack = try { nativeReceiver.track() } catch (_: Throwable) { return@execute } ?: return@execute
        if (!WebRTCConverters.isTrackAlive(nativeTrack)) return@execute
        TrackEvent(
          track = WebRTCConverters.wrapTrack(nativeTrack, ownerPcId = instanceId),
          receiver = WebRTCConverters.wrapReceiver(nativeReceiver, this),
          transceiver = WebRTCConverters.wrapTransceiver(transceiver, this),
          streamIds = streamIds
        )
      }
      val directListeners: List<Callback<(TrackEvent) -> Unit>>?
      var shouldStartDrain = false
      synchronized(lock) {
        if (isClosedOrDisposed()) return@execute
        if (trackListeners.isEmpty()) {
          if (!hasTrackListener && pendingTrackEvents.size < MAX_PENDING_TRACK_EVENTS) {
            pendingTrackEvents.addLast(event)
            recomputePendingMemoryLocked()
          }
          return@execute
        }
        if (isDrainingTrackEvents || pendingTrackEvents.isNotEmpty()) {
          pendingTrackEvents.addLast(event)
          recomputePendingMemoryLocked()
          if (!isDrainingTrackEvents) {
            isDrainingTrackEvents = true
            shouldStartDrain = true
          }
          directListeners = null
        } else {
          isDrainingTrackEvents = true
          directListeners = trackListeners.values.toList()
        }
      }
      if (shouldStartDrain) {
        drainTrackEvents()
        return@execute
      }
      if (directListeners != null) {
        try {
          directListeners.forEach {
            try { it.callAndForget(event) } catch (_: Throwable) {}
          }
        } finally {
          drainTrackEvents()
        }
      }
    }
  }

  private fun drainIceCandidates() {
    var completedCleanly = false
    try {
      while (true) {
        val nextCandidate: IceCandidate?
        val listeners: List<Callback<(IceCandidate?) -> Unit>>
        synchronized(lock) {
          if (isClosed || pendingIceCandidates.isEmpty()) {
            pendingIceCandidates.clear()
            recomputePendingMemoryLocked()
            isDrainingIceCandidates = false
            completedCleanly = true
            return
          }
          listeners = iceCandidateListeners.values.toList()
          if (listeners.isEmpty()) {
            pendingIceCandidates.clear()
            recomputePendingMemoryLocked()
            isDrainingIceCandidates = false
            completedCleanly = true
            return
          }
          nextCandidate = pendingIceCandidates.removeFirst()
          recomputePendingMemoryLocked()
        }
        listeners.forEach {
          try { it.callAndForget(nextCandidate) } catch (_: Throwable) {}
        }
      }
    } finally {
      if (!completedCleanly) {
        synchronized(lock) { isDrainingIceCandidates = false }
      }
    }
  }

  private fun emitIceCandidate(candidate: IceCandidate?) {
    val directListeners: List<Callback<(IceCandidate?) -> Unit>>?
    var shouldStartDrain = false
    synchronized(lock) {
      if (isClosed) return
      if (iceCandidateListeners.isEmpty()) {
        if (!hasIceCandidateListener && pendingIceCandidates.size < MAX_PENDING_ICE_CANDIDATES) {
          pendingIceCandidates.addLast(candidate)
          recomputePendingMemoryLocked()
        }
        return
      }
      if (isDrainingIceCandidates || pendingIceCandidates.isNotEmpty()) {
        pendingIceCandidates.addLast(candidate)
        recomputePendingMemoryLocked()
        if (!isDrainingIceCandidates) {
          isDrainingIceCandidates = true
          shouldStartDrain = true
        }
        directListeners = null
      } else {
        isDrainingIceCandidates = true
        directListeners = iceCandidateListeners.values.toList()
      }
    }
    if (shouldStartDrain) {
      drainIceCandidates()
      return
    }
    if (directListeners != null) {
      try {
        directListeners.forEach {
          try { it.callAndForget(candidate) } catch (_: Throwable) {}
        }
      } finally {
        drainIceCandidates()
      }
    }
  }

  private fun recomputePendingMemoryLocked() {
    val bytes = (pendingIceCandidates.size * 256L) +
      (pendingTrackEvents.size * 4096L) +
      (pendingDataChannels.size * 2048L)
    pendingQueueMemoryBytes.set(bytes)
  }

  private class PeerConnectionObserverProxy(
    owner: HybridPeerConnection,
  ) : NativePeerConnection.Observer {
    private val ownerRef = WeakReference(owner)

    override fun onSignalingChange(newState: NativePeerConnection.SignalingState) {
      ownerRef.get()?.handleSignalingChange(newState)
    }

    override fun onIceConnectionChange(newState: NativePeerConnection.IceConnectionState) {
      ownerRef.get()?.handleIceConnectionChange(newState)
    }

    override fun onConnectionChange(newState: NativePeerConnection.PeerConnectionState) {
      ownerRef.get()?.handleConnectionChange(newState)
    }

    override fun onIceConnectionReceivingChange(receiving: Boolean) {}

    override fun onIceGatheringChange(newState: NativePeerConnection.IceGatheringState) {
      ownerRef.get()?.handleIceGatheringChange(newState)
    }

    override fun onIceCandidate(candidate: NativeIceCandidate) {
      ownerRef.get()?.handleIceCandidate(candidate)
    }

    override fun onIceCandidatesRemoved(candidates: Array<NativeIceCandidate>) {}

    override fun onAddStream(stream: NativeMediaStream) {}

    override fun onRemoveStream(stream: NativeMediaStream) {}

    override fun onDataChannel(dataChannel: NativeDataChannel) {
      ownerRef.get()?.handleDataChannel(dataChannel)
    }

    override fun onRenegotiationNeeded() {
      ownerRef.get()?.handleRenegotiationNeeded()
    }

    override fun onAddTrack(receiver: NativeRtpReceiver, mediaStreams: Array<NativeMediaStream>?) {
      ownerRef.get()?.handleAddTrack(receiver, mediaStreams)
    }

    override fun onTrack(transceiver: NativeRtpTransceiver) {
      ownerRef.get()?.handleTrack(transceiver)
    }
  }

  companion object : HybridPeerConnectionSpec.Companion {
    private const val BASE_MEMORY_BYTES = 512L * 1024L
    private const val MAX_PENDING_ICE_CANDIDATES = 128
    private const val MAX_PENDING_TRACK_EVENTS = 64
    private const val MAX_PENDING_DATA_CHANNELS = 64
    private val nextInstanceId = AtomicLong(1L)

    override fun constructor(configuration: RTCConfiguration): HybridPeerConnection {
      return HybridPeerConnection(configuration)
    }
  }
}
