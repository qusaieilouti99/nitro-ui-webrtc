import { describe, expect, mock, test } from 'bun:test'
import type {
  DataChannel as NativeDataChannel,
  DataChannelState,
  IceCandidate,
  MediaKind,
  MediaStreamTrack as NativeMediaStreamTrack,
  PeerConnection as NativePeerConnection,
  RTCConfiguration,
  RtpCodecCapability,
  RtpReceiver as NativeRtpReceiver,
  RtpSendParameters,
  RtpSender as NativeRtpSender,
  RtpTransceiver as NativeRtpTransceiver,
  RtpTransceiverInit,
  SessionDescription,
  SignalingState,
  TrackEvent,
  UserMediaConstraints,
  VideoConstraints,
  VideoTrack as NativeVideoTrack,
  VideoTrackSettings,
} from 'nitro-ui-webrtc'

const MOCK_VIDEO_CODECS: RtpCodecCapability[] = [
  { mimeType: 'video/AV1', clockRate: 90000 },
  { mimeType: 'video/H264', clockRate: 90000, sdpFmtpLine: 'profile-level-id=42e01f' },
  { mimeType: 'video/rtx', clockRate: 90000 },
]

const MOCK_AUDIO_CODECS: RtpCodecCapability[] = [
  { mimeType: 'audio/opus', clockRate: 48000, channels: 2 },
]

let lastGetUserMediaConstraints: UserMediaConstraints | undefined = undefined

function createMockNativeTrack(
  id: string,
  kind: MediaKind,
  opts?: {
    settings?: VideoTrackSettings
    onApplyConstraints?: (constraints: VideoConstraints) => void
  }
): NativeMediaStreamTrack & {
  emitEnded: () => void
  emitMute: (muted: boolean) => void
  stopped: boolean
} {
  const endedListeners = new Set<() => void>()
  const muteListeners = new Set<(muted: boolean) => void>()
  const track: Record<string, unknown> = {
    id,
    kind,
    label: `${kind}-${id}`,
    muted: false,
    readyState: 'live',
    enabled: true,
    stopped: false,
    stop() {
      track.stopped = true
      track.readyState = 'ended'
    },
    addOnEndedListener(fn: () => void) {
      endedListeners.add(fn)
      return { remove: () => endedListeners.delete(fn) }
    },
    addOnMuteChangeListener(fn: (muted: boolean) => void) {
      muteListeners.add(fn)
      return { remove: () => muteListeners.delete(fn) }
    },
    emitEnded() {
      track.readyState = 'ended'
      for (const fn of Array.from(endedListeners)) fn()
    },
    emitMute(muted: boolean) {
      track.muted = muted
      for (const fn of Array.from(muteListeners)) fn(muted)
    },
  }
  if (kind === 'video' && opts?.settings !== undefined) {
    track.isLocal = true
    track.getSettings = () => opts.settings
    track.applyConstraints = async (c: VideoConstraints) => {
      opts.onApplyConstraints?.(c)
    }
  }
  return track as unknown as NativeMediaStreamTrack & {
    emitEnded: () => void
    emitMute: (muted: boolean) => void
    stopped: boolean
  }
}

const mockRtpTransceiverStatic: {
  getCapabilities(kind: MediaKind): RtpCodecCapability[]
  getSenderCapabilities?: (kind: MediaKind) => RtpCodecCapability[]
  getReceiverCapabilities?: (kind: MediaKind) => RtpCodecCapability[]
} = {
  getCapabilities(kind: MediaKind): RtpCodecCapability[] {
    return kind === 'video' ? [...MOCK_VIDEO_CODECS] : [...MOCK_AUDIO_CODECS]
  },
}

const mockMediaDevicesStatic = {
  async getUserMedia(constraints: UserMediaConstraints) {
    lastGetUserMediaConstraints = constraints
    return {
      audioTrack: constraints.enableAudio ? createMockNativeTrack('gum-audio', 'audio') : undefined,
      videoTrack: constraints.enableVideo ? createMockNativeTrack('gum-video', 'video') : undefined,
    }
  },
  async enumerateDevices() {
    return []
  },
}

class MockNativePeerConnectionClass {}

mock.module('nitro-ui-webrtc', () => ({
  PeerConnection: MockNativePeerConnectionClass,
  RtpTransceiver: mockRtpTransceiverStatic,
  MediaDevices: mockMediaDevicesStatic,
}))

const {
  CompatEventTarget,
  CompatRTCRtpReceiver,
  CompatRTCRtpSender,
  CompatRTCRtpTransceiver,
  MediaStream,
  MediaStreamTrack,
  RTCDataChannel,
  RTCIceCandidate,
  RTCPeerConnection,
  RTCSessionDescription,
  mediaDevices,
  normalizeMediaStreamConstraints,
  registerWebRTCGlobals,
} = await import('../src/index')

import type { CompatEvent, RTCDataChannelEvent, RTCPeerConnectionIceEvent, RTCTrackEvent } from '../src/index'

function createMockNativeSender(
  id: string,
  track?: NativeMediaStreamTrack
): NativeRtpSender & { lastSetParameters?: RtpSendParameters } {
  let currentTrack = track
  let params: RtpSendParameters = {
    encodings: [
      { rid: 'q', active: true, maxBitrateBps: 150_000, scaleResolutionDownBy: 4 },
      { rid: 'f', active: true, maxBitrateBps: 1_500_000, scaleResolutionDownBy: 1 },
    ],
    degradationPreference: 'balanced',
  }
  const sender = {
    id,
    get track() {
      return currentTrack
    },
    supportsNativeFrameEncryption: true,
    lastSetParameters: undefined as RtpSendParameters | undefined,
    async replaceTrack(next?: NativeMediaStreamTrack) {
      currentTrack = next
    },
    getParameters(): RtpSendParameters {
      return params
    },
    async setParameters(next: RtpSendParameters) {
      sender.lastSetParameters = next
      params = next
    },
    async getStats() {
      return { timestampMs: 1000, entries: [] }
    },
    setNativeFrameEncryptor() {},
  }
  return sender as unknown as NativeRtpSender & { lastSetParameters?: RtpSendParameters }
}

