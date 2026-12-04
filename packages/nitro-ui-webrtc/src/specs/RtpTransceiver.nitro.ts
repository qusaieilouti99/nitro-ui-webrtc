import { Android, iOS, type HybridObject } from 'nitro-core'
import type { RtpReceiver } from './RtpReceiver.nitro'
import type { RtpSender } from './RtpSender.nitro'
import type { MediaKind } from './types/MediaTypes'
import type { TransceiverDirection } from './types/RtpTypes'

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

  stop(): void
}
