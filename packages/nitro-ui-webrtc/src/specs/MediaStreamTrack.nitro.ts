import { Android, iOS, type HybridObject } from 'nitro-core'
import type { ListenerSubscription } from './types/ListenerSubscription'
import type { MediaKind, TrackReadyState } from './types/MediaTypes'

export * from '#nitro/MediaStreamTrack'

/**
 * Base HybridObject representing a single live or ended media track (audio or video).
 * Subclassed natively by {@link VideoTrack} and {@link AudioTrack}.
 */
@iOS({
  language: 'swift',
  allowMultipleImplementations: true,
  allowInheritance: true,
})
@Android({
  language: 'kotlin',
  allowMultipleImplementations: true,
  allowInheritance: true,
})
export declare class MediaStreamTrack extends HybridObject {
  protected constructor()

  readonly id: string
  readonly kind: MediaKind
  readonly label: string
  readonly muted: boolean
  readonly readyState: TrackReadyState
  enabled: boolean

  stop(): void
  addOnEndedListener(listener: () => void): ListenerSubscription
  addOnMuteChangeListener(listener: (muted: boolean) => void): ListenerSubscription
}
