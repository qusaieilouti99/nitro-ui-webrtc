package com.margelo.nitro.webrtc

import org.webrtc.AudioTrack as NativeAudioTrack
import org.webrtc.CryptoOptions
import org.webrtc.DataChannel as NativeDataChannel
import org.webrtc.IceCandidate as NativeIceCandidate
import org.webrtc.MediaConstraints
import org.webrtc.MediaStreamTrack as NativeMediaStreamTrack
import org.webrtc.PeerConnection as NativePeerConnection
import org.webrtc.RTCStats
import org.webrtc.RTCStatsReport as NativeRTCStatsReport
import org.webrtc.RtpParameters
import org.webrtc.RtpReceiver as NativeRtpReceiver
import org.webrtc.RtpSender as NativeRtpSender
import org.webrtc.RtpTransceiver as NativeRtpTransceiver
import org.webrtc.SessionDescription as NativeSessionDescription
import org.webrtc.VideoTrack as NativeVideoTrack
import java.lang.ref.WeakReference
import java.lang.reflect.Field
import java.lang.reflect.Method
import java.util.WeakHashMap

internal object WebRTCConverters {
  private val scalabilityModeField: Field? by lazy {
    try {
      RtpParameters.Encoding::class.java.getField("scalabilityMode")
    } catch (_: NoSuchFieldException) {
      null
    }
  }

  private val temporalLayerRegex = Regex("T(\\d+)")

  fun toNativeConfiguration(config: RTCConfiguration): NativePeerConnection.RTCConfiguration {
    val servers = config.iceServers?.map { server ->
      val builder = NativePeerConnection.IceServer.builder(server.urls.toList())
      server.username?.let { builder.setUsername(it) }
      server.credential?.let { builder.setPassword(it) }
      builder.createIceServer()
    } ?: emptyList()

    return NativePeerConnection.RTCConfiguration(servers).apply {
      sdpSemantics = NativePeerConnection.SdpSemantics.UNIFIED_PLAN

      config.iceTransportPolicy?.let { policy ->
        iceTransportsType = when (policy) {
          IceTransportPolicy.ALL -> NativePeerConnection.IceTransportsType.ALL
          IceTransportPolicy.RELAY -> NativePeerConnection.IceTransportsType.RELAY
        }
      }

      config.bundlePolicy?.let { bundle ->
        bundlePolicy = when (bundle) {
          BundlePolicy.BALANCED -> NativePeerConnection.BundlePolicy.BALANCED
          BundlePolicy.MAX_COMPAT -> NativePeerConnection.BundlePolicy.MAXCOMPAT
          BundlePolicy.MAX_BUNDLE -> NativePeerConnection.BundlePolicy.MAXBUNDLE
        }
      }

      config.rtcpMuxPolicy?.let { mux ->
        rtcpMuxPolicy = when (mux) {
          RtcpMuxPolicy.NEGOTIATE -> NativePeerConnection.RtcpMuxPolicy.NEGOTIATE
          RtcpMuxPolicy.REQUIRE -> NativePeerConnection.RtcpMuxPolicy.REQUIRE
        }
      }

      config.iceCandidatePoolSize?.let { pool ->
        iceCandidatePoolSize = pool.toInt().coerceAtLeast(0)
      }

      config.continualGatheringPolicy?.let { gathering ->
        continualGatheringPolicy = when (gathering) {
          ContinualGatheringPolicy.GATHER_ONCE ->
            NativePeerConnection.ContinualGatheringPolicy.GATHER_ONCE
          ContinualGatheringPolicy.GATHER_CONTINUALLY ->
            NativePeerConnection.ContinualGatheringPolicy.GATHER_CONTINUALLY
        }
      }

      if (config.requireFrameEncryption == true) {
        cryptoOptions = CryptoOptions.builder()
          .setEnableGcmCryptoSuites(true)
          .setEnableAes128Sha1_32CryptoCipher(false)
          .setEnableEncryptedRtpHeaderExtensions(false)
          .setRequireFrameEncryption(true)
          .createCryptoOptions()
      }
    }
  }

