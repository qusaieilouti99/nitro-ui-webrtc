import { describe, expect, test } from 'bun:test'
import type { DataChannel as NativeDataChannel } from '../src/specs/DataChannel.nitro'
import type { MediaStreamTrack as NativeMediaStreamTrack } from '../src/specs/MediaStreamTrack.nitro'
import type { PeerConnection as NativePeerConnection } from '../src/specs/PeerConnection.nitro'
import type { RtpReceiver as NativeRtpReceiver } from '../src/specs/RtpReceiver.nitro'
import type { RtpSender as NativeRtpSender } from '../src/specs/RtpSender.nitro'
import type { RtpTransceiver as NativeRtpTransceiver } from '../src/specs/RtpTransceiver.nitro'
import type { VideoTrack as NativeVideoTrack } from '../src/specs/VideoTrack.nitro'
import type { DataChannelState } from '../src/specs/types/DataChannelTypes'
import type {
  MediaKind,
  UserMediaConstraints,
  VideoConstraints,
  VideoTrackSettings,
} from '../src/specs/types/MediaTypes'
import type {
  IceCandidate,
  SessionDescription,
  SignalingState,
} from '../src/specs/types/PeerConnectionTypes'
import type {
  RtpCodecCapability,
  RtpSendParameters,
  RtpTransceiverInit,
} from '../src/specs/types/RtpTypes'
import type { TrackEvent } from '../src/specs/types/TrackEvent'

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

;(globalThis as Record<string, unknown>).NitroModulesProxy = {
  version: '1.0.0-alpha.nightly.137.gd4793c40b8b8',
  getHybridClass(name: string) {
    if (name === 'webrtc.RtpTransceiver') {
      return {
        getCapabilities(kind: MediaKind): RtpCodecCapability[] {
          return kind === 'video' ? [...MOCK_VIDEO_CODECS] : [...MOCK_AUDIO_CODECS]
        },
      }
    }
    if (name === 'webrtc.MediaDevices') {
      return {
        async getUserMedia(constraints: UserMediaConstraints) {
          lastGetUserMediaConstraints = constraints
          return {
            audioTrack: constraints.enableAudio
              ? createMockNativeTrack('gum-audio', 'audio')
              : undefined,
            videoTrack: constraints.enableVideo
              ? createMockNativeTrack('gum-video', 'video')
              : undefined,
          }
        },
        async enumerateDevices() {
          return []
        },
      }
    }
    return class MockHybrid {}
  },
}

const { CompatEventTarget } = await import('../src/web-compat/EventTarget')
const { MediaStream } = await import('../src/web-compat/MediaStream')
const { MediaStreamTrack } = await import('../src/web-compat/MediaStreamTrack')
const { RTCDataChannel } = await import('../src/web-compat/RTCDataChannel')
const { RTCIceCandidate } = await import('../src/web-compat/RTCIceCandidate')
const { RTCPeerConnection } = await import('../src/web-compat/RTCPeerConnection')
const {
  CompatRTCRtpReceiver,
  CompatRTCRtpSender,
  CompatRTCRtpTransceiver,
} = await import('../src/web-compat/RTCRtpTransceiver')
const { RTCSessionDescription } = await import('../src/web-compat/RTCSessionDescription')
const { registerWebRTCGlobals } = await import('../src/web-compat/globals')
const { mediaDevices, normalizeMediaStreamConstraints } = await import(
  '../src/web-compat/mediaDevices'
)

import type { CompatEvent } from '../src/web-compat/EventTarget'
import type { RTCTrackEvent } from '../src/web-compat/RTCPeerConnection'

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

function createMockNativePeerConnection() {
  const trackListeners = new Set<(ev: TrackEvent) => void>()
  const addedCandidates: IceCandidate[] = []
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

  const pc = {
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
    addOnIceCandidateListener: () => ({ remove() {} }),
    addOnTrackListener: (fn: (ev: TrackEvent) => void) => {
      trackListeners.add(fn)
      return { remove: () => trackListeners.delete(fn) }
    },
    addOnDataChannelListener: () => ({ remove() {} }),
    addOnNegotiationNeededListener: () => ({ remove() {} }),
    addOnConnectionStateChangeListener: () => ({ remove() {} }),
    addOnIceConnectionStateChangeListener: () => ({ remove() {} }),
    addOnIceGatheringStateChangeListener: () => ({ remove() {} }),
    addOnSignalingStateChangeListener: () => ({ remove() {} }),
    close() {},
  }

  return {
    nativePc: pc as unknown as NativePeerConnection,
    addedCandidates,
    transceiverCalls,
    emitTrack(ev: TrackEvent) {
      for (const fn of Array.from(trackListeners)) fn(ev)
    },
  }
}

describe('nitro-ui-webrtc web-compat primitives', () => {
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

  test('RTCDataChannel.close() calls native close first so onclose and "close" event fire', () => {
    const stateListeners = new Set<(state: DataChannelState) => void>()
    let state: DataChannelState = 'open'
    let removedStateListener = false

    const nativeChannel: NativeDataChannel = {
      id: 7,
      label: 'oai-events',
      subprotocol: 'json',
      ordered: true,
      get readyState() {
        return state
      },
      bufferedAmount: 0,
      bufferedAmountLowThreshold: 0,
      sendText: () => true,
      sendBinary: () => true,
      addOnTextMessageListener: () => ({ remove() {} }),
      addOnBinaryMessageListener: () => ({ remove() {} }),
      addOnStateChangeListener: (fn: (s: DataChannelState) => void) => {
        stateListeners.add(fn)
        return {
          remove() {
            removedStateListener = true
            stateListeners.delete(fn)
          },
        }
      },
      addOnBufferedAmountLowListener: () => ({ remove() {} }),
      close() {
        state = 'closing'
        for (const fn of Array.from(stateListeners)) fn('closing')
        state = 'closed'
        for (const fn of Array.from(stateListeners)) fn('closed')
      },
    } as unknown as NativeDataChannel

    const dc = new RTCDataChannel(nativeChannel, {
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

    expect(events).toEqual(['onclosing:true', 'onclose:true', 'listener:close'])
    expect(removedStateListener).toBe(true)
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

    // Static getCapabilities on both sender and receiver
    const videoCaps = CompatRTCRtpSender.getCapabilities('video')
    const audioCaps = CompatRTCRtpReceiver.getCapabilities('audio')
    expect(videoCaps?.codecs.map((c) => c.mimeType)).toEqual([
      'video/AV1',
      'video/H264',
      'video/rtx',
    ])
    expect(audioCaps?.codecs.map((c) => c.mimeType)).toEqual(['audio/opus'])

    // getSenders / getReceivers / getTransceivers return cached wrappers
    expect(pc.getTransceivers()[0]).toBe(transceiver)
    expect(pc.getSenders()[0]).toBe(transceiver.sender)
    expect(pc.getReceivers()[0]).toBe(transceiver.receiver)
  })

  test('RTCPeerConnection handles end-of-candidates, undefined/null addIceCandidate, and SDP description properties', async () => {
    const { nativePc, addedCandidates } = createMockNativePeerConnection()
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

    pc.setConfiguration({ iceTransportPolicy: 'relay' })
    expect(pc.getConfiguration().iceTransportPolicy).toBe('relay')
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
