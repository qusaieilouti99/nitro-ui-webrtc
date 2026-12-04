import { PeerConnection } from '../specs/PeerConnection.nitro'
import type { RtpReceiver } from '../specs/RtpReceiver.nitro'
import type { RtpSender } from '../specs/RtpSender.nitro'
import type { RtpTransceiver } from '../specs/RtpTransceiver.nitro'
import type { DataChannelInit } from '../specs/types/DataChannelTypes'
import type { ListenerSubscription } from '../specs/types/ListenerSubscription'
import type { MediaKind } from '../specs/types/MediaTypes'
import type {
  AnswerOptions,
  IceCandidate,
  IceConnectionState,
  IceGatheringState,
  OfferOptions,
  PeerConnectionState,
  SessionDescription,
  SignalingState,
} from '../specs/types/PeerConnectionTypes'
import type { RTCConfiguration } from '../specs/types/RTCConfiguration'
import type { RTCStatsEntry, RtpTransceiverInit } from '../specs/types/RtpTypes'
import { CompatEventTarget, type CompatEvent } from './EventTarget'
import { MediaStream } from './MediaStream'
import { MediaStreamTrack } from './MediaStreamTrack'
import { RTCDataChannel } from './RTCDataChannel'
import { RTCIceCandidate } from './RTCIceCandidate'
import { RTCSessionDescription } from './RTCSessionDescription'

export interface RTCPeerConnectionIceEvent extends CompatEvent {
  readonly candidate: RTCIceCandidate | null
}

export interface RTCTrackEvent extends CompatEvent {
  readonly track: MediaStreamTrack
  readonly receiver: RtpReceiver
  readonly transceiver: RtpTransceiver | undefined
  readonly streams: MediaStream[]
}

export interface RTCDataChannelEvent extends CompatEvent {
  readonly channel: RTCDataChannel
}

export interface W3CConfiguration {
  iceServers?: Array<{
    urls: string | string[]
    username?: string
    credential?: string
  }>
  iceTransportPolicy?: 'all' | 'relay'
  bundlePolicy?: 'balanced' | 'max-compat' | 'max-bundle'
  rtcpMuxPolicy?: 'negotiate' | 'require'
  iceCandidatePoolSize?: number
}

function normalizeConfig(config?: W3CConfiguration): RTCConfiguration {
  if (config === undefined) {
    return {}
  }
  const iceServers = config.iceServers === undefined
    ? undefined
    : config.iceServers.map((s) => ({
        urls: typeof s.urls === 'string' ? [s.urls] : s.urls,
        username: s.username,
        credential: s.credential,
      }))
  return {
    iceServers,
    iceTransportPolicy: config.iceTransportPolicy,
    bundlePolicy: config.bundlePolicy,
    rtcpMuxPolicy: config.rtcpMuxPolicy,
    iceCandidatePoolSize: config.iceCandidatePoolSize,
  }
}

/**
 * W3C-compatible `RTCPeerConnection` shim built directly on NitroUI WebRTC's `PeerConnection`.
 * Enables OpenAI Realtime, Gemini Live, `mediasoup-client`, Cloudflare Calls, LiveKit JS,
 * and standard web WebRTC libraries to run natively on NitroUI.
 */
export class RTCPeerConnection extends CompatEventTarget {
  readonly nativePeerConnection: PeerConnection

  onicecandidate: ((event: RTCPeerConnectionIceEvent) => void) | null = null
  ontrack: ((event: RTCTrackEvent) => void) | null = null
  ondatachannel: ((event: RTCDataChannelEvent) => void) | null = null
  onnegotiationneeded: ((event: CompatEvent) => void) | null = null
  onconnectionstatechange: ((event: CompatEvent) => void) | null = null
  oniceconnectionstatechange: ((event: CompatEvent) => void) | null = null
  onicegatheringstatechange: ((event: CompatEvent) => void) | null = null
  onsignalingstatechange: ((event: CompatEvent) => void) | null = null

  private readonly subscriptions: ListenerSubscription[]

  constructor(configuration?: W3CConfiguration) {
    super()
    this.nativePeerConnection = new PeerConnection(normalizeConfig(configuration))

    this.subscriptions = [
      this.nativePeerConnection.addOnIceCandidateListener((candidate) => {
        const event: RTCPeerConnectionIceEvent = {
          type: 'icecandidate',
          candidate: candidate === undefined ? null : new RTCIceCandidate(candidate),
        }
        if (this.onicecandidate !== null) this.onicecandidate(event)
        this.dispatchEvent(event)
      }),
      this.nativePeerConnection.addOnTrackListener((ev) => {
        const wrappedTrack = new MediaStreamTrack(ev.track)
        const streams = ev.streamIds.length > 0
          ? ev.streamIds.map((id) => new MediaStream([wrappedTrack], id))
          : [new MediaStream([wrappedTrack])]
        const event: RTCTrackEvent = {
          type: 'track',
          track: wrappedTrack,
          receiver: ev.receiver,
          transceiver: ev.transceiver,
          streams,
        }
        if (this.ontrack !== null) this.ontrack(event)
        this.dispatchEvent(event)
      }),
      this.nativePeerConnection.addOnDataChannelListener((channel) => {
        const event: RTCDataChannelEvent = {
          type: 'datachannel',
          channel: new RTCDataChannel(channel),
        }
        if (this.ondatachannel !== null) this.ondatachannel(event)
        this.dispatchEvent(event)
      }),
      this.nativePeerConnection.addOnNegotiationNeededListener(() => {
        const event: CompatEvent = { type: 'negotiationneeded' }
        if (this.onnegotiationneeded !== null) this.onnegotiationneeded(event)
        this.dispatchEvent(event)
      }),
      this.nativePeerConnection.addOnConnectionStateChangeListener(() => {
        const event: CompatEvent = { type: 'connectionstatechange' }
        if (this.onconnectionstatechange !== null) this.onconnectionstatechange(event)
        this.dispatchEvent(event)
      }),
      this.nativePeerConnection.addOnIceConnectionStateChangeListener(() => {
        const event: CompatEvent = { type: 'iceconnectionstatechange' }
        if (this.oniceconnectionstatechange !== null) this.oniceconnectionstatechange(event)
        this.dispatchEvent(event)
      }),
      this.nativePeerConnection.addOnIceGatheringStateChangeListener(() => {
        const event: CompatEvent = { type: 'icegatheringstatechange' }
        if (this.onicegatheringstatechange !== null) this.onicegatheringstatechange(event)
        this.dispatchEvent(event)
      }),
      this.nativePeerConnection.addOnSignalingStateChangeListener(() => {
        const event: CompatEvent = { type: 'signalingstatechange' }
        if (this.onsignalingstatechange !== null) this.onsignalingstatechange(event)
        this.dispatchEvent(event)
      }),
    ]
  }

