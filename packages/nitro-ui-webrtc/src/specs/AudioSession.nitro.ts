import { Android, iOS, type HybridObject } from 'nitro-core'
import type {
  AudioRoute,
  AudioRouteKind,
  AudioSessionConfig,
} from './types/AudioSessionTypes'
import type { ListenerSubscription } from './types/ListenerSubscription'

export * from '#nitro/AudioSession'

/**
 * Cross-platform audio session and output route controller (Speaker, Earpiece, Bluetooth/AirPods, Wired).
 * Supports `manualAudioSession` for clean integration with CallKit and Android Telecom.
 */
@iOS({ language: 'swift', implementation: { className: 'HybridAudioSession' } })
@Android({ language: 'kotlin', implementation: { className: 'HybridAudioSession' } })
export declare class AudioSession extends HybridObject {
  static configure(config: AudioSessionConfig): Promise<void>
  static setActive(active: boolean): Promise<void>
  static getAvailableRoutes(): AudioRoute[]
  static selectRoute(kind: AudioRouteKind): Promise<void>
  static selectRouteById(routeId: string): Promise<void>
  static addOnRouteChangeListener(
    listener: (routes: AudioRoute[]) => void
  ): ListenerSubscription
}
