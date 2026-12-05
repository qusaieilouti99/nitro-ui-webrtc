import {
  RtpTransceiver as NativeRtpTransceiver,
  type DegradationPreference,
  type MediaKind,
  type MediaStreamTrack as NativeMediaStreamTrack,
  type RTCStatsEntry,
  type RTCStatsReport,
  type RtpCodecCapability,
  type RtpEncodingParameters,
  type RtpReceiver as NativeRtpReceiver,
  type RtpSendParameters,
  type RtpSender as NativeRtpSender,
  type TransceiverDirection,
} from 'nitro-ui-webrtc'
import { MediaStreamTrack } from './MediaStreamTrack'

export interface W3CRtpEncodingParameters {
  rid?: string
  active?: boolean
  maxBitrate?: number
  maxBitrateBps?: number
  maxFramerate?: number
  scaleResolutionDownBy?: number
  scalabilityMode?: string
}

export interface W3CRtpHeaderExtensionParameter {
  uri: string
  id: number
  encrypted?: boolean
}

export interface W3CRtcpParameters {
  cname: string
  reducedSize: boolean
}

export interface W3CRtpSendParameters {
  transactionId: string
  codecs: RtpCodecCapability[]
  headerExtensions: W3CRtpHeaderExtensionParameter[]
  rtcp: W3CRtcpParameters
  encodings: W3CRtpEncodingParameters[]
  degradationPreference?: DegradationPreference
}

export interface RTCRtpCapabilities {
  codecs: RtpCodecCapability[]
  headerExtensions: Array<{ uri: string }>
}

export type TrackWrapperResolver = (nativeTrack: NativeMediaStreamTrack) => MediaStreamTrack

interface DirectionalRtpTransceiverStatic {
  getCapabilities(kind: MediaKind): RtpCodecCapability[]
  getSenderCapabilities?(kind: MediaKind): RtpCodecCapability[]
  getReceiverCapabilities?(kind: MediaKind): RtpCodecCapability[]
}

