import type { DataChannel } from '../specs/DataChannel.nitro'
import type { DataChannelInit, DataChannelState } from '../specs/types/DataChannelTypes'
import type { ListenerSubscription } from '../specs/types/ListenerSubscription'
import { CompatEventTarget, type CompatEvent } from './EventTarget'

export interface RTCMessageEvent extends CompatEvent {
  readonly data: string | ArrayBuffer
}

export interface RTCErrorEvent extends CompatEvent {
  readonly error: Error
}

/** W3C-compatible `RTCDataChannel` backed by NitroUI's zero-copy binary `DataChannel`. */
export class RTCDataChannel extends CompatEventTarget {
  readonly nativeChannel: DataChannel
  readonly maxPacketLifeTime: number | null
  readonly maxRetransmits: number | null
  readonly negotiated: boolean
  binaryType: 'arraybuffer' = 'arraybuffer'

  onopen: ((event: CompatEvent) => void) | null = null
  onclosing: ((event: CompatEvent) => void) | null = null
  onclose: ((event: CompatEvent) => void) | null = null
  onerror: ((event: RTCErrorEvent) => void) | null = null
  onmessage: ((event: RTCMessageEvent) => void) | null = null
  onbufferedamountlow: ((event: CompatEvent) => void) | null = null

  private readonly textSub: ListenerSubscription
  private readonly binarySub: ListenerSubscription
  private readonly stateSub: ListenerSubscription
  private readonly lowSub: ListenerSubscription
  private closedFired = false
  private cleanedUp = false

  constructor(nativeChannel: DataChannel, init?: DataChannelInit) {
    super()
    this.nativeChannel = nativeChannel
    this.maxPacketLifeTime = init?.maxPacketLifeTime ?? null
    this.maxRetransmits = init?.maxRetransmits ?? null
    this.negotiated = init?.negotiated ?? false

    this.textSub = nativeChannel.addOnTextMessageListener((text) => {
      this.emitCompatEvent<RTCMessageEvent>({ type: 'message', data: text }, this.onmessage)
    })

    this.binarySub = nativeChannel.addOnBinaryMessageListener((data) => {
      this.emitCompatEvent<RTCMessageEvent>({ type: 'message', data }, this.onmessage)
    })

    this.stateSub = nativeChannel.addOnStateChangeListener((state) => {
      if (state === 'open') {
        this.emitCompatEvent({ type: 'open' }, this.onopen)
      } else if (state === 'closing') {
        this.emitCompatEvent({ type: 'closing' }, this.onclosing)
      } else if (state === 'closed') {
        if (!this.closedFired) {
          this.closedFired = true
          this.emitCompatEvent({ type: 'close' }, this.onclose)
        }
        this.cleanupSubscriptions()
      }
    })

    this.lowSub = nativeChannel.addOnBufferedAmountLowListener(() => {
      this.emitCompatEvent({ type: 'bufferedamountlow' }, this.onbufferedamountlow)
    })
  }

  get id(): number {
    return this.nativeChannel.id
  }

  get label(): string {
    return this.nativeChannel.label
  }

  get protocol(): string {
    return this.nativeChannel.subprotocol
  }

  get ordered(): boolean {
    return this.nativeChannel.ordered
  }

  get readyState(): DataChannelState {
    return this.nativeChannel.readyState
  }

  get bufferedAmount(): number {
    return this.nativeChannel.bufferedAmount
  }

  get bufferedAmountLowThreshold(): number {
    return this.nativeChannel.bufferedAmountLowThreshold
  }

  set bufferedAmountLowThreshold(value: number) {
    this.nativeChannel.bufferedAmountLowThreshold = value
  }

  send(data: string | ArrayBuffer | ArrayBufferView): void {
    if (typeof data === 'string') {
      this.nativeChannel.sendText(data)
    } else if (data instanceof ArrayBuffer) {
      this.nativeChannel.sendBinary(data)
    } else {
      const slice = data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength)
      this.nativeChannel.sendBinary(slice as ArrayBuffer)
    }
  }

  close(): void {
    // Call native close() FIRST so the 'closed' state transition listener fires onclose / 'close'
    // before subscriptions are cleaned up.
    this.nativeChannel.close()
    if (this.nativeChannel.readyState === 'closed' && this.closedFired) {
      this.cleanupSubscriptions()
    }
  }

  private cleanupSubscriptions(): void {
    if (this.cleanedUp) return
    this.cleanedUp = true
    this.textSub.remove()
    this.binarySub.remove()
    this.stateSub.remove()
    this.lowSub.remove()
  }
}