  get connectionState(): PeerConnectionState {
    return this.nativePeerConnection.connectionState
  }

  get iceConnectionState(): IceConnectionState {
    return this.nativePeerConnection.iceConnectionState
  }

  get iceGatheringState(): IceGatheringState {
    return this.nativePeerConnection.iceGatheringState
  }

  get signalingState(): SignalingState {
    return this.nativePeerConnection.signalingState
  }

  get localDescription(): RTCSessionDescription | null {
    const desc = this.nativePeerConnection.localDescription
    return desc === undefined ? null : new RTCSessionDescription(desc)
  }

  get remoteDescription(): RTCSessionDescription | null {
    const desc = this.nativePeerConnection.remoteDescription
    return desc === undefined ? null : new RTCSessionDescription(desc)
  }

  async createOffer(options?: OfferOptions): Promise<RTCSessionDescription> {
    const desc = await this.nativePeerConnection.createOffer(options)
    return new RTCSessionDescription(desc)
  }

  async createAnswer(options?: AnswerOptions): Promise<RTCSessionDescription> {
    const desc = await this.nativePeerConnection.createAnswer(options)
    return new RTCSessionDescription(desc)
  }

  async setLocalDescription(description?: SessionDescription): Promise<void> {
    await this.nativePeerConnection.setLocalDescription(description)
  }

  async setRemoteDescription(description: SessionDescription): Promise<void> {
    await this.nativePeerConnection.setRemoteDescription(description)
  }

  async addIceCandidate(candidate: IceCandidate | RTCIceCandidate | null): Promise<void> {
    if (candidate === null) return
    const normalized: IceCandidate =
      candidate instanceof RTCIceCandidate ? candidate.toJSON() : candidate
    await this.nativePeerConnection.addIceCandidate(normalized)
  }

  restartIce(): void {
    this.nativePeerConnection.restartIce()
  }

  addTrack(track: MediaStreamTrack, ...streams: MediaStream[]): RtpSender {
    const streamIds = streams.map((s) => s.id)
    return this.nativePeerConnection.addTrack(track.nativeTrack, streamIds)
  }

  removeTrack(sender: RtpSender): void {
    this.nativePeerConnection.removeTrack(sender)
  }

  addTransceiver(
    trackOrKind: MediaStreamTrack | MediaKind,
    init?: RtpTransceiverInit
  ): RtpTransceiver {
    const target = typeof trackOrKind === 'string' ? trackOrKind : trackOrKind.nativeTrack
    return this.nativePeerConnection.addTransceiver(target, init)
  }

  getSenders(): RtpSender[] {
    return this.nativePeerConnection.getSenders()
  }

  getReceivers(): RtpReceiver[] {
    return this.nativePeerConnection.getReceivers()
  }

  getTransceivers(): RtpTransceiver[] {
    return this.nativePeerConnection.getTransceivers()
  }

  createDataChannel(
    label: string,
    init?: DataChannelInit & { protocol?: string }
  ): RTCDataChannel {
    const normalized: DataChannelInit | undefined =
      init === undefined
        ? undefined
        : {
            ordered: init.ordered,
            maxPacketLifeTime: init.maxPacketLifeTime,
            maxRetransmits: init.maxRetransmits,
            subprotocol: init.subprotocol === undefined ? init.protocol : init.subprotocol,
            negotiated: init.negotiated,
            id: init.id,
          }
    const native = this.nativePeerConnection.createDataChannel(label, normalized)
    return new RTCDataChannel(native)
  }

  async getStats(selector?: MediaStreamTrack | null): Promise<Map<string, Record<string, unknown>>> {
    const report = await this.nativePeerConnection.getStats(
      selector === undefined || selector === null ? undefined : selector.nativeTrack
    )
    const map = new Map<string, Record<string, unknown>>()
    for (const entry of report.entries) {
      map.set(entry.id, flattenStatsEntry(entry))
    }
    return map
  }

  close(): void {
    for (const sub of this.subscriptions) {
      sub.remove()
    }
    this.nativePeerConnection.close()
  }
}

function flattenStatsEntry(entry: RTCStatsEntry): Record<string, unknown> {
  const flat: Record<string, unknown> = {
    id: entry.id,
    type: entry.type,
    timestamp: entry.timestampMs,
  }
  for (const key of Object.keys(entry.values)) {
    flat[key] = entry.values[key]
  }
  return flat
}