  fun toSdpType(type: NativeSessionDescription.Type): SdpType = when (type) {
    NativeSessionDescription.Type.OFFER -> SdpType.OFFER
    NativeSessionDescription.Type.PRANSWER -> SdpType.PRANSWER
    NativeSessionDescription.Type.ANSWER -> SdpType.ANSWER
    NativeSessionDescription.Type.ROLLBACK -> SdpType.ROLLBACK
  }

  fun toNativeSdpType(type: SdpType): NativeSessionDescription.Type = when (type) {
    SdpType.OFFER -> NativeSessionDescription.Type.OFFER
    SdpType.PRANSWER -> NativeSessionDescription.Type.PRANSWER
    SdpType.ANSWER -> NativeSessionDescription.Type.ANSWER
    SdpType.ROLLBACK -> NativeSessionDescription.Type.ROLLBACK
  }

  fun toSessionDescription(desc: NativeSessionDescription): SessionDescription {
    return SessionDescription(type = toSdpType(desc.type), sdp = desc.description)
  }

  fun toNativeSessionDescription(desc: SessionDescription): NativeSessionDescription {
    return NativeSessionDescription(toNativeSdpType(desc.type), desc.sdp)
  }

  fun toIceCandidate(candidate: NativeIceCandidate): IceCandidate {
    return IceCandidate(
      candidate = candidate.sdp,
      sdpMid = candidate.sdpMid,
      sdpMLineIndex = candidate.sdpMLineIndex.toDouble()
    )
  }

  fun toNativeIceCandidate(candidate: IceCandidate): NativeIceCandidate {
    return NativeIceCandidate(
      candidate.sdpMid ?: "",
      candidate.sdpMLineIndex?.toInt() ?: 0,
      candidate.candidate
    )
  }

  fun toPeerConnectionState(state: NativePeerConnection.PeerConnectionState): PeerConnectionState = when (state) {
    NativePeerConnection.PeerConnectionState.NEW -> PeerConnectionState.NEW
    NativePeerConnection.PeerConnectionState.CONNECTING -> PeerConnectionState.CONNECTING
    NativePeerConnection.PeerConnectionState.CONNECTED -> PeerConnectionState.CONNECTED
    NativePeerConnection.PeerConnectionState.DISCONNECTED -> PeerConnectionState.DISCONNECTED
    NativePeerConnection.PeerConnectionState.FAILED -> PeerConnectionState.FAILED
    NativePeerConnection.PeerConnectionState.CLOSED -> PeerConnectionState.CLOSED
  }

  fun toIceConnectionState(state: NativePeerConnection.IceConnectionState): IceConnectionState = when (state) {
    NativePeerConnection.IceConnectionState.NEW -> IceConnectionState.NEW
    NativePeerConnection.IceConnectionState.CHECKING -> IceConnectionState.CHECKING
    NativePeerConnection.IceConnectionState.CONNECTED -> IceConnectionState.CONNECTED
    NativePeerConnection.IceConnectionState.COMPLETED -> IceConnectionState.COMPLETED
    NativePeerConnection.IceConnectionState.FAILED -> IceConnectionState.FAILED
    NativePeerConnection.IceConnectionState.DISCONNECTED -> IceConnectionState.DISCONNECTED
    NativePeerConnection.IceConnectionState.CLOSED -> IceConnectionState.CLOSED
  }

  fun toIceGatheringState(state: NativePeerConnection.IceGatheringState): IceGatheringState = when (state) {
    NativePeerConnection.IceGatheringState.NEW -> IceGatheringState.NEW
    NativePeerConnection.IceGatheringState.GATHERING -> IceGatheringState.GATHERING
    NativePeerConnection.IceGatheringState.COMPLETE -> IceGatheringState.COMPLETE
  }

  fun toSignalingState(state: NativePeerConnection.SignalingState): SignalingState = when (state) {
    NativePeerConnection.SignalingState.STABLE -> SignalingState.STABLE
    NativePeerConnection.SignalingState.HAVE_LOCAL_OFFER -> SignalingState.HAVE_LOCAL_OFFER
    NativePeerConnection.SignalingState.HAVE_LOCAL_PRANSWER -> SignalingState.HAVE_LOCAL_PRANSWER
    NativePeerConnection.SignalingState.HAVE_REMOTE_OFFER -> SignalingState.HAVE_REMOTE_OFFER
    NativePeerConnection.SignalingState.HAVE_REMOTE_PRANSWER -> SignalingState.HAVE_REMOTE_PRANSWER
    NativePeerConnection.SignalingState.CLOSED -> SignalingState.CLOSED
  }

