/**
 * Neural noise-suppression backend linked into the native binary.
 * Numeric enum for zero-overhead Nitro v1 JSI marshaling.
 */
export enum NoiseSuppressionBackend {
  /** No neural noise-suppression native library (`libdeep_filter`) is linked into this build. */
  UNAVAILABLE = 0,
  /** DeepFilterNet3 (`libdeep_filter`) full-band 48 kHz real-time neural speech enhancement. */
  DEEP_FILTER_NET_3 = 1,
}

export interface NoiseSuppressionConfig {
  /**
   * Maximum noise attenuation limit in decibels (`[0, 100]`).
   * Lower values (e.g., `12`–`24`) preserve subtle room ambience; `60`–`100` gives aggressive
   * Discord/Teams-style silence between speech. Defaults to `100`.
   */
  attenuationLimitDb?: number
  /**
   * DeepFilterNet3 post-filter beta in `[0.0, 0.05]`.
   * Higher values slightly increase high-frequency attenuation. Defaults to `0.02`.
   */
  postFilterBeta?: number
  /**
   * Optional filesystem path to a DeepFilterNet3 `.tar.gz` model archive (for example,
   * the low-latency 20ms `DeepFilterNet3_ll_onnx.tar.gz` bundle). Omit to use weights
   * embedded inside `libdeep_filter`.
   */
  modelPath?: string
}

export interface NoiseSuppressionStats {
  /** Total 10ms frames enhanced by the neural backend. */
  processedFrames: number
  /** Total frames passed through untouched (disabled, unsupported sample rate, or backend unavailable). */
  bypassedFrames: number
  /** Frames where the backend returned an error or non-finite output and safely fell back to input. */
  errorFrames: number
  /** Most recent local SNR estimate in dB reported by DeepFilterNet3. */
  lastLocalSnrDb: number
  /** Rolling average per-frame processing time in microseconds (10ms budget = 10,000 us). */
  averageProcessTimeUs: number
}
