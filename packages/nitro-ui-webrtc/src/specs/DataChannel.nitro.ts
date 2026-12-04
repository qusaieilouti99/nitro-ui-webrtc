import { Android, iOS, type HybridObject } from 'nitro-core'
import type { DataChannelState } from './types/DataChannelTypes'
import type { ListenerSubscription } from './types/ListenerSubscription'

export * from '#nitro/DataChannel'

/**
 * SCTP WebRTC DataChannel with zero-copy binary `ArrayBuffer` transport (no Base64 encoding),
 * zero-allocation separate text/binary listeners, and automatic pre-listener message buffering.
 */
@iOS({ language: 'swift', implementation: { className: 'HybridDataChannel' } })
@Android({ language: 'kotlin', implementation: { className: 'HybridDataChannel' } })
export declare class DataChannel extends HybridObject {
  readonly id: number
  readonly label: string
  readonly subprotocol: string
  readonly ordered: boolean
  readonly readyState: DataChannelState
  readonly bufferedAmount: number
  bufferedAmountLowThreshold: number

  /** Sends a UTF-8 text message over the data channel. */
  sendText(text: string): boolean

  /** Sends a binary ArrayBuffer directly over SCTP without Base64 conversion. */
  sendBinary(data: ArrayBuffer): boolean

  addOnTextMessageListener(listener: (text: string) => void): ListenerSubscription
  addOnBinaryMessageListener(listener: (data: ArrayBuffer) => void): ListenerSubscription
  addOnStateChangeListener(listener: (state: DataChannelState) => void): ListenerSubscription
  addOnBufferedAmountLowListener(listener: () => void): ListenerSubscription

  close(): void
}
