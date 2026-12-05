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
  private val lock = Any()
  @Volatile private var isClosed = false
  private val nativeDisposed = AtomicBoolean(false)
  private val nativePeerConnection: NativePeerConnection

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
  private val receiverStreamIds = HashMap<String, Array<String>>()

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
    nativePeerConnection = WebRTCEngine.factory.createPeerConnection(
      nativeConfig,
      PeerConnectionObserverProxy(this)
    ) ?: throw RuntimeException("Failed to create Chromium PeerConnection.")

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
            }
            promise.resolve(Unit)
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
    if (isClosedOrDisposed()) {
      throw IllegalStateException("PeerConnection is closed.")
    }
    val nativeConfig = WebRTCConverters.toNativeConfiguration(configuration)
    if (!nativePeerConnection.setConfiguration(nativeConfig)) {
      throw IllegalStateException("setConfiguration() rejected by Chromium PeerConnection.")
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

  override fun addTrack(track: HybridMediaStreamTrackSpec, streamIds: Array<String>?): HybridRtpSenderSpec {
    if (nativeDisposed.get()) {
      throw IllegalStateException("PeerConnection is closed.")
    }
    val nativeTrack = when (track) {
      is HybridVideoTrack -> track.nativeVideoTrack
      is HybridAudioTrack -> track.nativeAudioTrack
      else -> throw IllegalArgumentException("Unsupported MediaStreamTrack passed to addTrack().")
    }
    val sender = nativePeerConnection.addTrack(nativeTrack, streamIds?.toList() ?: emptyList())
      ?: throw RuntimeException("addTrack() returned null RtpSender.")
    return WebRTCConverters.wrapSender(sender, nativePeerConnection)
  }

  override fun removeTrack(sender: HybridRtpSenderSpec) {
    if (nativeDisposed.get()) return
    val hybridSender = sender as? HybridRtpSender
      ?: throw IllegalArgumentException("Invalid RtpSender passed to removeTrack().")
    nativePeerConnection.removeTrack(hybridSender.nativeSender)
  }

  override fun addTransceiver(
    trackOrKind: Variant_HybridMediaStreamTrackSpec_MediaKind,
    options: RtpTransceiverInit?
  ): HybridRtpTransceiverSpec {
    if (nativeDisposed.get()) {
      throw IllegalStateException("PeerConnection is closed.")
    }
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
    val transceiver = trackOrKind.match(
      first = { track ->
        val nativeTrack = when (track) {
          is HybridVideoTrack -> track.nativeVideoTrack
          is HybridAudioTrack -> track.nativeAudioTrack
          else -> throw IllegalArgumentException("Unsupported track passed to addTransceiver().")
        }
        nativePeerConnection.addTransceiver(nativeTrack, nativeInit)
      },
      second = { kind ->
        nativePeerConnection.addTransceiver(WebRTCConverters.toNativeMediaType(kind), nativeInit)
      }
    ) ?: throw RuntimeException("addTransceiver() failed.")

    return WebRTCConverters.wrapTransceiver(transceiver, nativePeerConnection)
  }

  override fun getSenders(): Array<HybridRtpSenderSpec> {
    if (nativeDisposed.get()) return emptyArray()
    return nativePeerConnection.senders.map { WebRTCConverters.wrapSender(it, nativePeerConnection) }.toTypedArray()
  }

  override fun getReceivers(): Array<HybridRtpReceiverSpec> {
    if (nativeDisposed.get()) return emptyArray()
    return nativePeerConnection.receivers.map { WebRTCConverters.wrapReceiver(it, nativePeerConnection) }.toTypedArray()
  }

  override fun getTransceivers(): Array<HybridRtpTransceiverSpec> {
    if (nativeDisposed.get()) return emptyArray()
    return nativePeerConnection.transceivers.map { WebRTCConverters.wrapTransceiver(it, nativePeerConnection) }.toTypedArray()
  }

  override fun createDataChannel(label: String, options: DataChannelInit?): HybridDataChannelSpec {
    if (nativeDisposed.get()) {
      throw IllegalStateException("PeerConnection is closed.")
    }
    val config = NativeDataChannel.Init().apply {
      options?.ordered?.let { ordered = it }
      options?.maxPacketLifeTime?.let { maxRetransmitTimeMs = it.toInt() }
      options?.maxRetransmits?.let { maxRetransmits = it.toInt() }
      options?.subprotocol?.let { protocol = it }
      options?.negotiated?.let { negotiated = it }
      options?.id?.let { id = it.toInt() }
    }
    val channel = nativePeerConnection.createDataChannel(label, config)
      ?: throw RuntimeException("Failed to create DataChannel '$label'.")
    return HybridDataChannel(
      nativeChannel = channel,
      subprotocol = config.protocol ?: "",
      ordered = config.ordered
    )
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
    synchronized(lock) {
      shouldDecrement = !isClosed
      isClosed = true
      _connectionState = PeerConnectionState.CLOSED
      _iceConnectionState = IceConnectionState.CLOSED
      _signalingState = SignalingState.CLOSED
      _localDescription = null
      _remoteDescription = null
      pendingIceCandidates.clear()
      pendingTrackEvents.clear()
      pendingDataChannels.clear()
      receiverStreamIds.clear()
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
    if (shouldDecrement) {
      WebRTCEngine.adjustPeerConnections(-1)
    }
    disposeNativeOnce()
  }

  override fun dispose() {
    close()
    super.dispose()
  }

  private fun disposeNativeOnce() {
    if (!nativeDisposed.compareAndSet(false, true)) return
    val pc = nativePeerConnection
    WebRTCEngine.signalingExecutor.execute {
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
    val mapped = WebRTCConverters.toSignalingState(newState)
    _signalingState = mapped
    val listeners = synchronized(lock) { signalingStateListeners.values.toList() }
    listeners.forEach { it.callAndForget(mapped) }
  }

  internal fun handleIceConnectionChange(newState: NativePeerConnection.IceConnectionState) {
    val mapped = WebRTCConverters.toIceConnectionState(newState)
    _iceConnectionState = mapped
    val listeners = synchronized(lock) { iceConnectionStateListeners.values.toList() }
    listeners.forEach { it.callAndForget(mapped) }
  }

  internal fun handleConnectionChange(newState: NativePeerConnection.PeerConnectionState) {
    val mapped = WebRTCConverters.toPeerConnectionState(newState)
    _connectionState = mapped
    val listeners = synchronized(lock) { connectionStateListeners.values.toList() }
    listeners.forEach { it.callAndForget(mapped) }
  }

  internal fun handleIceGatheringChange(newState: NativePeerConnection.IceGatheringState) {
    val mapped = WebRTCConverters.toIceGatheringState(newState)
    _iceGatheringState = mapped
    val listeners = synchronized(lock) { iceGatheringStateListeners.values.toList() }
    listeners.forEach { it.callAndForget(mapped) }
    if (mapped == IceGatheringState.COMPLETE) {
      emitIceCandidate(null)
    }
  }

  internal fun handleIceCandidate(candidate: NativeIceCandidate) {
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
    val wrapped = HybridDataChannel(dataChannel)
    val directListeners: List<Callback<(HybridDataChannelSpec) -> Unit>>?
    var shouldStartDrain = false
    synchronized(lock) {
      if (isClosed) return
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
    val listeners = synchronized(lock) { negotiationListeners.values.toList() }
    listeners.forEach { it.callAndForget() }
  }

  internal fun handleAddTrack(receiver: NativeRtpReceiver, mediaStreams: Array<NativeMediaStream>?) {
    val streamIds = mediaStreams?.mapNotNull { it?.id }?.toTypedArray() ?: emptyArray()
    synchronized(lock) {
      if (isClosed) return
      if (receiverStreamIds.size >= MAX_PENDING_TRACK_EVENTS * 2) {
        receiverStreamIds.clear()
      }
      receiverStreamIds[receiver.id()] = streamIds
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
    val nativeTrack = transceiver.receiver.track() ?: return
    val streamIds = synchronized(lock) {
      if (isClosed) return
      receiverStreamIds.remove(transceiver.receiver.id())
    } ?: emptyArray()
    val event = TrackEvent(
      track = WebRTCConverters.wrapTrack(nativeTrack),
      receiver = WebRTCConverters.wrapReceiver(transceiver.receiver, nativePeerConnection),
      transceiver = WebRTCConverters.wrapTransceiver(transceiver, nativePeerConnection),
      streamIds = streamIds
    )
    val directListeners: List<Callback<(TrackEvent) -> Unit>>?
    var shouldStartDrain = false
    synchronized(lock) {
      if (isClosed) return
      if (trackListeners.isEmpty()) {
        if (!hasTrackListener && pendingTrackEvents.size < MAX_PENDING_TRACK_EVENTS) {
          pendingTrackEvents.addLast(event)
          recomputePendingMemoryLocked()
        }
        return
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
      return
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

    override fun constructor(configuration: RTCConfiguration): HybridPeerConnection {
      return HybridPeerConnection(configuration)
    }
  }
}
