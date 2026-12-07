import { Android, iOS, type HybridObject } from 'nitro-core'
import type {
  VideoFilterType,
  VideoProcessorCapabilities,
  VideoProcessorConfig,
  VideoProcessorStats,
} from './types/VideoProcessorTypes'

export * from '#nitro/VideoProcessor'

/**
 * Real-time native video frame processor pipeline running pre-encode on local video streams:
 * - iOS: Apple Vision person segmentation + Metal-backed CoreImage (`CIContext`) + pooled `CVPixelBufferPool`
 * - Android: ML Kit Selfie Segmentation (`STREAM_MODE`) + multi-pass OpenGL ES 2.0/3.0 GPU shaders with CPU I420 fallback
 *
 * Both the local preview and remote WebRTC peers receive the processed frames at full frame rate
 * without touching the JavaScript UI thread.
 */
@iOS({ language: 'swift', implementation: { className: 'HybridVideoProcessor' } })
@Android({ language: 'kotlin', implementation: { className: 'HybridVideoProcessor' } })
export declare class VideoProcessor extends HybridObject {
  /**
   * Configures the composable pre-encode video processing pipeline for `trackId` (or `'*'` for all
   * local video tracks). Passing an empty/no-op config clears processing and releases GPU/ML state.
   */
  static setConfig(trackId: string, config: VideoProcessorConfig): void

  /** Returns the active video processor configuration for `trackId`. */
  static getConfig(trackId: string): VideoProcessorConfig

  /** Removes all active video processing on `trackId` and releases GPU/ML resources. */
  static clearConfig(trackId: string): void

  /** Returns runtime device/platform video processing capabilities. */
  static getCapabilities(): VideoProcessorCapabilities

  /** Returns live frame processing, segmentation, and low-light telemetry for `trackId`. */
  static getStats(trackId: string): VideoProcessorStats

  /** Resets accumulated processing counters for `trackId`. */
  static resetStats(trackId: string): void

  /** Applies a creative filter to `trackId` (or `'*'`), preserving any active background/lighting/beauty stages. */
  static setFilter(trackId: string, filter: VideoFilterType, intensity?: number): void

  /** Removes the active creative filter on `trackId` (and tears down the pipeline if no other stage is active). */
  static clearFilter(trackId: string): void

  /** Returns the currently active creative filter on `trackId`. */
  static getActiveFilter(trackId: string): VideoFilterType
}