function createMockNativeReceiver(id: string, track: NativeMediaStreamTrack): NativeRtpReceiver {
  return {
    id,
    track,
    supportsNativeFrameDecryption: true,
    async getStats() {
      return { timestampMs: 1000, entries: [] }
    },
    setNativeFrameDecryptor() {},
  } as unknown as NativeRtpReceiver
}

function createMockNativeTransceiver(
  mid: string | undefined,
  mediaType: MediaKind,
  sender: NativeRtpSender,
  receiver: NativeRtpReceiver
): NativeRtpTransceiver & { codecPrefs?: RtpCodecCapability[]; stopped: boolean } {
  const tx = {
    mid,
    mediaType,
    direction: 'sendrecv' as const,
    currentDirection: 'sendrecv' as const,
    sender,
    receiver,
    codecPrefs: undefined as RtpCodecCapability[] | undefined,
    stopped: false,
    setCodecPreferences(codecs: RtpCodecCapability[]) {
      tx.codecPrefs = codecs
    },
    stop() {
      tx.stopped = true
      ;(tx as { direction: string }).direction = 'stopped'
      ;(tx as { currentDirection: string }).currentDirection = 'stopped'
    },
  }
  return tx as unknown as NativeRtpTransceiver & {
    codecPrefs?: RtpCodecCapability[]
    stopped: boolean
  }
}

function createMockNativeDataChannel(opts?: {
  initialState?: DataChannelState
  silentClose?: boolean
  sendTextResult?: boolean
  sendBinaryResult?: boolean
}) {
  const textListeners = new Set<(text: string) => void>()
  const binaryListeners = new Set<(data: ArrayBuffer) => void>()
  const stateListeners = new Set<(state: DataChannelState) => void>()
  const allRegisteredStateListeners: Array<(state: DataChannelState) => void> = []
  const pendingTexts: string[] = []
  const pendingBinaries: ArrayBuffer[] = []
  let hasEverAttachedText = false
  let hasEverAttachedBinary = false
  let state: DataChannelState = opts?.initialState ?? 'open'
  let textSubscribeCalls = 0
  let binarySubscribeCalls = 0
  let removedStateListener = false
  let removedTextListener = false
  let removedBinaryListener = false
  const sentTexts: string[] = []
  const sentBinaries: ArrayBuffer[] = []

  const nativeChannel = {
    id: 7,
    label: 'oai-events',
    subprotocol: 'json',
    ordered: true,
    get readyState() {
      return state
    },
    bufferedAmount: 0,
    bufferedAmountLowThreshold: 0,
    sendText(text: string) {
      sentTexts.push(text)
      return opts?.sendTextResult ?? true
    },
    sendBinary(buf: ArrayBuffer) {
      sentBinaries.push(buf)
      return opts?.sendBinaryResult ?? true
    },
    addOnTextMessageListener(fn: (text: string) => void) {
      textSubscribeCalls += 1
      hasEverAttachedText = true
      textListeners.add(fn)
      while (pendingTexts.length > 0) {
        const next = pendingTexts.shift()!
        for (const cb of Array.from(textListeners)) cb(next)
      }
      return {
        remove() {
          removedTextListener = true
          textListeners.delete(fn)
        },
      }
    },
    addOnBinaryMessageListener(fn: (data: ArrayBuffer) => void) {
      binarySubscribeCalls += 1
      hasEverAttachedBinary = true
      binaryListeners.add(fn)
      while (pendingBinaries.length > 0) {
        const next = pendingBinaries.shift()!
        for (const cb of Array.from(binaryListeners)) cb(next)
      }
      return {
        remove() {
          removedBinaryListener = true
          binaryListeners.delete(fn)
        },
      }
    },
    addOnStateChangeListener(fn: (s: DataChannelState) => void) {
      stateListeners.add(fn)
      allRegisteredStateListeners.push(fn)
      return {
        remove() {
          removedStateListener = true
          stateListeners.delete(fn)
        },
      }
    },
    addOnBufferedAmountLowListener() {
      return { remove() {} }
    },
    close() {
      if (opts?.silentClose) {
        // Simulates real iOS/Android HybridDataChannel.close(): clears listeners without firing them
        state = 'closed'
        textListeners.clear()
        binaryListeners.clear()
        stateListeners.clear()
        return
      }
      state = 'closing'
      for (const fn of Array.from(stateListeners)) fn('closing')
      state = 'closed'
      for (const fn of Array.from(stateListeners)) fn('closed')
    },
  } as unknown as NativeDataChannel

  return {
    nativeChannel,
    sentTexts,
    sentBinaries,
    get textSubscribeCalls() {
      return textSubscribeCalls
    },
    get binarySubscribeCalls() {
      return binarySubscribeCalls
    },
    get removedStateListener() {
      return removedStateListener
    },
    get removedTextListener() {
      return removedTextListener
    },
    get removedBinaryListener() {
      return removedBinaryListener
    },
    deliverText(text: string) {
      if (textListeners.size === 0 && !hasEverAttachedText) {
        pendingTexts.push(text)
        return
      }
      for (const fn of Array.from(textListeners)) fn(text)
    },
    deliverBinary(data: ArrayBuffer) {
      if (binaryListeners.size === 0 && !hasEverAttachedBinary) {
        pendingBinaries.push(data)
        return
      }
      for (const fn of Array.from(binaryListeners)) fn(data)
    },
    emitState(nextState: DataChannelState) {
      state = nextState
      for (const fn of Array.from(stateListeners)) fn(nextState)
    },
    emitStaleState(nextState: DataChannelState) {
      // Simulates an already-queued native callback firing after remove() / close()
      for (const fn of [...allRegisteredStateListeners]) fn(nextState)
    },
  }
}

