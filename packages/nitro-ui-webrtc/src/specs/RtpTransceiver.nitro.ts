import { Android, iOS, type HybridObject } from 'nitro-core'
import type { RtpReceiver } from './RtpReceiver.nitro'
import type { RtpSender } from './RtpSender.nitro'
import type { MediaKind } from './types/MediaTypes'
import type { RtpCodecCapability, TransceiverDirection } from './types/RtpTypes'

export * from '#nitro/RtpTransceiver'

/** Unified Plan RTP transceiver pairing an outbound sender with an inbound receiver. */
@iOS({ language: 'swift', implementation: { className: 'HybridRtpTransceiver' } })
@Android({ language: 'kotlin', implementation: { className: 'HybridRtpTransceiver' } })
export declare class RtpTransceiver extends HybridObject {
  readonly mid?: string
  readonly mediaType: MediaKind
  direction: TransceiverDirection
  readonly currentDirection?: TransceiverDirection
  readonly sender: RtpSender
  readonly receiver: RtpReceiver

  /** Overrides the negotiated codec order for this transceiver (e.g., prioritize AV1 / H.265 / H.264 / VP9). */
  setCodecPreferences(codecs: RtpCodecCapability[]): void

  /** Queries hardware & software codecs supported by Chromium for sending `'audio'` or `'video'`. */
  static getSenderCapabilities(kind: MediaKind): RtpCodecCapability[]

  /** Queries hardware & software codecs supported by Chromium for receiving `'audio'` or `'video'`. */
  static getReceiverCapabilities(kind: MediaKind): RtpCodecCapability[]

  /** Queries hardware & software codecs supported by Chromium for `'audio'` or `'video'` (alias for `getSenderCapabilities`). */
  static getCapabilities(kind: MediaKind): RtpCodecCapability[]

  stop(): void
}