  fun toDataChannelState(state: NativeDataChannel.State): DataChannelState = when (state) {
    NativeDataChannel.State.CONNECTING -> DataChannelState.CONNECTING
    NativeDataChannel.State.OPEN -> DataChannelState.OPEN
    NativeDataChannel.State.CLOSING -> DataChannelState.CLOSING
    NativeDataChannel.State.CLOSED -> DataChannelState.CLOSED
  }

  fun toTransceiverDirection(direction: NativeRtpTransceiver.RtpTransceiverDirection): TransceiverDirection = when (direction) {
    NativeRtpTransceiver.RtpTransceiverDirection.SEND_RECV -> TransceiverDirection.SENDRECV
    NativeRtpTransceiver.RtpTransceiverDirection.SEND_ONLY -> TransceiverDirection.SENDONLY
    NativeRtpTransceiver.RtpTransceiverDirection.RECV_ONLY -> TransceiverDirection.RECVONLY
    NativeRtpTransceiver.RtpTransceiverDirection.INACTIVE -> TransceiverDirection.INACTIVE
    NativeRtpTransceiver.RtpTransceiverDirection.STOPPED -> TransceiverDirection.STOPPED
  }

  fun toNativeTransceiverDirection(direction: TransceiverDirection): NativeRtpTransceiver.RtpTransceiverDirection = when (direction) {
    TransceiverDirection.SENDRECV -> NativeRtpTransceiver.RtpTransceiverDirection.SEND_RECV
    TransceiverDirection.SENDONLY -> NativeRtpTransceiver.RtpTransceiverDirection.SEND_ONLY
    TransceiverDirection.RECVONLY -> NativeRtpTransceiver.RtpTransceiverDirection.RECV_ONLY
    TransceiverDirection.INACTIVE -> NativeRtpTransceiver.RtpTransceiverDirection.INACTIVE
    TransceiverDirection.STOPPED -> NativeRtpTransceiver.RtpTransceiverDirection.STOPPED
  }

  fun toMediaKind(mediaType: NativeMediaStreamTrack.MediaType): MediaKind = when (mediaType) {
    NativeMediaStreamTrack.MediaType.MEDIA_TYPE_VIDEO -> MediaKind.VIDEO
    else -> MediaKind.AUDIO
  }

  fun toNativeMediaType(kind: MediaKind): NativeMediaStreamTrack.MediaType = when (kind) {
    MediaKind.AUDIO -> NativeMediaStreamTrack.MediaType.MEDIA_TYPE_AUDIO
    MediaKind.VIDEO -> NativeMediaStreamTrack.MediaType.MEDIA_TYPE_VIDEO
  }

  fun toTrackReadyState(state: NativeMediaStreamTrack.State): TrackReadyState = when (state) {
    NativeMediaStreamTrack.State.LIVE -> TrackReadyState.LIVE
    NativeMediaStreamTrack.State.ENDED -> TrackReadyState.ENDED
  }

  fun toOfferConstraints(options: OfferOptions?): MediaConstraints {
    val constraints = MediaConstraints()
    options?.iceRestart?.let {
      constraints.mandatory.add(MediaConstraints.KeyValuePair("IceRestart", it.toString()))
    }
    options?.offerToReceiveAudio?.let {
      constraints.mandatory.add(MediaConstraints.KeyValuePair("OfferToReceiveAudio", it.toString()))
    }
    options?.offerToReceiveVideo?.let {
      constraints.mandatory.add(MediaConstraints.KeyValuePair("OfferToReceiveVideo", it.toString()))
    }
    options?.voiceActivityDetection?.let {
      constraints.mandatory.add(MediaConstraints.KeyValuePair("VoiceActivityDetection", it.toString()))
    }
    return constraints
  }

