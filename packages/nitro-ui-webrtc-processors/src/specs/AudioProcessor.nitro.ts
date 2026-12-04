import { Android, iOS, type HybridObject } from 'nitro-core'
import type { AudioFilterType } from './types/AudioProcessorTypes'

export * from '#nitro/AudioProcessor'

/**
 * Real-time native PCM16 audio DSP processor pipeline running off NitroUI's single UI thread:
 * - iOS: registers native PCM16 DSP block into `NitroWebRTCTrackRegistry`
 * - Android: registers native PCM16 DSP processor into `WebRTCEngine` (`JavaAudioDeviceModule`)
 *
 * Community plugins (RNNoise, Krisp, custom C++ DSP) can plug into the exact same native hooks.
 */
@iOS({ language: 'swift', implementation: { className: 'HybridAudioProcessor' } })
@Android({ language: 'kotlin', implementation: { className: 'HybridAudioProcessor' } })
export declare class AudioProcessor extends HybridObject {
  /** Applies a real-time DSP filter to a specific `AudioTrack.id` (or `'*'` for all captured audio). */
  static setFilter(trackId: string, filter: AudioFilterType, intensity?: number): void

  /** Removes any active audio DSP filter on `trackId`. */
  static clearFilter(trackId: string): void

  /** Returns the currently active audio DSP filter on `trackId`. */
  static getActiveFilter(trackId: string): AudioFilterType
}