export function flattenStatsEntry(entry: RTCStatsEntry): Record<string, unknown> {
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

export function flattenStatsReport(report: RTCStatsReport): Map<string, Record<string, unknown>> {
  const map = new Map<string, Record<string, unknown>>()
  for (const entry of report.entries) {
    map.set(entry.id, flattenStatsEntry(entry))
  }
  return map
}

export function toNativeEncodingParameters(
  encoding: W3CRtpEncodingParameters
): RtpEncodingParameters {
  const native: RtpEncodingParameters = {
    active: encoding.active === undefined ? true : encoding.active,
  }
  if (encoding.rid !== undefined) native.rid = encoding.rid
  const maxBitrateBps =
    encoding.maxBitrate !== undefined ? encoding.maxBitrate : encoding.maxBitrateBps
  if (maxBitrateBps !== undefined) native.maxBitrateBps = maxBitrateBps
  if (encoding.maxFramerate !== undefined) native.maxFramerate = encoding.maxFramerate
  if (encoding.scaleResolutionDownBy !== undefined) {
    native.scaleResolutionDownBy = encoding.scaleResolutionDownBy
  }
  if (encoding.scalabilityMode !== undefined) native.scalabilityMode = encoding.scalabilityMode
  return native
}

function toW3CEncodingParameters(encoding: RtpEncodingParameters): W3CRtpEncodingParameters {
  const w3c: W3CRtpEncodingParameters = {
    active: encoding.active,
  }
  if (encoding.rid !== undefined) w3c.rid = encoding.rid
  if (encoding.maxBitrateBps !== undefined) w3c.maxBitrate = encoding.maxBitrateBps
  if (encoding.maxFramerate !== undefined) w3c.maxFramerate = encoding.maxFramerate
  if (encoding.scaleResolutionDownBy !== undefined) {
    w3c.scaleResolutionDownBy = encoding.scaleResolutionDownBy
  }
  if (encoding.scalabilityMode !== undefined) w3c.scalabilityMode = encoding.scalabilityMode
  return w3c
}

function queryCapabilities(
  kind: MediaKind,
  role: 'sender' | 'receiver'
): RTCRtpCapabilities | null {
  if (kind !== 'audio' && kind !== 'video') {
    return null
  }
  const transceiverStatic = NativeRtpTransceiver as unknown as DirectionalRtpTransceiverStatic
  let codecs: RtpCodecCapability[]
  if (role === 'sender' && typeof transceiverStatic.getSenderCapabilities === 'function') {
    codecs = transceiverStatic.getSenderCapabilities(kind)
  } else if (
    role === 'receiver' &&
    typeof transceiverStatic.getReceiverCapabilities === 'function'
  ) {
    codecs = transceiverStatic.getReceiverCapabilities(kind)
  } else {
    codecs = transceiverStatic.getCapabilities(kind)
  }
  return {
    codecs,
    headerExtensions: [],
  }
}

/** W3C-compatible `RTCRtpSender` wrapping NitroUI's `RtpSender`. */
export class CompatRTCRtpSender {
  readonly nativeSender: NativeRtpSender
  private readonly resolveTrack: TrackWrapperResolver
  private cachedTrack: MediaStreamTrack | null = null
  private transactionCounter = 0

  constructor(nativeSender: NativeRtpSender, resolveTrack?: TrackWrapperResolver) {
    this.nativeSender = nativeSender
    this.resolveTrack = resolveTrack ?? ((native) => new MediaStreamTrack(native))
  }

  get id(): string {
    return this.nativeSender.id
  }

  get supportsNativeFrameEncryption(): boolean {
    return this.nativeSender.supportsNativeFrameEncryption
  }

  get track(): MediaStreamTrack | null {
    const native = this.nativeSender.track
    if (native === undefined) {
      this.cachedTrack = null
      return null
    }
    if (this.cachedTrack !== null && this.cachedTrack.nativeTrack === native) {
      return this.cachedTrack
    }
    this.cachedTrack = this.resolveTrack(native)
    return this.cachedTrack
  }

  async replaceTrack(withTrack: MediaStreamTrack | null): Promise<void> {
    await this.nativeSender.replaceTrack(withTrack === null ? undefined : withTrack.nativeTrack)
    this.cachedTrack = withTrack
  }

  getParameters(): W3CRtpSendParameters {
    const native = this.nativeSender.getParameters()
    this.transactionCounter += 1
    return {
      transactionId: `tx-${this.nativeSender.id}-${this.transactionCounter}`,
      codecs: [],
      headerExtensions: [],
      rtcp: { cname: '', reducedSize: true },
      encodings: native.encodings.map(toW3CEncodingParameters),
      degradationPreference: native.degradationPreference,
    }
  }

  async setParameters(parameters: W3CRtpSendParameters): Promise<void> {
    const nativeParams: RtpSendParameters = {
      encodings: parameters.encodings.map(toNativeEncodingParameters),
      degradationPreference: parameters.degradationPreference,
    }
    await this.nativeSender.setParameters(nativeParams)
  }

  async getStats(): Promise<Map<string, Record<string, unknown>>> {
    const report = await this.nativeSender.getStats()
    return flattenStatsReport(report)
  }

  static getCapabilities(kind: MediaKind): RTCRtpCapabilities | null {
    return queryCapabilities(kind, 'sender')
  }
}

/** W3C-compatible `RTCRtpReceiver` wrapping NitroUI's `RtpReceiver`. */
export class CompatRTCRtpReceiver {
  readonly nativeReceiver: NativeRtpReceiver
  private readonly resolveTrack: TrackWrapperResolver
  private cachedTrack: MediaStreamTrack | null = null

  constructor(nativeReceiver: NativeRtpReceiver, resolveTrack?: TrackWrapperResolver) {
    this.nativeReceiver = nativeReceiver
    this.resolveTrack = resolveTrack ?? ((native) => new MediaStreamTrack(native))
  }

  get id(): string {
    return this.nativeReceiver.id
  }

  get supportsNativeFrameDecryption(): boolean {
    return this.nativeReceiver.supportsNativeFrameDecryption
  }

  get track(): MediaStreamTrack {
    const native = this.nativeReceiver.track
    if (native === undefined) {
      return this.cachedTrack as MediaStreamTrack
    }
    if (this.cachedTrack !== null && this.cachedTrack.nativeTrack === native) {
      return this.cachedTrack
    }
    this.cachedTrack = this.resolveTrack(native)
    return this.cachedTrack
  }

  async getStats(): Promise<Map<string, Record<string, unknown>>> {
    const report = await this.nativeReceiver.getStats()
    return flattenStatsReport(report)
  }

  static getCapabilities(kind: MediaKind): RTCRtpCapabilities | null {
    return queryCapabilities(kind, 'receiver')
  }
}

/** W3C-compatible `RTCRtpTransceiver` wrapping NitroUI's `RtpTransceiver`. */
export class CompatRTCRtpTransceiver {
  readonly nativeTransceiver: NativeRtpTransceiver
  readonly sender: CompatRTCRtpSender
  readonly receiver: CompatRTCRtpReceiver

  constructor(
    nativeTransceiver: NativeRtpTransceiver,
    sender?: CompatRTCRtpSender,
    receiver?: CompatRTCRtpReceiver,
    resolveTrack?: TrackWrapperResolver
  ) {
    this.nativeTransceiver = nativeTransceiver
    this.sender = sender ?? new CompatRTCRtpSender(nativeTransceiver.sender, resolveTrack)
    this.receiver = receiver ?? new CompatRTCRtpReceiver(nativeTransceiver.receiver, resolveTrack)
  }

  get mid(): string | null {
    return this.nativeTransceiver.mid === undefined ? null : this.nativeTransceiver.mid
  }

  get direction(): TransceiverDirection {
    return this.nativeTransceiver.direction
  }

  set direction(value: TransceiverDirection) {
    this.nativeTransceiver.direction = value
  }

  get currentDirection(): TransceiverDirection | null {
    return this.nativeTransceiver.currentDirection === undefined
      ? null
      : this.nativeTransceiver.currentDirection
  }

  get stopped(): boolean {
    return (
      this.nativeTransceiver.currentDirection === 'stopped' ||
      this.nativeTransceiver.direction === 'stopped'
    )
  }

  setCodecPreferences(codecs: RtpCodecCapability[]): void {
    this.nativeTransceiver.setCodecPreferences(codecs)
  }

  stop(): void {
    this.nativeTransceiver.stop()
  }
}

export {
  CompatRTCRtpSender as RTCRtpSender,
  CompatRTCRtpReceiver as RTCRtpReceiver,
  CompatRTCRtpTransceiver as RTCRtpTransceiver,
}