  fun toAnswerConstraints(options: AnswerOptions?): MediaConstraints {
    val constraints = MediaConstraints()
    options?.voiceActivityDetection?.let {
      constraints.mandatory.add(MediaConstraints.KeyValuePair("VoiceActivityDetection", it.toString()))
    }
    return constraints
  }

  fun getScalabilityMode(enc: RtpParameters.Encoding): String? {
    val field = scalabilityModeField
    if (field != null) {
      return try {
        field.get(enc) as? String
      } catch (_: Throwable) {
        enc.numTemporalLayers?.let { "L1T$it" }
      }
    }
    return enc.numTemporalLayers?.let { "L1T$it" }
  }

  fun setScalabilityMode(enc: RtpParameters.Encoding, mode: String) {
    val field = scalabilityModeField
    if (field != null) {
      try {
        field.set(enc, mode)
        return
      } catch (_: Throwable) {
      }
    }
    // Upstream Android RtpParameters.Encoding exposes numTemporalLayers when scalabilityMode is absent.
    val temporal = temporalLayerRegex.find(mode)?.groupValues?.getOrNull(1)?.toIntOrNull()
    if (temporal != null) {
      enc.numTemporalLayers = temporal
    }
  }

  fun toSendParameters(params: RtpParameters): RtpSendParameters {
    val encodings = params.encodings.map { enc ->
      RtpEncodingParameters(
        rid = enc.rid,
        active = enc.active,
        maxBitrateBps = enc.maxBitrateBps?.toDouble(),
        maxFramerate = enc.maxFramerate?.toDouble(),
        scaleResolutionDownBy = enc.scaleResolutionDownBy,
        scalabilityMode = getScalabilityMode(enc)
      )
    }.toTypedArray()

    val degradation = when (params.degradationPreference) {
      RtpParameters.DegradationPreference.MAINTAIN_FRAMERATE -> DegradationPreference.MAINTAIN_FRAMERATE
      RtpParameters.DegradationPreference.MAINTAIN_RESOLUTION -> DegradationPreference.MAINTAIN_RESOLUTION
      RtpParameters.DegradationPreference.BALANCED -> DegradationPreference.BALANCED
      else -> null
    }

    return RtpSendParameters(encodings = encodings, degradationPreference = degradation)
  }

  fun applySendParameters(input: RtpSendParameters, target: RtpParameters) {
    val existingByRid = target.encodings.mapNotNull { enc ->
      val rid = enc.rid ?: return@mapNotNull null
      rid to enc
    }.toMap()

    input.encodings.forEachIndexed { index, enc ->
      val nativeEnc = (enc.rid?.let { existingByRid[it] })
        ?: target.encodings.getOrNull(index)
      if (nativeEnc != null) {
        nativeEnc.active = enc.active
        nativeEnc.maxBitrateBps = enc.maxBitrateBps?.toInt()
        nativeEnc.maxFramerate = enc.maxFramerate?.toInt()
        nativeEnc.scaleResolutionDownBy = enc.scaleResolutionDownBy
        enc.scalabilityMode?.let { setScalabilityMode(nativeEnc, it) }
      }
    }

    input.degradationPreference?.let { pref ->
      target.degradationPreference = when (pref) {
        DegradationPreference.MAINTAIN_FRAMERATE -> RtpParameters.DegradationPreference.MAINTAIN_FRAMERATE
        DegradationPreference.MAINTAIN_RESOLUTION -> RtpParameters.DegradationPreference.MAINTAIN_RESOLUTION
        DegradationPreference.BALANCED -> RtpParameters.DegradationPreference.BALANCED
      }
    }
  }

  private val wrapperCacheLock = Any()
  private val objectWrapperCache = WeakHashMap<Any, WeakReference<Any>>()
  private val trackPtrCache = HashMap<Long, WeakReference<HybridMediaStreamTrackSpec>>()
  private val senderPtrCache = HashMap<Long, WeakReference<HybridRtpSender>>()
  private val receiverPtrCache = HashMap<Long, WeakReference<HybridRtpReceiver>>()
  private val transceiverPtrCache = HashMap<Long, WeakReference<HybridRtpTransceiver>>()