function createMockNativePeerConnection(opts?: { supportSetConfiguration?: boolean }) {
  const iceListeners = new Set<(candidate?: IceCandidate) => void>()
  const trackListeners = new Set<(ev: TrackEvent) => void>()
  const dataChannelListeners = new Set<(ch: NativeDataChannel) => void>()

  const pendingIce: Array<IceCandidate | undefined> = []
  const pendingTracks: TrackEvent[] = []
  const pendingDataChannels: NativeDataChannel[] = []
  let hasIceListener = false
  let hasTrackListener = false
  let hasDataChannelListener = false

  let iceSubscribeCalls = 0
  let trackSubscribeCalls = 0
  let dataChannelSubscribeCalls = 0

  const addedCandidates: IceCandidate[] = []
  const setConfigCalls: RTCConfiguration[] = []
  const transceiverCalls: Array<{
    target: NativeMediaStreamTrack | MediaKind
    options?: RtpTransceiverInit
  }> = []
  const senders: NativeRtpSender[] = []
  const receivers: NativeRtpReceiver[] = []
  const transceivers: NativeRtpTransceiver[] = []

  let signalingState: SignalingState = 'stable'
  let localDesc: SessionDescription | undefined = undefined
  let remoteDesc: SessionDescription | undefined = undefined

  const pc: Record<string, unknown> = {
    connectionState: 'new' as const,
    iceConnectionState: 'new' as const,
    iceGatheringState: 'new' as const,
    get signalingState() {
      return signalingState
    },
    get localDescription() {
      return localDesc
    },
    get remoteDescription() {
      return remoteDesc
    },
    async createOffer() {
      return { type: 'offer' as const, sdp: 'v=0\r\na=ice-options:trickle\r\n' }
    },
    async createAnswer() {
      return { type: 'answer' as const, sdp: 'v=0\r\na=ice-options:trickle\r\n' }
    },
    async setLocalDescription(desc?: SessionDescription) {
      localDesc = desc
      if (desc?.type === 'offer') signalingState = 'have-local-offer'
      else if (desc?.type === 'answer' || desc?.type === 'rollback') signalingState = 'stable'
    },
    async setRemoteDescription(desc: SessionDescription) {
      remoteDesc = desc
      if (desc.type === 'offer') signalingState = 'have-remote-offer'
      else if (desc.type === 'answer' || desc.type === 'rollback') signalingState = 'stable'
    },
    async addIceCandidate(candidate: IceCandidate) {
      addedCandidates.push(candidate)
    },
    restartIce() {},
    async getStats() {
      return { timestampMs: 1000, entries: [] }
    },
    addTrack(track: NativeMediaStreamTrack) {
      const sender = createMockNativeSender(`sender-${senders.length + 1}`, track)
      senders.push(sender)
      return sender
    },
    removeTrack() {},
    addTransceiver(target: NativeMediaStreamTrack | MediaKind, options?: RtpTransceiverInit) {
      transceiverCalls.push({ target, options })
      const kind: MediaKind = typeof target === 'string' ? target : target.kind
      const sender = createMockNativeSender(
        `tx-sender-${transceivers.length + 1}`,
        typeof target === 'string' ? undefined : target
      )
      const receiver = createMockNativeReceiver(
        `tx-receiver-${transceivers.length + 1}`,
        createMockNativeTrack(`rx-${transceivers.length + 1}`, kind)
      )
      const tx = createMockNativeTransceiver(`${transceivers.length}`, kind, sender, receiver)
      senders.push(sender)
      receivers.push(receiver)
      transceivers.push(tx)
      return tx
    },
    getSenders: () => [...senders],
    getReceivers: () => [...receivers],
    getTransceivers: () => [...transceivers],
    createDataChannel() {
      throw new Error('not needed')
    },
    addOnIceCandidateListener: (fn: (candidate?: IceCandidate) => void) => {
      iceSubscribeCalls += 1
      hasIceListener = true
      iceListeners.add(fn)
      while (pendingIce.length > 0) {
        const next = pendingIce.shift()
        for (const cb of Array.from(iceListeners)) cb(next)
      }
      return { remove: () => iceListeners.delete(fn) }
    },
    addOnTrackListener: (fn: (ev: TrackEvent) => void) => {
      trackSubscribeCalls += 1
      hasTrackListener = true
      trackListeners.add(fn)
      while (pendingTracks.length > 0) {
        const next = pendingTracks.shift()!
        for (const cb of Array.from(trackListeners)) cb(next)
      }
      return { remove: () => trackListeners.delete(fn) }
    },
    addOnDataChannelListener: (fn: (ch: NativeDataChannel) => void) => {
      dataChannelSubscribeCalls += 1
      hasDataChannelListener = true
      dataChannelListeners.add(fn)
      while (pendingDataChannels.length > 0) {
        const next = pendingDataChannels.shift()!
        for (const cb of Array.from(dataChannelListeners)) cb(next)
      }
      return { remove: () => dataChannelListeners.delete(fn) }
    },
    addOnNegotiationNeededListener: () => ({ remove() {} }),
    addOnConnectionStateChangeListener: () => ({ remove() {} }),
    addOnIceConnectionStateChangeListener: () => ({ remove() {} }),
    addOnIceGatheringStateChangeListener: () => ({ remove() {} }),
    addOnSignalingStateChangeListener: () => ({ remove() {} }),
    close() {},
  }

  if (opts?.supportSetConfiguration) {
    pc.setConfiguration = (cfg: RTCConfiguration) => {
      setConfigCalls.push(cfg)
    }
  }

  return {
    nativePc: pc as unknown as NativePeerConnection,
    addedCandidates,
    setConfigCalls,
    transceiverCalls,
    get iceSubscribeCalls() {
      return iceSubscribeCalls
    },
    get trackSubscribeCalls() {
      return trackSubscribeCalls
    },
    get dataChannelSubscribeCalls() {
      return dataChannelSubscribeCalls
    },
    emitIceCandidate(candidate?: IceCandidate) {
      if (iceListeners.size === 0 && !hasIceListener) {
        pendingIce.push(candidate)
        return
      }
      for (const fn of Array.from(iceListeners)) fn(candidate)
    },
    emitTrack(ev: TrackEvent) {
      if (trackListeners.size === 0 && !hasTrackListener) {
        pendingTracks.push(ev)
        return
      }
      for (const fn of Array.from(trackListeners)) fn(ev)
    },
    emitDataChannel(ch: NativeDataChannel) {
      if (dataChannelListeners.size === 0 && !hasDataChannelListener) {
        pendingDataChannels.push(ch)
        return
      }
      for (const fn of Array.from(dataChannelListeners)) fn(ch)
    },
  }
}

