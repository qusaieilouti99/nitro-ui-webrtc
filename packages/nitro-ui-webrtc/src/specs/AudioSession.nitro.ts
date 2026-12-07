import { Android, iOS, type HybridObject, type Int64 } from 'nitro-core'
import type {
  AudioRoute,
  AudioRouteKind,
  AudioSessionConfig,
} from './types/AudioSessionTypes'
import type { ListenerSubscription } from './types/ListenerSubscription'

export * from '#nitro/AudioSession'

/**
 * Cross-platform audio session and output route controller (Speaker, Earpiece, Bluetooth/AirPods, Wired).
 * Supports `manualAudioSession` for clean integration with CallKit and Android Telecom,
 * plus optional `NitroAudioBridge` (`NWA1`) attachment for post-AEC native audio processing.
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

  /**
   * Returns `true` when the linked Chromium WebRTC engine exposes ABI-stable
   * `NitroAudioBridge` (`NWA1`) post-AEC capture processing hooks.
   */
  static isNativeAudioProcessingSupported(): boolean

  /**
   * Attaches an opaque `NitroAudioBridge` (`NWA1`) token registered via
   * `nitro_webrtc_register_audio_bridge()` to Chromium's audio pipeline.
   * Pass `0n` to detach the active audio bridge.
   */
  static setNativeAudioBridge(handle: Int64): void
}