  private val nativeTrackMethod: Method? by lazy {
    try {
      NativeMediaStreamTrack::class.java
        .getDeclaredMethod("getNativeMediaStreamTrack")
        .apply { isAccessible = true }
    } catch (_: Throwable) {
      null
    }
  }

  private val nativeSenderMethod: Method? by lazy {
    try {
      NativeRtpSender::class.java
        .getDeclaredMethod("getNativeRtpSender")
        .apply { isAccessible = true }
    } catch (_: Throwable) {
      null
    }
  }

  private val nativeReceiverMethod: Method? by lazy {
    try {
      NativeRtpReceiver::class.java
        .getDeclaredMethod("getNativeRtpReceiver")
        .apply { isAccessible = true }
    } catch (_: Throwable) {
      null
    }
  }

  private val nativeTransceiverField: Field? by lazy {
    try {
      NativeRtpTransceiver::class.java
        .getDeclaredField("nativeRtpTransceiver")
        .apply { isAccessible = true }
    } catch (_: Throwable) {
      null
    }
  }

  private fun nativeTrackPtr(track: NativeMediaStreamTrack): Long {
    val method = nativeTrackMethod ?: return 0L
    return try {
      (method.invoke(track) as? Long) ?: 0L
    } catch (_: Throwable) {
      0L
    }
  }

  private fun nativeSenderPtr(sender: NativeRtpSender): Long {
    val method = nativeSenderMethod ?: return 0L
    return try {
      (method.invoke(sender) as? Long) ?: 0L
    } catch (_: Throwable) {
      0L
    }
  }

  private fun nativeReceiverPtr(receiver: NativeRtpReceiver): Long {
    val method = nativeReceiverMethod ?: return 0L
    return try {
      (method.invoke(receiver) as? Long) ?: 0L
    } catch (_: Throwable) {
      0L
    }
  }

  private fun nativeTransceiverPtr(transceiver: NativeRtpTransceiver): Long {
    val field = nativeTransceiverField ?: return 0L
    return try {
      field.getLong(transceiver)
    } catch (_: Throwable) {
      0L
    }
  }

  private fun <T> pruneMapIfLarge(map: HashMap<Long, WeakReference<T>>) {
    if (map.size < 64) return
    val iter = map.entries.iterator()
    while (iter.hasNext()) {
      if (iter.next().value.get() == null) {
        iter.remove()
      }
    }
  }

  fun toStatsReport(
    report: NativeRTCStatsReport,
    filterTrackId: String? = null,
  ): RTCStatsReport {
    val statsMap = report.statsMap
    val includedIds: Set<String>? = if (filterTrackId != null) {
      collectTrackStatIds(statsMap, filterTrackId)
    } else {
      null
    }

    val entriesList = ArrayList<RTCStatsEntry>(includedIds?.size ?: statsMap.size)
    for ((key, stat) in statsMap) {
      if (includedIds != null && !includedIds.contains(key)) {
        continue
      }
      val values = HashMap<String, StatsValue>(stat.members.size)
      for ((memberKey, rawVal) in stat.members) {
        values[memberKey] = when (rawVal) {
          is Boolean -> StatsValue.create(rawVal)
          is Number -> StatsValue.create(rawVal.toDouble())
          is String -> StatsValue.create(rawVal)
          else -> StatsValue.create(rawVal.toString())
        }
      }
      entriesList.add(
        RTCStatsEntry(
          id = key,
          type = stat.type,
          timestampMs = stat.timestampUs / 1000.0,
          values = values
        )
      )
    }

    return RTCStatsReport(
      timestampMs = report.timestampUs / 1000.0,
      entries = entriesList.toTypedArray()
    )
  }

