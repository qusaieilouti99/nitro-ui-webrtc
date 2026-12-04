import type { MediaStreamTrack as NativeMediaStreamTrack } from '../specs/MediaStreamTrack.nitro'
import type { ListenerSubscription } from '../specs/types/ListenerSubscription'
import type { MediaKind, TrackReadyState } from '../specs/types/MediaTypes'
import { CompatEventTarget, type CompatEvent } from './EventTarget'

/**
 * W3C-compatible `MediaStreamTrack` wrapping a NitroUI WebRTC `MediaStreamTrack` HybridObject.
 * Access `.nativeTrack` to pass directly into `<RTCVideoView track={...} />`.
 */
export class MediaStreamTrack extends CompatEventTarget {
  readonly nativeTrack: NativeMediaStreamTrack
  onended: ((event: CompatEvent) => void) | null = null
  onmute: ((event: CompatEvent) => void) | null = null
  onunmute: ((event: CompatEvent) => void) | null = null

  private readonly endedSub: ListenerSubscription
  private readonly muteSub: ListenerSubscription

  constructor(nativeTrack: NativeMediaStreamTrack) {
    super()
    this.nativeTrack = nativeTrack
    this.endedSub = nativeTrack.addOnEndedListener(() => {
      const event: CompatEvent = { type: 'ended' }
      if (this.onended !== null) this.onended(event)
      this.dispatchEvent(event)
    })
    this.muteSub = nativeTrack.addOnMuteChangeListener((muted) => {
      const event: CompatEvent = { type: muted ? 'mute' : 'unmute' }
      if (muted && this.onmute !== null) this.onmute(event)
      if (!muted && this.onunmute !== null) this.onunmute(event)
      this.dispatchEvent(event)
    })
  }

  get id(): string {
    return this.nativeTrack.id
  }

  get kind(): MediaKind {
    return this.nativeTrack.kind
  }

  get label(): string {
    return this.nativeTrack.label
  }

  get muted(): boolean {
    return this.nativeTrack.muted
  }

  get readyState(): TrackReadyState {
    return this.nativeTrack.readyState
  }

  get enabled(): boolean {
    return this.nativeTrack.enabled
  }

  set enabled(value: boolean) {
    this.nativeTrack.enabled = value
  }

  stop(): void {
    this.endedSub.remove()
    this.muteSub.remove()
    this.nativeTrack.stop()
  }
}
