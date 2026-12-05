export interface CompatEvent {
  readonly type: string
  target?: unknown
  currentTarget?: unknown
}

export interface CompatEventListenerObject<T extends CompatEvent = CompatEvent> {
  handleEvent(event: T): void
}

export type CompatEventListener<T extends CompatEvent = CompatEvent> =
  | ((event: T) => void)
  | CompatEventListenerObject<T>

export interface CompatEventListenerOptions {
  once?: boolean
  capture?: boolean
  passive?: boolean
}

function tryAssignEventField(
  event: CompatEvent,
  key: 'target' | 'currentTarget',
  value: unknown
): void {
  if (Object.isFrozen(event)) return
  const desc = Object.getOwnPropertyDescriptor(event, key)
  if (desc !== undefined) {
    if (desc.writable === false && desc.set === undefined) return
  } else if (!Object.isExtensible(event)) {
    return
  }
  try {
    ;(event as unknown as Record<string, unknown>)[key] = value
  } catch {
    // Ignore non-writable/sealed event objects.
  }
}

/** Minimal, Static-Hermes-friendly W3C EventTarget implementation without DOM dependencies. */
export class CompatEventTarget {
  private readonly listeners = new Map<string, Map<CompatEventListener<CompatEvent>, boolean>>()

  addEventListener<T extends CompatEvent>(
    type: string,
    listener: CompatEventListener<T> | null | undefined,
    options?: boolean | CompatEventListenerOptions
  ): void {
    if (listener === null || listener === undefined) return
    let bucket = this.listeners.get(type)
    if (bucket === undefined) {
      bucket = new Map()
      this.listeners.set(type, bucket)
    }
    const key = listener as CompatEventListener<CompatEvent>
    if (!bucket.has(key)) {
      const once = typeof options === 'object' && options !== null && options.once === true
      bucket.set(key, once)
    }
  }

  removeEventListener<T extends CompatEvent>(
    type: string,
    listener: CompatEventListener<T> | null | undefined,
    _options?: boolean | CompatEventListenerOptions
  ): void {
    if (listener === null || listener === undefined) return
    const bucket = this.listeners.get(type)
    if (bucket !== undefined) {
      bucket.delete(listener as CompatEventListener<CompatEvent>)
      if (bucket.size === 0) {
        this.listeners.delete(type)
      }
    }
  }

  dispatchEvent(event: CompatEvent): boolean {
    if (event.target === undefined) {
      tryAssignEventField(event, 'target', this)
    }
    tryAssignEventField(event, 'currentTarget', this)

    const bucket = this.listeners.get(event.type)
    if (bucket !== undefined) {
      for (const [listener, once] of Array.from(bucket.entries())) {
        if (once) {
          bucket.delete(listener)
        }
        if (typeof listener === 'function') {
          listener(event)
        } else {
          listener.handleEvent(event)
        }
      }
      if (bucket.size === 0) {
        this.listeners.delete(event.type)
      }
    }
    return true
  }

  protected emitCompatEvent<T extends CompatEvent>(
    event: T,
    handler: ((event: T) => void) | null
  ): boolean {
    if (event.target === undefined) {
      tryAssignEventField(event, 'target', this)
    }
    tryAssignEventField(event, 'currentTarget', this)
    if (handler !== null) {
      handler(event)
    }
    return this.dispatchEvent(event)
  }
}