describe('nitro-ui-webrtc-web-compat primitives', () => {
  test('CompatEventTarget supports once, handleEvent objects, event.target, and frozen events', () => {
    const target = new CompatEventTarget()
    const seen: string[] = []
    let observedTarget: unknown = null
    let observedCurrentTarget: unknown = null

    const onPing = (event: CompatEvent) => {
      seen.push(`fn:${event.type}`)
      observedTarget = event.target
      observedCurrentTarget = event.currentTarget
    }
    const listenerObj = {
      handleEvent(event: CompatEvent) {
        seen.push(`obj:${event.type}`)
      },
    }

    target.addEventListener('ping', onPing, { once: true })
    target.addEventListener('ping', listenerObj)

    target.dispatchEvent({ type: 'ping' })
    target.dispatchEvent({ type: 'ping' })
    target.removeEventListener('ping', listenerObj)
    target.dispatchEvent({ type: 'ping' })

    expect(seen).toEqual(['fn:ping', 'obj:ping', 'obj:ping'])
    expect(observedTarget).toBe(target)
    expect(observedCurrentTarget).toBe(target)

    // Frozen events must dispatch cleanly without throwing TypeError
    const frozen = Object.freeze({ type: 'frozen-ping' })
    let frozenCalled = false
    target.addEventListener('frozen-ping', () => {
      frozenCalled = true
    })
    expect(() => target.dispatchEvent(frozen)).not.toThrow()
    expect(frozenCalled).toBe(true)
  })

  test('RTCSessionDescription preserves type and SDP through toJSON()', () => {
    const desc = new RTCSessionDescription({ type: 'offer', sdp: 'v=0\r\n' })
    expect(desc.type).toBe('offer')
    expect(desc.sdp).toBe('v=0\r\n')
    expect(desc.toJSON()).toEqual({ type: 'offer', sdp: 'v=0\r\n' })
  })

  test('RTCIceCandidate normalizes missing fields to null and round-trips toJSON()', () => {
    const candidate = new RTCIceCandidate({ candidate: 'candidate:1 1 udp 1 127.0.0.1 9 typ host' })
    expect(candidate.sdpMid).toBeNull()
    expect(candidate.sdpMLineIndex).toBeNull()
    expect(candidate.toJSON()).toEqual({
      candidate: 'candidate:1 1 udp 1 127.0.0.1 9 typ host',
      sdpMid: undefined,
      sdpMLineIndex: undefined,
    })
  })

  test('MediaStream extends EventTarget, emits addtrack/removetrack, and supports clone()', () => {
    const nativeVideo = createMockNativeTrack('v1', 'video')
    const nativeAudio = createMockNativeTrack('a1', 'audio')
    const video = new MediaStreamTrack(nativeVideo)
    const audio = new MediaStreamTrack(nativeAudio)
    video.contentHint = 'motion'

    const stream = new MediaStream([video], 'test-stream')
    expect(stream instanceof CompatEventTarget).toBe(true)
    expect(stream.id).toBe('test-stream')
    expect(stream.active).toBe(true)

    const added: string[] = []
    const removed: string[] = []
    stream.onaddtrack = (ev) => added.push(ev.track.id)
    stream.addEventListener('removetrack', (ev) =>
      removed.push((ev as unknown as { track: InstanceType<typeof MediaStreamTrack> }).track.id)
    )

    stream.addTrack(audio)
    expect(added).toEqual(['a1'])
    expect(stream.getAudioTracks().length).toBe(1)
    expect(stream.getVideoTracks().length).toBe(1)
    expect(stream.getTrackById('v1')).toBe(video)

    const cloned = stream.clone()
    expect(cloned.id).not.toBe(stream.id)
    expect(cloned.getTracks().length).toBe(2)
    expect(cloned.getVideoTracks()[0]).not.toBe(video)
    expect(cloned.getVideoTracks()[0].id).toBe('v1')
    expect(cloned.getVideoTracks()[0].contentHint).toBe('motion')

    stream.removeTrack(video)
    expect(removed).toEqual(['v1'])
    expect(stream.getTracks().length).toBe(1)
  })

  test('MediaStreamTrack delegates getSettings()/applyConstraints(), exposes defaults, and supports clone()', async () => {
    let applied: VideoConstraints | undefined
    const nativeVideo = createMockNativeTrack('vid-1', 'video', {
      settings: {
        width: 1920,
        height: 1080,
        fps: 60,
        facing: 'front',
        deviceId: 'cam-front',
        zoom: 1,
        minZoom: 1,
        maxZoom: 5,
        hasTorch: false,
        torchEnabled: false,
      },
      onApplyConstraints: (c) => {
        applied = c
      },
    }) as unknown as NativeVideoTrack

    const videoTrack = new MediaStreamTrack(nativeVideo)
    expect(videoTrack.getSettings()).toEqual({
      width: 1920,
      height: 1080,
      frameRate: 60,
      aspectRatio: 1920 / 1080,
      facingMode: 'user',
      deviceId: 'cam-front',
    })

    await videoTrack.applyConstraints({
      width: { ideal: 1280 },
      height: { exact: 720 },
      frameRate: { max: 30 },
      facingMode: { exact: 'environment' },
    })
    expect(applied as VideoConstraints | undefined).toEqual({
      width: 1280,
      height: 720,
      fps: 30,
      facing: 'back',
    })
    expect(videoTrack.getConstraints().width).toEqual({ ideal: 1280 })
    expect(videoTrack.getCapabilities().facingMode).toEqual(['user', 'environment'])

    videoTrack.contentHint = 'detail'
    const clonedVideo = videoTrack.clone()
    expect(clonedVideo).not.toBe(videoTrack)
    expect(clonedVideo.contentHint).toBe('detail')
    expect(clonedVideo.getConstraints()).toEqual(videoTrack.getConstraints())

    // Audio defaults when native track is audio
    const audioTrack = new MediaStreamTrack(createMockNativeTrack('aud-1', 'audio'))
    expect(audioTrack.getSettings()).toEqual({
      echoCancellation: true,
      noiseSuppression: true,
      autoGainControl: true,
      sampleRate: 48000,
      channelCount: 1,
    })
    expect(audioTrack.getCapabilities().sampleRate).toEqual({ min: 8000, max: 48000 })
  })

  test('RTCDataChannel.close() calls native close first so onclose and "close" event fire once', () => {
    const mockDc = createMockNativeDataChannel({ silentClose: false })
    const dc = new RTCDataChannel(mockDc.nativeChannel, {
      maxPacketLifeTime: 500,
      maxRetransmits: undefined,
      negotiated: true,
    })

    expect(dc.maxPacketLifeTime).toBe(500)
    expect(dc.maxRetransmits).toBeNull()
    expect(dc.negotiated).toBe(true)

    const events: string[] = []
    dc.onclosing = (e) => events.push(`onclosing:${e.target === dc}`)
    dc.onclose = (e) => events.push(`onclose:${e.target === dc}`)
    dc.addEventListener('close', (e) => events.push(`listener:${e.type}`))

    dc.close()
    // Calling close() a second time must never double-fire
    dc.close()

    expect(events).toEqual(['onclosing:true', 'onclose:true', 'listener:close'])
    expect(mockDc.removedStateListener).toBe(true)
  })

  test('RTCDataChannel.close() fires onclose and "close" exactly once even when native close() clears listeners silently', () => {
    const mockDc = createMockNativeDataChannel({ silentClose: true })
    const dc = new RTCDataChannel(mockDc.nativeChannel)

    const events: string[] = []
    dc.onclose = (e) => events.push(`onclose:${e.target === dc}`)
    dc.addEventListener('close', (e) => events.push(`listener:${e.type}`))

    dc.close()
    dc.close()

    expect(events).toEqual(['onclose:true', 'listener:close'])
    expect(mockDc.removedStateListener).toBe(true)

    // Channel already in 'closed' state before close() must not emit 'close'
    const alreadyClosedMock = createMockNativeDataChannel({
      initialState: 'closed',
      silentClose: true,
    })
    const alreadyClosed = new RTCDataChannel(alreadyClosedMock.nativeChannel)
    let fired = false
    alreadyClosed.onclose = () => {
      fired = true
    }
    alreadyClosed.close()
    expect(fired).toBe(false)
  })

  test('RTCDataChannel attaches message listeners lazily so pre-buffered text and binary messages are never dropped', () => {
    // 1. Attachment via `dc.onmessage = ...`
    const mockA = createMockNativeDataChannel()
    const dcA = new RTCDataChannel(mockA.nativeChannel)

    // Constructor must NOT eagerly subscribe native message listeners
    expect(mockA.textSubscribeCalls).toBe(0)
    expect(mockA.binarySubscribeCalls).toBe(0)

    // Messages arrive before user attaches onmessage -> buffered natively
    mockA.deliverText('buffered-1')
    mockA.deliverText('buffered-2')
    const binPayload = new Uint8Array([10, 20, 30, 40]).buffer
    mockA.deliverBinary(binPayload)

    const seenA: Array<string | number[]> = []
    dcA.onmessage = (ev) => {
      seenA.push(typeof ev.data === 'string' ? ev.data : Array.from(new Uint8Array(ev.data)))
    }
    expect(mockA.textSubscribeCalls).toBe(1)
    expect(mockA.binarySubscribeCalls).toBe(1)

    // Live message after attach
    mockA.deliverText('live-3')
    expect(seenA).toEqual(['buffered-1', 'buffered-2', [10, 20, 30, 40], 'live-3'])

    // 2. Attachment via `dc.addEventListener('message', ...)`
    const mockB = createMockNativeDataChannel()
    const dcB = new RTCDataChannel(mockB.nativeChannel)
    expect(mockB.textSubscribeCalls).toBe(0)
    expect(mockB.binarySubscribeCalls).toBe(0)

    mockB.deliverText('early-via-listener')
    const seenB: string[] = []
    dcB.addEventListener('message', (ev) => {
      seenB.push((ev as unknown as { data: string }).data)
    })
    expect(mockB.textSubscribeCalls).toBe(1)
    expect(mockB.binarySubscribeCalls).toBe(1)
    expect(seenB).toEqual(['early-via-listener'])

    dcA.close()
    dcB.close()
    expect(mockA.removedTextListener).toBe(true)
    expect(mockA.removedBinaryListener).toBe(true)
  })

  test('RTCDataChannel.send() avoids copying full ArrayBufferView and slices subviews accurately', () => {
    const mockDc = createMockNativeDataChannel()
    const dc = new RTCDataChannel(mockDc.nativeChannel)

    const fullView = new Uint8Array([1, 2, 3, 4, 5, 6])
    dc.send(fullView)
    expect(mockDc.sentBinaries.length).toBe(1)
    // Full-buffer view must hand off the underlying ArrayBuffer directly without .slice() copy
    expect(mockDc.sentBinaries[0]).toBe(fullView.buffer)

    const subView = fullView.subarray(2, 5)
    dc.send(subView)
    expect(mockDc.sentBinaries.length).toBe(2)
    expect(mockDc.sentBinaries[1]).not.toBe(fullView.buffer)
    expect(Array.from(new Uint8Array(mockDc.sentBinaries[1]))).toEqual([3, 4, 5])
  })

  test('Remote RTCDataChannel already "open" fires onopen and "open" listener once via microtask', async () => {
    const mockPc = createMockNativePeerConnection()
    const pc = new RTCPeerConnection({}, mockPc.nativePc)

    const remoteMock = createMockNativeDataChannel({ initialState: 'open' })
    const events: string[] = []
    let receivedChannel: InstanceType<typeof RTCDataChannel> | undefined

    pc.ondatachannel = (ev) => {
      receivedChannel = ev.channel
      ev.channel.onopen = (openEv) => {
        events.push(`onopen:${openEv.target === ev.channel}`)
      }
      ev.channel.addEventListener('open', (openEv) => {
        events.push(`listener:${openEv.type}`)
      })
    }

    mockPc.emitDataChannel(remoteMock.nativeChannel)

    // Must not fire synchronously inside ondatachannel before handler returns
    expect(events).toEqual([])

    // Drain microtask queue
    await new Promise<void>((resolve) => queueMicrotask(resolve))
    expect(events).toEqual(['onopen:true', 'listener:open'])

    // A subsequent native 'open' transition must never double-fire
    remoteMock.emitState('open')
    expect(events).toEqual(['onopen:true', 'listener:open'])

    // If closed synchronously inside ondatachannel, scheduled open must NOT fire
    const closedInHandlerMock = createMockNativeDataChannel({
      initialState: 'open',
      silentClose: true,
    })
    let closedChannelOpened = false
    pc.ondatachannel = (ev) => {
      ev.channel.onopen = () => {
        closedChannelOpened = true
      }
      ev.channel.close()
    }
    mockPc.emitDataChannel(closedInHandlerMock.nativeChannel)
    await new Promise<void>((resolve) => queueMicrotask(resolve))
    expect(closedChannelOpened).toBe(false)

    receivedChannel?.close()
    pc.close()
  })

  test('RTCDataChannel.send() throws InvalidStateError when not open and throws when native returns false', () => {
    for (const state of ['connecting', 'closing', 'closed'] as const) {
      const mockDc = createMockNativeDataChannel({ initialState: state })
      const dc = new RTCDataChannel(mockDc.nativeChannel)
      let caught: unknown
      try {
        dc.send('hello')
      } catch (err) {
        caught = err
      }
      expect(caught).toBeInstanceOf(Error)
      expect((caught as Error).name).toBe('InvalidStateError')
      expect((caught as Error).message).toBe("RTCDataChannel.readyState is not 'open'")
      expect(mockDc.sentTexts.length).toBe(0)
      dc.close()
    }

    const failTextMock = createMockNativeDataChannel({
      initialState: 'open',
      sendTextResult: false,
    })
    const failTextDc = new RTCDataChannel(failTextMock.nativeChannel)
    expect(() => failTextDc.send('drop-me')).toThrow()
    failTextDc.close()

    const failBinaryMock = createMockNativeDataChannel({
      initialState: 'open',
      sendBinaryResult: false,
    })
    const failBinaryDc = new RTCDataChannel(failBinaryMock.nativeChannel)
    expect(() => failBinaryDc.send(new Uint8Array([1, 2, 3]))).toThrow()
    expect(() => failBinaryDc.send(new Uint8Array([4, 5]).buffer)).toThrow()
    failBinaryDc.close()
  })

  test('Late queued native "open" event after RTCDataChannel.close() is ignored', () => {
    const mockDc = createMockNativeDataChannel({
      initialState: 'connecting',
      silentClose: true,
    })
    const dc = new RTCDataChannel(mockDc.nativeChannel)

    const events: string[] = []
    dc.onopen = () => events.push('onopen')
    dc.addEventListener('open', () => events.push('listener:open'))
    dc.onclose = () => events.push('onclose')

    dc.close()
    expect(events).toEqual(['onclose'])

    // Simulate a late native callback that was already queued before remove() took effect
    mockDc.emitStaleState('open')
    expect(events).toEqual(['onclose'])
  })

  test('RTCPeerConnection attaches icecandidate, track, and datachannel listeners lazily to preserve native pre-listener buffering', () => {
    const mockPc = createMockNativePeerConnection()
    const pc = new RTCPeerConnection({}, mockPc.nativePc)

    // Constructor must NOT eagerly subscribe buffered native events
    expect(mockPc.iceSubscribeCalls).toBe(0)
    expect(mockPc.trackSubscribeCalls).toBe(0)
    expect(mockPc.dataChannelSubscribeCalls).toBe(0)

    // Emit early ICE candidate, remote track, and remote DataChannel BEFORE user attaches handlers
    mockPc.emitIceCandidate({
      candidate: 'candidate:1 1 udp 2122260223 127.0.0.1 50000 typ host',
      sdpMid: '0',
      sdpMLineIndex: 0,
    })
    const remoteAudio = createMockNativeTrack('early-a', 'audio')
    const rx = createMockNativeReceiver('rx-early', remoteAudio)
    mockPc.emitTrack({ track: remoteAudio, receiver: rx, streamIds: ['early-stream'] })
    const earlyDcMock = createMockNativeDataChannel()
    earlyDcMock.deliverText('before-ondatachannel')
    mockPc.emitDataChannel(earlyDcMock.nativeChannel)

    // Now attach handlers lazily (mixing property setters & addEventListener)
    const iceEvents: RTCPeerConnectionIceEvent[] = []
    pc.onicecandidate = (ev) => iceEvents.push(ev)
    expect(mockPc.iceSubscribeCalls).toBe(1)
    expect(iceEvents.length).toBe(1)
    expect(iceEvents[0].candidate?.candidate).toContain('127.0.0.1')

    const trackEvents: RTCTrackEvent[] = []
    pc.addEventListener('track', (ev) => trackEvents.push(ev as RTCTrackEvent))
    expect(mockPc.trackSubscribeCalls).toBe(1)
    expect(trackEvents.length).toBe(1)
    expect(trackEvents[0].track.id).toBe('early-a')

    const dcEvents: RTCDataChannelEvent[] = []
    pc.ondatachannel = (ev) => dcEvents.push(ev)
    expect(mockPc.dataChannelSubscribeCalls).toBe(1)
    expect(dcEvents.length).toBe(1)

    // Even messages delivered on that early remote DataChannel before ondatachannel ran remain buffered until onmessage attaches!
    expect(earlyDcMock.textSubscribeCalls).toBe(0)
    const receivedTexts: string[] = []
    dcEvents[0].channel.onmessage = (ev) => receivedTexts.push(ev.data as string)
    expect(receivedTexts).toEqual(['before-ondatachannel'])

    dcEvents[0].channel.close()
    pc.close()
  })

  test('RTCPeerConnection shares one MediaStream across audio + video tracks with the same streamId', () => {
    const { nativePc, emitTrack } = createMockNativePeerConnection()
    const pc = new RTCPeerConnection({}, nativePc)

    const receivedEvents: RTCTrackEvent[] = []
    pc.ontrack = (ev) => receivedEvents.push(ev)

    const remoteAudio = createMockNativeTrack('remote-a', 'audio')
    const remoteVideo = createMockNativeTrack('remote-v', 'video')
    const audioReceiver = createMockNativeReceiver('rx-a', remoteAudio)
    const videoReceiver = createMockNativeReceiver('rx-v', remoteVideo)
    const audioTx = createMockNativeTransceiver(
      '0',
      'audio',
      createMockNativeSender('tx-a'),
      audioReceiver
    )
    const videoTx = createMockNativeTransceiver(
      '1',
      'video',
      createMockNativeSender('tx-v'),
      videoReceiver
    )

    emitTrack({
      track: remoteAudio,
      receiver: audioReceiver,
      transceiver: audioTx,
      streamIds: ['shared-msid-1'],
    })
    emitTrack({
      track: remoteVideo,
      receiver: videoReceiver,
      transceiver: videoTx,
      streamIds: ['shared-msid-1'],
    })

    expect(receivedEvents.length).toBe(2)
    expect(receivedEvents[0].streams[0]).toBe(receivedEvents[1].streams[0])
    const sharedStream = receivedEvents[0].streams[0]
    expect(sharedStream.id).toBe('shared-msid-1')
    expect(sharedStream.getAudioTracks().length).toBe(1)
    expect(sharedStream.getVideoTracks().length).toBe(1)
    expect(receivedEvents[0].receiver instanceof CompatRTCRtpReceiver).toBe(true)
    expect(receivedEvents[0].transceiver instanceof CompatRTCRtpTransceiver).toBe(true)
    expect(receivedEvents[0].receiver.track).toBe(receivedEvents[0].track)
  })

  test('CompatRTCRtpSender/Receiver/Transceiver map maxBitrate <-> maxBitrateBps, getCapabilities, and streams <-> streamIds', async () => {
    const { nativePc, transceiverCalls } = createMockNativePeerConnection()
    const pc = new RTCPeerConnection({}, nativePc)

    const localVideo = new MediaStreamTrack(createMockNativeTrack('local-v', 'video'))
    const localStream = new MediaStream([localVideo], 'local-stream-id')

    const transceiver = pc.addTransceiver(localVideo, {
      direction: 'sendonly',
      streams: [localStream],
      sendEncodings: [
        { rid: 'q', active: true, maxBitrate: 150_000, scaleResolutionDownBy: 4 },
        { rid: 'f', maxBitrate: 1_500_000, scaleResolutionDownBy: 1 },
      ],
    })

    expect(transceiver instanceof CompatRTCRtpTransceiver).toBe(true)
    expect(transceiver.sender instanceof CompatRTCRtpSender).toBe(true)
    expect(transceiver.receiver instanceof CompatRTCRtpReceiver).toBe(true)
    expect(transceiver.sender.track).toBe(localVideo)
    expect(transceiverCalls[0].options?.streamIds).toEqual(['local-stream-id'])
    expect(transceiverCalls[0].options?.sendEncodings).toEqual([
      { rid: 'q', active: true, maxBitrateBps: 150_000, scaleResolutionDownBy: 4 },
      { rid: 'f', active: true, maxBitrateBps: 1_500_000, scaleResolutionDownBy: 1 },
    ])

    // getParameters maps maxBitrateBps -> maxBitrate and populates W3C fields
    const params = transceiver.sender.getParameters()
    expect(params.transactionId.length).toBeGreaterThan(0)
    expect(params.codecs).toEqual([])
    expect(params.headerExtensions).toEqual([])
    expect(params.rtcp).toEqual({ cname: '', reducedSize: true })
    expect(params.encodings[0].maxBitrate).toBe(150_000)
    expect(params.encodings[1].maxBitrate).toBe(1_500_000)

    // setParameters maps W3C maxBitrate -> native maxBitrateBps
    params.encodings[1].maxBitrate = 2_000_000
    await transceiver.sender.setParameters(params)
    const updatedParams = transceiver.sender.getParameters()
    expect(updatedParams.encodings[1].maxBitrate).toBe(2_000_000)

    // Static getCapabilities falls back to RtpTransceiver.getCapabilities when directional methods are absent
    const videoCaps = CompatRTCRtpSender.getCapabilities('video')
    const audioCaps = CompatRTCRtpReceiver.getCapabilities('audio')
    expect(videoCaps?.codecs.map((c) => c.mimeType)).toEqual([
      'video/AV1',
      'video/H264',
      'video/rtx',
    ])
    expect(audioCaps?.codecs.map((c) => c.mimeType)).toEqual(['audio/opus'])

    // Delegates to getSenderCapabilities / getReceiverCapabilities when present
    mockRtpTransceiverStatic.getSenderCapabilities = (kind) =>
      kind === 'video' ? [{ mimeType: 'video/H264', clockRate: 90000 }] : []
    mockRtpTransceiverStatic.getReceiverCapabilities = (kind) =>
      kind === 'video'
        ? [
            { mimeType: 'video/AV1', clockRate: 90000 },
            { mimeType: 'video/VP9', clockRate: 90000 },
          ]
        : []
    try {
      expect(CompatRTCRtpSender.getCapabilities('video')?.codecs.map((c) => c.mimeType)).toEqual([
        'video/H264',
      ])
      expect(CompatRTCRtpReceiver.getCapabilities('video')?.codecs.map((c) => c.mimeType)).toEqual([
        'video/AV1',
        'video/VP9',
      ])
    } finally {
      delete mockRtpTransceiverStatic.getSenderCapabilities
      delete mockRtpTransceiverStatic.getReceiverCapabilities
    }

    // getSenders / getReceivers / getTransceivers return cached wrappers
    expect(pc.getTransceivers()[0]).toBe(transceiver)
    expect(pc.getSenders()[0]).toBe(transceiver.sender)
    expect(pc.getReceivers()[0]).toBe(transceiver.receiver)
  })

  test('RTCPeerConnection handles end-of-candidates, undefined/null addIceCandidate, SDP description properties, and setConfiguration()', async () => {
    const { nativePc, addedCandidates, setConfigCalls } = createMockNativePeerConnection({
      supportSetConfiguration: true,
    })
    const pc = new RTCPeerConnection({ iceTransportPolicy: 'all' }, nativePc)

    await pc.addIceCandidate(undefined)
    await pc.addIceCandidate(null)
    await pc.addIceCandidate({ candidate: '' })
    await pc.addIceCandidate(new RTCIceCandidate({ candidate: '' }))
    expect(addedCandidates.length).toBe(0)

    await pc.addIceCandidate({
      candidate: 'candidate:1 1 udp 2122260223 192.168.1.2 50000 typ host',
      sdpMid: null,
      sdpMLineIndex: null,
    })
    expect(addedCandidates).toEqual([
      {
        candidate: 'candidate:1 1 udp 2122260223 192.168.1.2 50000 typ host',
        sdpMid: undefined,
        sdpMLineIndex: undefined,
      },
    ])

    expect(pc.canTrickleIceCandidates).toBeNull()
    const offer = await pc.createOffer()
    await pc.setLocalDescription(offer)
    expect(pc.pendingLocalDescription?.type).toBe('offer')
    expect(pc.currentLocalDescription).toBeNull()

    const answer = await pc.createAnswer()
    await pc.setRemoteDescription(answer)
    expect(pc.pendingLocalDescription).toBeNull()
    expect(pc.currentLocalDescription?.type).toBe('offer')
    expect(pc.currentRemoteDescription?.type).toBe('answer')
    expect(pc.canTrickleIceCandidates).toBe(true)

    pc.setConfiguration({
      iceServers: [{ urls: 'stun:stun.example.com:3478' }],
      iceTransportPolicy: 'relay',
    })
    expect(pc.getConfiguration().iceTransportPolicy).toBe('relay')
    expect(setConfigCalls).toEqual([
      {
        iceServers: [{ urls: ['stun:stun.example.com:3478'], username: undefined, credential: undefined }],
        iceTransportPolicy: 'relay',
        bundlePolicy: undefined,
        rtcpMuxPolicy: undefined,
        iceCandidatePoolSize: undefined,
      },
    ])
  })

  test('mediaDevices normalizes W3C ideal/exact/min/max constraints end-to-end', async () => {
    const w3cConstraints = {
      audio: {
        echoCancellation: { exact: true },
        noiseSuppression: { ideal: false },
        autoGainControl: true,
      },
      video: {
        facingMode: { exact: 'environment' },
        deviceId: { ideal: 'back-wide-cam' },
        width: { min: 640, ideal: 1280, max: 1920 },
        height: { exact: 720 },
        frameRate: { max: 30 },
      },
    }

    const expectedNitro: UserMediaConstraints = {
      enableAudio: true,
      audio: {
        echoCancellation: true,
        noiseSuppression: false,
        autoGainControl: true,
      },
      enableVideo: true,
      video: {
        facing: 'back',
        deviceId: 'back-wide-cam',
        width: 1280,
        height: 720,
        fps: 30,
      },
    }

    expect(normalizeMediaStreamConstraints(w3cConstraints)).toEqual(expectedNitro)

    const stream = await mediaDevices.getUserMedia(w3cConstraints)
    expect(lastGetUserMediaConstraints).toEqual(expectedNitro)
    expect(stream.getAudioTracks().length).toBe(1)
    expect(stream.getVideoTracks().length).toBe(1)
    expect(stream.getVideoTracks()[0].getConstraints().width).toEqual({
      min: 640,
      ideal: 1280,
      max: 1920,
    })

    const supported = mediaDevices.getSupportedConstraints()
    expect(supported.width).toBe(true)
    expect(supported.facingMode).toBe(true)
    expect(supported.echoCancellation).toBe(true)

    let deviceChanged = false
    mediaDevices.ondevicechange = () => {
      deviceChanged = true
    }
    mediaDevices.dispatchEvent({ type: 'devicechange' })
    expect(deviceChanged).toBe(true)
    mediaDevices.ondevicechange = null
  })

  test('registerWebRTCGlobals exposes RTCRtpSender, RTCRtpReceiver, RTCRtpTransceiver, and navigator.mediaDevices', () => {
    registerWebRTCGlobals()
    const g = globalThis as Record<string, unknown>
    expect(g.RTCPeerConnection).toBe(RTCPeerConnection)
    expect(g.RTCRtpSender).toBe(CompatRTCRtpSender)
    expect(g.RTCRtpReceiver).toBe(CompatRTCRtpReceiver)
    expect(g.RTCRtpTransceiver).toBe(CompatRTCRtpTransceiver)
    expect(g.MediaStream).toBe(MediaStream)
    expect(g.MediaStreamTrack).toBe(MediaStreamTrack)
    expect((g.navigator as Record<string, unknown>).mediaDevices).toBe(mediaDevices)
  })
})
