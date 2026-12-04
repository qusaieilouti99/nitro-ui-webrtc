import type { DataChannel } from '../specs/DataChannel.nitro'
import type { DataChannelState } from '../specs/types/DataChannelTypes'
import type { ListenerSubscription } from '../specs/types/ListenerSubscription'
import { CompatEventTarget, type CompatEvent } from './EventTarget'

export interface RTCMessageEvent extends CompatEvent {
  readonly data: string | ArrayBuffer
}

/** W3C-compatible `RTCDataChannel` backed by NitroUI's zero-copy binary `DataChannel`. */
export class RTCDataChannel extends CompatEventTarget {
  readonly nativeChannel: DataChannel
  binaryType: 'arraybuffer' = 'arraybuffer'

  onopen: ((event: CompatEvent) => void) | null = null
  onclose: ((event: CompatEvent) => void) | null = null
  onmessage: ((event: RTCMessageEvent) => void) | null = null
  onbufferedamountlow: ((event: CompatEvent) => void) | null = null

  private readonly textSub: ListenerSubscription
  private readonly binarySub: ListenerSubscription
  private readonly stateSub: ListenerSubscription
  private readonly lowSub: ListenerSubscription

  constructor(nativeChannel: DataChannel) {
    super()
    this.nativeChannel = nativeChannel

    this.textSub = nativeChannel.addOnTextMessageListener((text) => {
      const event: RTCMessageEvent = { type: 'message', data: text }
      if (this.onmessage !== null) this.onmessage(event)
      this.dispatchEvent(event)
    })

    this.binarySub = nativeChannel.addOnBinaryMessageListener((data) => {
      const event: RTCMessageEvent = { type: 'message', data }
      if (this.onmessage !== null) this.onmessage(event)
      this.dispatchEvent(event)
    })

    this.stateSub = nativeChannel.addOnStateChangeListener((state) => {
      if (state === 'open') {
        const event: CompatEvent = { type: 'open' }
        if (this.onopen !== null) this.onopen(event)
        this.dispatchEvent(event)
      } else if (state === 'closed') {
        const event: CompatEvent = { type: 'close' }
        if (this.onclose !== null) this.onclose(event)
        this.dispatchEvent(event)
      }
    })

    this.lowSub = nativeChannel.addOnBufferedAmountLowListener(() => {
      const event: CompatEvent = { type: 'bufferedamountlow' }
      if (this.onbufferedamountlow !== null) this.onbufferedamountlow(event)
      this.dispatchEvent(event)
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
    this.textSub.remove()
    this.binarySub.remove()
    this.stateSub.remove()
    this.lowSub.remove()
    this.nativeChannel.close()
  }
}