  private fun collectTrackStatIds(
    statsMap: Map<String, RTCStats>,
    trackId: String,
  ): Set<String> {
    val seedIds = LinkedHashSet<String>()
    val matchingMediaSourceIds = HashSet<String>()

    for ((key, stat) in statsMap) {
      val members = stat.members
      val trackIdentifier = (members["trackIdentifier"] as? String)
        ?: (members["trackId"] as? String)
      if (trackIdentifier == trackId) {
        seedIds.add(key)
        if (stat.type == "media-source") {
          matchingMediaSourceIds.add(key)
        }
      }
    }

    if (matchingMediaSourceIds.isNotEmpty()) {
      for ((key, stat) in statsMap) {
        val mediaSourceId = stat.members["mediaSourceId"] as? String
        if (mediaSourceId != null && matchingMediaSourceIds.contains(mediaSourceId)) {
          seedIds.add(key)
        }
      }
    }

    val refFields = arrayOf(
      "mediaSourceId",
      "codecId",
      "transportId",
      "remoteId",
      "selectedCandidatePairId",
      "localCandidateId",
      "remoteCandidateId",
      "localCertificateId",
      "remoteCertificateId",
      "rtcpTransportStatsId",
    )

    val included = LinkedHashSet<String>(seedIds)
    val queue = ArrayDeque<String>(seedIds)
    while (queue.isNotEmpty()) {
      val currentId = queue.removeFirst()
      val stat = statsMap[currentId] ?: continue
      val members = stat.members
      for (field in refFields) {
        val refId = members[field] as? String
        if (refId != null && statsMap.containsKey(refId) && included.add(refId)) {
          queue.addLast(refId)
        }
      }
    }

    return included
  }

  fun registerCanonicalVideoTrack(track: HybridVideoTrack) {
    val nativeTrack = track.nativeVideoTrack
    val ptr = nativeTrackPtr(nativeTrack)
    synchronized(wrapperCacheLock) {
      objectWrapperCache[nativeTrack] = WeakReference(track)
      if (ptr != 0L) {
        pruneMapIfLarge(trackPtrCache)
        trackPtrCache[ptr] = WeakReference(track)
      }
    }
  }

  fun registerCanonicalAudioTrack(track: HybridAudioTrack) {
    val nativeTrack = track.nativeAudioTrack
    val ptr = nativeTrackPtr(nativeTrack)
    synchronized(wrapperCacheLock) {
      objectWrapperCache[nativeTrack] = WeakReference(track)
      if (ptr != 0L) {
        pruneMapIfLarge(trackPtrCache)
        trackPtrCache[ptr] = WeakReference(track)
      }
    }
  }

  fun cachedVideoTrack(nativeTrack: NativeVideoTrack): HybridVideoTrack? {
    val ptr = nativeTrackPtr(nativeTrack)
    val trackId = try { nativeTrack.id() } catch (_: Throwable) { null }
    synchronized(wrapperCacheLock) {
      (objectWrapperCache[nativeTrack]?.get() as? HybridVideoTrack)?.let { return it }
      if (ptr != 0L) {
        val byPtr = trackPtrCache[ptr]?.get() as? HybridVideoTrack
        if (byPtr != null && (trackId == null || byPtr.id == trackId)) {
          objectWrapperCache[nativeTrack] = WeakReference(byPtr)
          return byPtr
        }
      }
      return null
    }
  }

  fun getOrRegisterVideoTrack(
    nativeTrack: NativeVideoTrack,
    create: () -> HybridVideoTrack,
  ): HybridVideoTrack {
    val ptr = nativeTrackPtr(nativeTrack)
    val trackId = nativeTrack.id()
    synchronized(wrapperCacheLock) {
      (objectWrapperCache[nativeTrack]?.get() as? HybridVideoTrack)?.let { return it }
      if (ptr != 0L) {
        val byPtr = trackPtrCache[ptr]?.get() as? HybridVideoTrack
        if (byPtr != null && byPtr.id == trackId) {
          objectWrapperCache[nativeTrack] = WeakReference(byPtr)
          return byPtr
        }
      }
      val created = create()
      objectWrapperCache[nativeTrack] = WeakReference(created)
      if (ptr != 0L) {
        pruneMapIfLarge(trackPtrCache)
        trackPtrCache[ptr] = WeakReference(created)
      }
      return created
    }
  }

