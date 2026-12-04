export interface CompatEvent {
  readonly type: string
}

export type CompatEventListener<T extends CompatEvent = CompatEvent> = (event: T) => void

/** Minimal, Static-Hermes-friendly W3C EventTarget implementation without DOM dependencies. */
export class CompatEventTarget {
  private readonly listeners = new Map<string, Set<CompatEventListener<CompatEvent>>>()

  addEventListener<T extends CompatEvent>(type: string, listener: CompatEventListener<T>): void {
    let bucket = this.listeners.get(type)
    if (bucket === undefined) {
      bucket = new Set()
      this.listeners.set(type, bucket)
    }
    bucket.add(listener as CompatEventListener<CompatEvent>)
  }

  removeEventListener<T extends CompatEvent>(type: string, listener: CompatEventListener<T>): void {
    const bucket = this.listeners.get(type)
    if (bucket !== undefined) {
      bucket.delete(listener as CompatEventListener<CompatEvent>)
    }
  }

  dispatchEvent(event: CompatEvent): boolean {
    const bucket = this.listeners.get(event.type)
    if (bucket !== undefined) {
      for (const listener of Array.from(bucket)) {
        listener(event)
      }
    }
    return true
  }
}
