import type { MediaStreamTrack as NativeMediaStreamTrack } from '../specs/MediaStreamTrack.nitro'
import { PeerConnection } from '../specs/PeerConnection.nitro'
import type { RtpReceiver as NativeRtpReceiver } from '../specs/RtpReceiver.nitro'
import type { RtpSender as NativeRtpSender } from '../specs/RtpSender.nitro'
import type { RtpTransceiver as NativeRtpTransceiver } from '../specs/RtpTransceiver.nitro'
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
import type { RtpTransceiverInit, TransceiverDirection } from '../specs/types/RtpTypes'
import { CompatEventTarget, type CompatEvent } from './EventTarget'
import { MediaStream } from './MediaStream'
import { MediaStreamTrack } from './MediaStreamTrack'
import { RTCDataChannel } from './RTCDataChannel'
import { RTCIceCandidate } from './RTCIceCandidate'
import {
  CompatRTCRtpReceiver,
  CompatRTCRtpSender,
  CompatRTCRtpTransceiver,
  flattenStatsReport,
  toNativeEncodingParameters,
  type W3CRtpEncodingParameters,
} from './RTCRtpTransceiver'
import { RTCSessionDescription } from './RTCSessionDescription'

export interface RTCPeerConnectionIceEvent extends CompatEvent {
  readonly candidate: RTCIceCandidate | null
}

export interface RTCPeerConnectionIceErrorEvent extends CompatEvent {
  readonly address?: string | null
  readonly port?: number | null
  readonly url: string
  readonly errorCode: number
  readonly errorText: string
}

