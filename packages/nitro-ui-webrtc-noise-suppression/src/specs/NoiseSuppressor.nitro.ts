import { Android, iOS, type HybridObject, type Int64 } from 'nitro-core'
import type {
  NoiseSuppressionBackend,
  NoiseSuppressionConfig,
  NoiseSuppressionStats,
} from './types/NoiseSuppressionTypes'

export * from '#nitro/NoiseSuppressor'

/**
 * Shared C++20 post-AEC neural noise suppressor backed by `NitroAudioBridge` (`NWA1`).
 * Runs identically on iOS and Android on Chromium's audio processing thread after Echo
 * Cancellation (AEC) and before Opus encoding — never touching JavaScript on the hot path.
 */
@iOS({
  language: 'c++',
  implementation: {
    className: 'HybridNoiseSuppressor',
    include: '<NitroWebRTCNoiseSuppression/HybridNoiseSuppressor.hpp>',
  },
})
@Android({
  language: 'c++',
  implementation: {
    className: 'HybridNoiseSuppressor',
    include: '<NitroWebRTCNoiseSuppression/HybridNoiseSuppressor.hpp>',
  },
})
export declare class NoiseSuppressor extends HybridObject {
  public constructor(config?: NoiseSuppressionConfig)

  /** Active neural engine compiled into this binary. */
  readonly backend: NoiseSuppressionBackend

  /** True when the neural backend (`libdeep_filter`) initialized successfully and can enhance audio. */
  readonly isReady: boolean

  /** Enables or bypasses neural noise suppression live without detaching the bridge. */
  enabled: boolean

  /** Maximum noise attenuation limit in decibels (`[0, 100]`). */
  attenuationLimitDb: number

  /** DeepFilterNet3 post-filter beta (`[0.0, 0.05]`). */
  postFilterBeta: number

  /**
   * Returns an opaque `NitroAudioBridge` (`NWA1`) token registered in `NitroWebRTCSPI`.
   * Attach via `attachNoiseSuppressor(AudioSession, suppressor)` or `AudioSession.setNativeAudioBridge(handle)`.
   */
  getNativeAudioBridgeHandle(): Int64

  /**
   * Processes one 48 kHz mono float32 frame (`480` samples = 10ms, normalized to `[-1.0, 1.0]`)
   * synchronously for offline testing or benchmarking.
   */
  processFrame(pcmFloat32: ArrayBuffer): ArrayBuffer

  getStats(): NoiseSuppressionStats
  resetStats(): void
}
