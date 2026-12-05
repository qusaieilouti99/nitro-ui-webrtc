import { Android, iOS, type HybridObject } from 'nitro-core'
import type { AudioFilterType } from './types/AudioProcessorTypes'

export * from '#nitro/AudioProcessor'

/**
 * Native PCM16 audio DSP processor registry.
 *
 * **Important:** Default Chromium builds do not mutate outbound microphone PCM in-place via
 * monitoring callbacks. Check `AudioProcessor.isInPlaceAudioProcessingSupported` at runtime;
 * in-place pre-Opus DSP requires linking a Chromium engine built with the
 * `NitroAudioProcessingBridge` (`CustomProcessing`) hook.
 */
@iOS({ language: 'swift', implementation: { className: 'HybridAudioProcessor' } })
@Android({ language: 'kotlin', implementation: { className: 'HybridAudioProcessor' } })
export declare class AudioProcessor extends HybridObject {
  /**
   * True only when the linked native WebRTC engine routes outbound capture PCM through
   * in-place `CustomProcessing` DSP hooks before Opus encoding.
   */
  static readonly isInPlaceAudioProcessingSupported: boolean

  /** Registers a DSP filter for `trackId` (or `'*'` for all captured audio). */
  static setFilter(trackId: string, filter: AudioFilterType, intensity?: number): void

  /** Removes any active audio DSP filter on `trackId`. */
  static clearFilter(trackId: string): void

  /** Returns the currently active audio DSP filter on `trackId`. */
  static getActiveFilter(trackId: string): AudioFilterType
}
