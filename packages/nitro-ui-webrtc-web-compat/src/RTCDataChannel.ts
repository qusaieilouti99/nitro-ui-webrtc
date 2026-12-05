import type {
  DataChannel,
  DataChannelInit,
  DataChannelState,
  ListenerSubscription,
} from 'nitro-ui-webrtc'
import {
  CompatEventTarget,
  type CompatEvent,
  type CompatEventListener,
  type CompatEventListenerOptions,
} from './EventTarget'

export interface RTCMessageEvent extends CompatEvent {
  readonly data: string | ArrayBuffer
}

export interface RTCErrorEvent extends CompatEvent {
  readonly error: Error
}

/** @internal */
export const EMIT_OPEN_IF_NEEDED = Symbol('nitroWebRTC.emitOpenIfNeeded')

function createInvalidStateError(message: string): Error {
  const err = new Error(message)
  err.name = 'InvalidStateError'
  return err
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
  onbufferedamountlow: ((event: CompatEvent) => void) | null = null

  private _onmessage: ((event: RTCMessageEvent) => void) | null = null
  private textSub: ListenerSubscription | null = null
  private binarySub: ListenerSubscription | null = null
  private messageListenersAttached = false
  private readonly stateSub: ListenerSubscription
  private readonly lowSub: ListenerSubscription
  private emittedOpen = false
  private emittedClose = false
  private cleanedUp = false

  constructor(nativeChannel: DataChannel, init?: DataChannelInit) {
    super()
    this.nativeChannel = nativeChannel
    this.maxPacketLifeTime = init?.maxPacketLifeTime ?? null
    this.maxRetransmits = init?.maxRetransmits ?? null
    this.negotiated = init?.negotiated ?? false

    // NOTE: Do NOT subscribe text/binary message listeners eagerly here!
    // Native DataChannel buffers incoming messages until the first message listener attaches;
    // subscribing lazily when `onmessage` or `addEventListener('message', ...)` is attached
    // preserves pre-listener FIFO buffering.

    this.stateSub = nativeChannel.addOnStateChangeListener((state) => {
      if (this.cleanedUp) return
      if (state === 'open') {
        if (!this.emittedOpen) {
          this.emittedOpen = true
          this.emitCompatEvent({ type: 'open' }, this.onopen)
        }
      } else if (state === 'closing') {
        this.emitCompatEvent({ type: 'closing' }, this.onclosing)
      } else if (state === 'closed') {
        if (!this.emittedClose) {
          this.emittedClose = true
          this.emitCompatEvent({ type: 'close' }, this.onclose)
        }
        this.cleanupSubscriptions()
      }
    })

    this.lowSub = nativeChannel.addOnBufferedAmountLowListener(() => {
      if (this.cleanedUp) return
      this.emitCompatEvent({ type: 'bufferedamountlow' }, this.onbufferedamountlow)
    })
  }

  get onmessage(): ((event: RTCMessageEvent) => void) | null {
    return this._onmessage
  }

  set onmessage(handler: ((event: RTCMessageEvent) => void) | null) {
    this._onmessage = handler
    if (handler !== null) {
      this.ensureMessageListenersAttached()
    }
  }

  override addEventListener<T extends CompatEvent>(
    type: string,
    listener: CompatEventListener<T> | null | undefined,
    options?: boolean | CompatEventListenerOptions
  ): void {
    super.addEventListener(type, listener, options)
    if (type === 'message' && listener !== null && listener !== undefined) {
      this.ensureMessageListenersAttached()
    }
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
    if (this.readyState !== 'open') {
      throw createInvalidStateError("RTCDataChannel.readyState is not 'open'")
    }
    let sent: boolean
    if (typeof data === 'string') {
      sent = this.nativeChannel.sendText(data)
    } else if (data instanceof ArrayBuffer) {
      sent = this.nativeChannel.sendBinary(data)
    } else if (data.buffer instanceof ArrayBuffer) {
      if (data.byteOffset === 0 && data.byteLength === data.buffer.byteLength) {
        sent = this.nativeChannel.sendBinary(data.buffer)
      } else {
        sent = this.nativeChannel.sendBinary(
          data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength)
        )
      }
    } else {
      const copy = new Uint8Array(data.byteLength)
      copy.set(new Uint8Array(data.buffer, data.byteOffset, data.byteLength))
      sent = this.nativeChannel.sendBinary(copy.buffer)
    }
    if (!sent) {
      const err = new Error(
        'RTCDataChannel.send() failed: native DataChannel could not queue payload'
      )
      err.name = 'OperationError'
      throw err
    }
  }

  /** @internal */
  [EMIT_OPEN_IF_NEEDED](): void {
    if (this.cleanedUp || this.emittedOpen || this.nativeChannel.readyState !== 'open') {
      return
    }
    this.emittedOpen = true
    this.emitCompatEvent({ type: 'open' }, this.onopen)
  }

  close(): void {
    const wasAlreadyClosed = this.nativeChannel.readyState === 'closed'
    // Call native close() FIRST so implementations that emit 'closing'/'closed'
    // synchronously still fire them in order before subscriptions are cleaned up.
    this.nativeChannel.close()
    this.cleanupSubscriptions()
    // Real native iOS/Android DataChannel.close() clears listeners before closing, so
    // synthesize the 'close' event once if native did not emit a 'closed' transition.
    if (!wasAlreadyClosed && !this.emittedClose) {
      this.emittedClose = true
      this.emitCompatEvent({ type: 'close' }, this.onclose)
    }
  }

  private ensureMessageListenersAttached(): void {
    if (this.cleanedUp || this.messageListenersAttached) {
      return
    }
    this.messageListenersAttached = true

    const textSub = this.nativeChannel.addOnTextMessageListener((text) => {
      if (this.cleanedUp) return
      this.emitCompatEvent<RTCMessageEvent>({ type: 'message', data: text }, this._onmessage)
    })
    if (this.cleanedUp) {
      textSub.remove()
      return
    }
    this.textSub = textSub

    const binarySub = this.nativeChannel.addOnBinaryMessageListener((data) => {
      if (this.cleanedUp) return
      this.emitCompatEvent<RTCMessageEvent>({ type: 'message', data }, this._onmessage)
    })
    if (this.cleanedUp) {
      binarySub.remove()
      return
    }
    this.binarySub = binarySub
  }

  private cleanupSubscriptions(): void {
    if (this.cleanedUp) return
    this.cleanedUp = true
    this.textSub?.remove()
    this.textSub = null
    this.binarySub?.remove()
    this.binarySub = null
    this.stateSub.remove()
    this.lowSub.remove()
  }
}