export interface RTCTrackEvent extends CompatEvent {
  readonly track: MediaStreamTrack
  readonly receiver: CompatRTCRtpReceiver
  readonly transceiver: CompatRTCRtpTransceiver | undefined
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

export interface W3CRtpTransceiverInit {
  direction?: TransceiverDirection
  streams?: MediaStream[]
  streamIds?: string[]
  sendEncodings?: W3CRtpEncodingParameters[]
}

export type W3CIceCandidateInput =
  | IceCandidate
  | RTCIceCandidate
  | {
      candidate?: string
      sdpMid?: string | null
      sdpMLineIndex?: number | null
    }
  | null
  | undefined

function normalizeConfig(config?: W3CConfiguration): RTCConfiguration {
  if (config === undefined) {
    return {}
  }
  const iceServers =
    config.iceServers === undefined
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

function normalizeTransceiverInit(init?: W3CRtpTransceiverInit): RtpTransceiverInit | undefined {
  if (init === undefined) return undefined
  const streamIds: string[] = []
  if (init.streams !== undefined) {
    for (const stream of init.streams) {
      if (!streamIds.includes(stream.id)) {
        streamIds.push(stream.id)
      }
    }
  }
  if (init.streamIds !== undefined) {
    for (const id of init.streamIds) {
      if (!streamIds.includes(id)) {
        streamIds.push(id)
      }
    }
  }
  const normalized: RtpTransceiverInit = {}
  if (init.direction !== undefined) normalized.direction = init.direction
  if (streamIds.length > 0) normalized.streamIds = streamIds
  if (init.sendEncodings !== undefined) {
    normalized.sendEncodings = init.sendEncodings.map(toNativeEncodingParameters)
  }
  return normalized
}

/**
 * W3C-compatible `RTCPeerConnection` shim built directly on NitroUI WebRTC's `PeerConnection`.
 * Enables OpenAI Realtime, Gemini Live, `mediasoup-client`, Cloudflare Calls, LiveKit JS,
 * and standard web WebRTC libraries to run natively on NitroUI.
 */
export class RTCPeerConnection extends CompatEventTarget {
  readonly nativePeerConnection: PeerConnection

  onicecandidate: ((event: RTCPeerConnectionIceEvent) => void) | null = null
  onicecandidateerror: ((event: RTCPeerConnectionIceErrorEvent) => void) | null = null
  ontrack: ((event: RTCTrackEvent) => void) | null = null
  ondatachannel: ((event: RTCDataChannelEvent) => void) | null = null
  onnegotiationneeded: ((event: CompatEvent) => void) | null = null
  onconnectionstatechange: ((event: CompatEvent) => void) | null = null
  oniceconnectionstatechange: ((event: CompatEvent) => void) | null = null
  onicegatheringstatechange: ((event: CompatEvent) => void) | null = null
  onsignalingstatechange: ((event: CompatEvent) => void) | null = null

  private configuration: W3CConfiguration
  private readonly subscriptions: ListenerSubscription[]
  private readonly remoteStreams = new Map<string, MediaStream>()
  private readonly trackWrappers = new WeakMap<NativeMediaStreamTrack, MediaStreamTrack>()
  private readonly senderWrappers = new WeakMap<NativeRtpSender, CompatRTCRtpSender>()
  private readonly receiverWrappers = new WeakMap<NativeRtpReceiver, CompatRTCRtpReceiver>()
  private readonly transceiverWrappers = new WeakMap<
    NativeRtpTransceiver,
    CompatRTCRtpTransceiver
  >()

  private _currentLocalDescription: RTCSessionDescription | null = null
  private _pendingLocalDescription: RTCSessionDescription | null = null
  private _currentRemoteDescription: RTCSessionDescription | null = null
  private _pendingRemoteDescription: RTCSessionDescription | null = null

  constructor(configuration?: W3CConfiguration, nativePeerConnection?: PeerConnection) {
    super()
    this.configuration = configuration === undefined ? {} : { ...configuration }
    this.nativePeerConnection =
      nativePeerConnection === undefined
        ? new PeerConnection(normalizeConfig(configuration))
        : nativePeerConnection

    this.subscriptions = [
      this.nativePeerConnection.addOnIceCandidateListener((candidate) => {
        const event: RTCPeerConnectionIceEvent = {
          type: 'icecandidate',
          candidate: candidate === undefined ? null : new RTCIceCandidate(candidate),
        }
        this.emitCompatEvent(event, this.onicecandidate)
      }),
      this.nativePeerConnection.addOnTrackListener((ev) => {
        const wrappedTrack = this.wrapTrack(ev.track)
        const wrappedReceiver = this.wrapReceiver(ev.receiver)
        const wrappedTransceiver =
          ev.transceiver === undefined ? undefined : this.wrapTransceiver(ev.transceiver)
        const streams =
          ev.streamIds.length > 0
            ? ev.streamIds.map((streamId) => {
                let stream = this.remoteStreams.get(streamId)
                if (stream === undefined) {
                  stream = new MediaStream([wrappedTrack], streamId)
                  this.remoteStreams.set(streamId, stream)
                } else {
                  stream.addTrack(wrappedTrack)
                }
                return stream
              })
            : [new MediaStream([wrappedTrack])]

        const event: RTCTrackEvent = {
          type: 'track',
          track: wrappedTrack,
          receiver: wrappedReceiver,
          transceiver: wrappedTransceiver,
          streams,
        }
        this.emitCompatEvent(event, this.ontrack)
      }),
      this.nativePeerConnection.addOnDataChannelListener((channel) => {
        const event: RTCDataChannelEvent = {
          type: 'datachannel',
          channel: new RTCDataChannel(channel),
        }
        this.emitCompatEvent(event, this.ondatachannel)
      }),
      this.nativePeerConnection.addOnNegotiationNeededListener(() => {
        this.emitCompatEvent({ type: 'negotiationneeded' }, this.onnegotiationneeded)
      }),
      this.nativePeerConnection.addOnConnectionStateChangeListener(() => {
        this.emitCompatEvent({ type: 'connectionstatechange' }, this.onconnectionstatechange)
      }),
      this.nativePeerConnection.addOnIceConnectionStateChangeListener(() => {
        this.emitCompatEvent({ type: 'iceconnectionstatechange' }, this.oniceconnectionstatechange)
      }),
      this.nativePeerConnection.addOnIceGatheringStateChangeListener(() => {
        this.emitCompatEvent({ type: 'icegatheringstatechange' }, this.onicegatheringstatechange)
      }),
      this.nativePeerConnection.addOnSignalingStateChangeListener(() => {
        this.emitCompatEvent({ type: 'signalingstatechange' }, this.onsignalingstatechange)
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

  get currentLocalDescription(): RTCSessionDescription | null {
    if (this._currentLocalDescription !== null) {
      return this._currentLocalDescription
    }
    return this.signalingState === 'stable' ? this.localDescription : null
  }

  get pendingLocalDescription(): RTCSessionDescription | null {
    if (this._pendingLocalDescription !== null) {
      return this._pendingLocalDescription
    }
    const state = this.signalingState
    if (state === 'have-local-offer' || state === 'have-local-pranswer') {
      return this.localDescription
    }
    return null
  }

  get currentRemoteDescription(): RTCSessionDescription | null {
    if (this._currentRemoteDescription !== null) {
      return this._currentRemoteDescription
    }
    return this.signalingState === 'stable' ? this.remoteDescription : null
  }

  get pendingRemoteDescription(): RTCSessionDescription | null {
    if (this._pendingRemoteDescription !== null) {
      return this._pendingRemoteDescription
    }
    const state = this.signalingState
    if (state === 'have-remote-offer' || state === 'have-remote-pranswer') {
      return this.remoteDescription
    }
    return null
  }

  get canTrickleIceCandidates(): boolean | null {
    const remote = this.remoteDescription
    if (remote === null) {
      return null
    }
    return /(?:^|\r?\n)a=ice-options:[^\r\n]*\btrickle\b/.test(remote.sdp)
  }

  getConfiguration(): W3CConfiguration {
    return { ...this.configuration }
  }

  setConfiguration(configuration?: W3CConfiguration): void {
    this.configuration = configuration === undefined ? {} : { ...configuration }
    const maybeNative = this.nativePeerConnection as unknown as {
      setConfiguration?: (cfg: RTCConfiguration) => void
    }
    if (typeof maybeNative.setConfiguration === 'function') {
      maybeNative.setConfiguration(normalizeConfig(configuration))
    }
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
    const latest = this.localDescription
    if (description?.type === 'rollback') {
      this._pendingLocalDescription = null
      return
    }
    if (this.signalingState === 'stable') {
      this._currentLocalDescription = latest
      this._pendingLocalDescription = null
      if (this._pendingRemoteDescription !== null) {
        this._currentRemoteDescription = this._pendingRemoteDescription
        this._pendingRemoteDescription = null
      }
    } else {
      this._pendingLocalDescription = latest
    }
  }

  async setRemoteDescription(description: SessionDescription): Promise<void> {
    await this.nativePeerConnection.setRemoteDescription(description)
    const latest = this.remoteDescription
    if (description.type === 'rollback') {
      this._pendingRemoteDescription = null
      return
    }
    if (this.signalingState === 'stable') {
      this._currentRemoteDescription = latest
      this._pendingRemoteDescription = null
      if (this._pendingLocalDescription !== null) {
        this._currentLocalDescription = this._pendingLocalDescription
        this._pendingLocalDescription = null
      }
    } else {
      this._pendingRemoteDescription = latest
    }
  }

  async addIceCandidate(candidate?: W3CIceCandidateInput): Promise<void> {
    if (candidate === undefined || candidate === null) return
    if (candidate instanceof RTCIceCandidate) {
      if (candidate.candidate === '') return
      await this.nativePeerConnection.addIceCandidate(candidate.toJSON())
      return
    }
    if (candidate.candidate === undefined || candidate.candidate === '') {
      return
    }
    const normalized: IceCandidate = {
      candidate: candidate.candidate,
      sdpMid: candidate.sdpMid === null ? undefined : candidate.sdpMid,
      sdpMLineIndex: candidate.sdpMLineIndex === null ? undefined : candidate.sdpMLineIndex,
    }
    await this.nativePeerConnection.addIceCandidate(normalized)
  }

  restartIce(): void {
    this.nativePeerConnection.restartIce()
  }

  addTrack(track: MediaStreamTrack, ...streams: MediaStream[]): CompatRTCRtpSender {
    this.trackWrappers.set(track.nativeTrack, track)
    const streamIds = streams.map((s) => s.id)
    const nativeSender = this.nativePeerConnection.addTrack(track.nativeTrack, streamIds)
    return this.wrapSender(nativeSender)
  }

  removeTrack(sender: CompatRTCRtpSender | NativeRtpSender): void {
    const nativeSender = sender instanceof CompatRTCRtpSender ? sender.nativeSender : sender
    this.nativePeerConnection.removeTrack(nativeSender)
  }

  addTransceiver(
    trackOrKind: MediaStreamTrack | MediaKind,
    init?: W3CRtpTransceiverInit
  ): CompatRTCRtpTransceiver {
    const target =
      typeof trackOrKind === 'string'
        ? trackOrKind
        : (this.trackWrappers.set(trackOrKind.nativeTrack, trackOrKind), trackOrKind.nativeTrack)
    const nativeTransceiver = this.nativePeerConnection.addTransceiver(
      target,
      normalizeTransceiverInit(init)
    )
    return this.wrapTransceiver(nativeTransceiver)
  }

  getSenders(): CompatRTCRtpSender[] {
    return this.nativePeerConnection.getSenders().map((sender) => this.wrapSender(sender))
  }

  getReceivers(): CompatRTCRtpReceiver[] {
    return this.nativePeerConnection.getReceivers().map((receiver) => this.wrapReceiver(receiver))
  }

  getTransceivers(): CompatRTCRtpTransceiver[] {
    return this.nativePeerConnection
      .getTransceivers()
      .map((transceiver) => this.wrapTransceiver(transceiver))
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
    return new RTCDataChannel(native, normalized)
  }

  async getStats(
    selector?: MediaStreamTrack | null
  ): Promise<Map<string, Record<string, unknown>>> {
    const report = await this.nativePeerConnection.getStats(
      selector === undefined || selector === null ? undefined : selector.nativeTrack
    )
    return flattenStatsReport(report)
  }

  close(): void {
    for (const sub of this.subscriptions) {
      sub.remove()
    }
    this.remoteStreams.clear()
    this.nativePeerConnection.close()
  }

  private wrapTrack(nativeTrack: NativeMediaStreamTrack): MediaStreamTrack {
    let wrapped = this.trackWrappers.get(nativeTrack)
    if (wrapped === undefined) {
      wrapped = new MediaStreamTrack(nativeTrack)
      this.trackWrappers.set(nativeTrack, wrapped)
    }
    return wrapped
  }

  private wrapSender(nativeSender: NativeRtpSender): CompatRTCRtpSender {
    let wrapped = this.senderWrappers.get(nativeSender)
    if (wrapped === undefined) {
      wrapped = new CompatRTCRtpSender(nativeSender, (t) => this.wrapTrack(t))
      this.senderWrappers.set(nativeSender, wrapped)
    }
    return wrapped
  }

  private wrapReceiver(nativeReceiver: NativeRtpReceiver): CompatRTCRtpReceiver {
    let wrapped = this.receiverWrappers.get(nativeReceiver)
    if (wrapped === undefined) {
      wrapped = new CompatRTCRtpReceiver(nativeReceiver, (t) => this.wrapTrack(t))
      this.receiverWrappers.set(nativeReceiver, wrapped)
    }
    return wrapped
  }

  private wrapTransceiver(nativeTransceiver: NativeRtpTransceiver): CompatRTCRtpTransceiver {
    let wrapped = this.transceiverWrappers.get(nativeTransceiver)
    if (wrapped === undefined) {
      wrapped = new CompatRTCRtpTransceiver(
        nativeTransceiver,
        this.wrapSender(nativeTransceiver.sender),
        this.wrapReceiver(nativeTransceiver.receiver),
        (t) => this.wrapTrack(t)
      )
      this.transceiverWrappers.set(nativeTransceiver, wrapped)
    }
    return wrapped
  }
}

export { CompatRTCRtpReceiver, CompatRTCRtpSender, CompatRTCRtpTransceiver }
