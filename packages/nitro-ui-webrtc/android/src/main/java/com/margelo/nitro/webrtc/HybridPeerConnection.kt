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

class HybridPeerConnection private constructor(
  configuration: RTCConfiguration,
) : HybridPeerConnectionSpec() {
  private val lock = Any()
  private var isClosed = false
  private val nativePeerConnection: NativePeerConnection

  @Volatile private var _connectionState: PeerConnectionState = PeerConnectionState.NEW
  @Volatile private var _iceConnectionState: IceConnectionState = IceConnectionState.NEW
  @Volatile private var _iceGatheringState: IceGatheringState = IceGatheringState.NEW
  @Volatile private var _signalingState: SignalingState = SignalingState.STABLE

  private var nextListenerId = 1L
  private var hasIceCandidateListener = false
  private val pendingIceCandidates = ArrayList<IceCandidate?>()
  private var hasTrackListener = false
  private val pendingTrackEvents = ArrayList<TrackEvent>()
  private var hasDataChannelListener = false
  private val pendingDataChannels = ArrayList<HybridDataChannelSpec>()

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
      object : NativePeerConnection.Observer {
        override fun onSignalingChange(newState: NativePeerConnection.SignalingState) {
          val mapped = WebRTCConverters.toSignalingState(newState)
          _signalingState = mapped
          val listeners = synchronized(lock) { signalingStateListeners.values.toList() }
          listeners.forEach { it.callAndForget(mapped) }
        }

        override fun onIceConnectionChange(newState: NativePeerConnection.IceConnectionState) {
          val mapped = WebRTCConverters.toIceConnectionState(newState)
          _iceConnectionState = mapped
          val listeners = synchronized(lock) { iceConnectionStateListeners.values.toList() }
          listeners.forEach { it.callAndForget(mapped) }
        }

        override fun onConnectionChange(newState: NativePeerConnection.PeerConnectionState) {
          val mapped = WebRTCConverters.toPeerConnectionState(newState)
          _connectionState = mapped
          val listeners = synchronized(lock) { connectionStateListeners.values.toList() }
          listeners.forEach { it.callAndForget(mapped) }
        }

        override fun onIceConnectionReceivingChange(receiving: Boolean) {}

        override fun onIceGatheringChange(newState: NativePeerConnection.IceGatheringState) {
          val mapped = WebRTCConverters.toIceGatheringState(newState)
          _iceGatheringState = mapped
          val listeners = synchronized(lock) { iceGatheringStateListeners.values.toList() }
          listeners.forEach { it.callAndForget(mapped) }
          if (mapped == IceGatheringState.COMPLETE) {
            emitIceCandidate(null)
          }
        }

        override fun onIceCandidate(candidate: NativeIceCandidate) {
          emitIceCandidate(WebRTCConverters.toIceCandidate(candidate))
        }

        override fun onIceCandidatesRemoved(candidates: Array<NativeIceCandidate>) {}

        override fun onAddStream(stream: NativeMediaStream) {}

        override fun onRemoveStream(stream: NativeMediaStream) {}

        override fun onDataChannel(dataChannel: NativeDataChannel) {
          val wrapped = HybridDataChannel(dataChannel)
          val listeners = synchronized(lock) {
            if (dataChannelListeners.isEmpty() && !hasDataChannelListener) {
              pendingDataChannels.add(wrapped)
              return
            }
            dataChannelListeners.values.toList()
          }
          listeners.forEach { it.callAndForget(wrapped) }
        }

        override fun onRenegotiationNeeded() {
          val listeners = synchronized(lock) { negotiationListeners.values.toList() }
          listeners.forEach { it.callAndForget() }
        }

        override fun onAddTrack(receiver: NativeRtpReceiver, mediaStreams: Array<NativeMediaStream>) {}

        override fun onTrack(transceiver: NativeRtpTransceiver) {
          val nativeTrack = transceiver.receiver.track() ?: return
          val event = TrackEvent(
            track = WebRTCConverters.wrapTrack(nativeTrack),
            receiver = HybridRtpReceiver(transceiver.receiver, nativePeerConnection),
            transceiver = HybridRtpTransceiver(transceiver, nativePeerConnection),
            streamIds = emptyArray()
          )
          val listeners = synchronized(lock) {
            if (trackListeners.isEmpty() && !hasTrackListener) {
              pendingTrackEvents.add(event)
              return
            }
            trackListeners.values.toList()
          }
          listeners.forEach { it.callAndForget(event) }
        }
      }
    ) ?: throw RuntimeException("Failed to create Chromium PeerConnection.")

    WebRTCEngine.adjustPeerConnections(1)
  }

  override val memorySize: Long
    get() = 16384L

  override val connectionState: PeerConnectionState
    get() = _connectionState

  override val iceConnectionState: IceConnectionState
    get() = _iceConnectionState

  override val iceGatheringState: IceGatheringState
    get() = _iceGatheringState

  override val signalingState: SignalingState
    get() = _signalingState

  override val localDescription: SessionDescription?
    get() = nativePeerConnection.localDescription?.let { WebRTCConverters.toSessionDescription(it) }

  override val remoteDescription: SessionDescription?
    get() = nativePeerConnection.remoteDescription?.let { WebRTCConverters.toSessionDescription(it) }

  override fun createOffer(options: OfferOptions?): Promise<SessionDescription> {
    val promise = Promise<SessionDescription>()
    nativePeerConnection.createOffer(object : SdpObserver {
      override fun onCreateSuccess(sdp: NativeSessionDescription) {
        promise.resolve(WebRTCConverters.toSessionDescription(sdp))
      }
      override fun onSetSuccess() {}
      override fun onCreateFailure(error: String?) {
        promise.reject(RuntimeException(error ?: "createOffer() failed"))
      }
      override fun onSetFailure(error: String?) {}
    }, WebRTCConverters.toOfferConstraints(options))
    return promise
  }

  override fun createAnswer(options: AnswerOptions?): Promise<SessionDescription> {
    val promise = Promise<SessionDescription>()
    nativePeerConnection.createAnswer(object : SdpObserver {
      override fun onCreateSuccess(sdp: NativeSessionDescription) {
        promise.resolve(WebRTCConverters.toSessionDescription(sdp))
      }
      override fun onSetSuccess() {}
      override fun onCreateFailure(error: String?) {
        promise.reject(RuntimeException(error ?: "createAnswer() failed"))
      }
      override fun onSetFailure(error: String?) {}
    }, WebRTCConverters.toAnswerConstraints(options))
    return promise
  }

  override fun setLocalDescription(description: SessionDescription?): Promise<Unit> {
    val promise = Promise<Unit>()
    val observer = object : SdpObserver {
      override fun onCreateSuccess(sdp: NativeSessionDescription?) {}
      override fun onSetSuccess() { promise.resolve(Unit) }
      override fun onCreateFailure(error: String?) {}
      override fun onSetFailure(error: String?) {
        promise.reject(RuntimeException(error ?: "setLocalDescription() failed"))
      }
    }
    if (description != null) {
      nativePeerConnection.setLocalDescription(observer, WebRTCConverters.toNativeSessionDescription(description))
    } else {
      nativePeerConnection.setLocalDescription(observer)
    }
    return promise
  }

  override fun setRemoteDescription(description: SessionDescription): Promise<Unit> {
    val promise = Promise<Unit>()
    nativePeerConnection.setRemoteDescription(object : SdpObserver {
      override fun onCreateSuccess(sdp: NativeSessionDescription?) {}
      override fun onSetSuccess() { promise.resolve(Unit) }
      override fun onCreateFailure(error: String?) {}
      override fun onSetFailure(error: String?) {
        promise.reject(RuntimeException(error ?: "setRemoteDescription() failed"))
      }
    }, WebRTCConverters.toNativeSessionDescription(description))
    return promise
  }

  override fun addIceCandidate(candidate: IceCandidate): Promise<Unit> {
    val promise = Promise<Unit>()
    nativePeerConnection.addIceCandidate(
      WebRTCConverters.toNativeIceCandidate(candidate),
      object : AddIceObserver {
        override fun onAddSuccess() { promise.resolve(Unit) }
        override fun onAddFailure(error: String?) {
          promise.reject(RuntimeException(error ?: "addIceCandidate() failed"))
        }
      }
    )
    return promise
  }

  override fun restartIce() {
    nativePeerConnection.restartIce()
  }

  override fun getStats(track: HybridMediaStreamTrackSpec?): Promise<RTCStatsReport> {
    val promise = Promise<RTCStatsReport>()
    nativePeerConnection.getStats { report ->
      promise.resolve(WebRTCConverters.toStatsReport(report))
    }
    return promise
  }

  override fun addTrack(track: HybridMediaStreamTrackSpec, streamIds: Array<String>?): HybridRtpSenderSpec {
    val nativeTrack = when (track) {
      is HybridVideoTrack -> track.nativeVideoTrack
      is HybridAudioTrack -> track.nativeAudioTrack
      else -> throw IllegalArgumentException("Unsupported MediaStreamTrack passed to addTrack().")
    }
    val sender = nativePeerConnection.addTrack(nativeTrack, streamIds?.toList() ?: emptyList())
      ?: throw RuntimeException("addTrack() returned null RtpSender.")
    return HybridRtpSender(sender, nativePeerConnection)
  }

  override fun removeTrack(sender: HybridRtpSenderSpec) {
    val hybridSender = sender as? HybridRtpSender
      ?: throw IllegalArgumentException("Invalid RtpSender passed to removeTrack().")
    nativePeerConnection.removeTrack(hybridSender.nativeSender)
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

    return HybridRtpTransceiver(transceiver, nativePeerConnection)
  }

  override fun getSenders(): Array<HybridRtpSenderSpec> {
    return nativePeerConnection.senders.map { HybridRtpSender(it, nativePeerConnection) }.toTypedArray()
  }

  override fun getReceivers(): Array<HybridRtpReceiverSpec> {
    return nativePeerConnection.receivers.map { HybridRtpReceiver(it, nativePeerConnection) }.toTypedArray()
  }

  override fun getTransceivers(): Array<HybridRtpTransceiverSpec> {
    return nativePeerConnection.transceivers.map { HybridRtpTransceiver(it, nativePeerConnection) }.toTypedArray()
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
    val channel = nativePeerConnection.createDataChannel(label, config)
      ?: throw RuntimeException("Failed to create DataChannel '$label'.")
    return HybridDataChannel(channel)
  }

  override fun addOnIceCandidateListener(listener: Callback<(IceCandidate?) -> Unit>): ListenerSubscription {
    val buffered: List<IceCandidate?>
    val id: Long
    synchronized(lock) {
      id = nextListenerId++
      iceCandidateListeners[id] = listener
      hasIceCandidateListener = true
      buffered = pendingIceCandidates.toList()
      pendingIceCandidates.clear()
    }
    buffered.forEach { listener.callAndForget(it) }
    return ListenerSubscription(Callback.native {
      synchronized(lock) { iceCandidateListeners.remove(id) }
    })
  }

  override fun addOnTrackListener(listener: Callback<(TrackEvent) -> Unit>): ListenerSubscription {
    val buffered: List<TrackEvent>
    val id: Long
    synchronized(lock) {
      id = nextListenerId++
      trackListeners[id] = listener
      hasTrackListener = true
      buffered = pendingTrackEvents.toList()
      pendingTrackEvents.clear()
    }
    buffered.forEach { listener.callAndForget(it) }
    return ListenerSubscription(Callback.native {
      synchronized(lock) { trackListeners.remove(id) }
    })
  }

  override fun addOnDataChannelListener(listener: Callback<(HybridDataChannelSpec) -> Unit>): ListenerSubscription {
    val buffered: List<HybridDataChannelSpec>
    val id: Long
    synchronized(lock) {
      id = nextListenerId++
      dataChannelListeners[id] = listener
      hasDataChannelListener = true
      buffered = pendingDataChannels.toList()
      pendingDataChannels.clear()
    }
    buffered.forEach { listener.callAndForget(it) }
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
      pendingIceCandidates.clear()
      pendingTrackEvents.clear()
      pendingDataChannels.clear()
      iceCandidateListeners.clear()
      trackListeners.clear()
      dataChannelListeners.clear()
      negotiationListeners.clear()
      connectionStateListeners.clear()
      iceConnectionStateListeners.clear()
      iceGatheringStateListeners.clear()
      signalingStateListeners.clear()
    }
    nativePeerConnection.close()
    if (shouldDecrement) {
      WebRTCEngine.adjustPeerConnections(-1)
    }
  }

  private fun emitIceCandidate(candidate: IceCandidate?) {
    val listeners = synchronized(lock) {
      if (iceCandidateListeners.isEmpty() && !hasIceCandidateListener) {
        if (pendingIceCandidates.size < 128) {
          pendingIceCandidates.add(candidate)
        }
        return
      }
      iceCandidateListeners.values.toList()
    }
    listeners.forEach { it.callAndForget(candidate) }
  }

  companion object : HybridPeerConnectionSpec.Companion {
    override fun constructor(configuration: RTCConfiguration): HybridPeerConnection {
      return HybridPeerConnection(configuration)
    }
  }
}