  fun wrapTrack(nativeTrack: NativeMediaStreamTrack): HybridMediaStreamTrackSpec {
    val ptr = nativeTrackPtr(nativeTrack)
    val trackId = nativeTrack.id()
    synchronized(wrapperCacheLock) {
      (objectWrapperCache[nativeTrack]?.get() as? HybridMediaStreamTrackSpec)?.let { return it }
      if (ptr != 0L) {
        val byPtr = trackPtrCache[ptr]?.get()
        if (byPtr != null && byPtr.id == trackId) {
          objectWrapperCache[nativeTrack] = WeakReference(byPtr)
          return byPtr
        }
      }
      val wrapped: HybridMediaStreamTrackSpec = when (nativeTrack) {
        is NativeVideoTrack -> HybridVideoTrack(nativeTrack)
        is NativeAudioTrack -> HybridAudioTrack(nativeTrack)
        else -> throw IllegalArgumentException("Unsupported WebRTC track type: ${nativeTrack.kind()}")
      }
      objectWrapperCache[nativeTrack] = WeakReference(wrapped)
      if (ptr != 0L) {
        pruneMapIfLarge(trackPtrCache)
        trackPtrCache[ptr] = WeakReference(wrapped)
      }
      return wrapped
    }
  }

  fun wrapSender(
    nativeSender: NativeRtpSender,
    peerConnection: NativePeerConnection?,
  ): HybridRtpSender {
    val ptr = nativeSenderPtr(nativeSender)
    val senderId = nativeSender.id()
    synchronized(wrapperCacheLock) {
      (objectWrapperCache[nativeSender]?.get() as? HybridRtpSender)?.let { return it }
      if (ptr != 0L) {
        val byPtr = senderPtrCache[ptr]?.get()
        if (byPtr != null && byPtr.id == senderId) {
          byPtr.updateNativeSender(nativeSender, peerConnection)
          objectWrapperCache[nativeSender] = WeakReference(byPtr)
          return byPtr
        }
      }
      val wrapped = HybridRtpSender(nativeSender, peerConnection)
      objectWrapperCache[nativeSender] = WeakReference(wrapped)
      if (ptr != 0L) {
        pruneMapIfLarge(senderPtrCache)
        senderPtrCache[ptr] = WeakReference(wrapped)
      }
      return wrapped
    }
  }

  fun wrapReceiver(
    nativeReceiver: NativeRtpReceiver,
    peerConnection: NativePeerConnection?,
  ): HybridRtpReceiver {
    val ptr = nativeReceiverPtr(nativeReceiver)
    val receiverId = nativeReceiver.id()
    synchronized(wrapperCacheLock) {
      (objectWrapperCache[nativeReceiver]?.get() as? HybridRtpReceiver)?.let { return it }
      if (ptr != 0L) {
        val byPtr = receiverPtrCache[ptr]?.get()
        if (byPtr != null && byPtr.id == receiverId) {
          byPtr.updateNativeReceiver(nativeReceiver, peerConnection)
          objectWrapperCache[nativeReceiver] = WeakReference(byPtr)
          return byPtr
        }
      }
      val wrapped = HybridRtpReceiver(nativeReceiver, peerConnection)
      objectWrapperCache[nativeReceiver] = WeakReference(wrapped)
      if (ptr != 0L) {
        pruneMapIfLarge(receiverPtrCache)
        receiverPtrCache[ptr] = WeakReference(wrapped)
      }
      return wrapped
    }
  }

  fun wrapTransceiver(
    nativeTransceiver: NativeRtpTransceiver,
    peerConnection: NativePeerConnection?,
  ): HybridRtpTransceiver {
    val ptr = nativeTransceiverPtr(nativeTransceiver)
    synchronized(wrapperCacheLock) {
      (objectWrapperCache[nativeTransceiver]?.get() as? HybridRtpTransceiver)?.let { return it }
      if (ptr != 0L) {
        val byPtr = transceiverPtrCache[ptr]?.get()
        if (byPtr != null) {
          byPtr.updateNativeTransceiver(nativeTransceiver, peerConnection)
          objectWrapperCache[nativeTransceiver] = WeakReference(byPtr)
          return byPtr
        }
      }
      val wrapped = HybridRtpTransceiver(nativeTransceiver, peerConnection)
      objectWrapperCache[nativeTransceiver] = WeakReference(wrapped)
      if (ptr != 0L) {
        pruneMapIfLarge(transceiverPtrCache)
        transceiverPtrCache[ptr] = WeakReference(wrapped)
      }
      return wrapped
    }
  }
}
