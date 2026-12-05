import { Android, iOS, type HybridObject } from 'nitro-core'
import type { VideoFilterType } from './types/VideoProcessorTypes'

export * from '#nitro/VideoProcessor'

/**
 * Real-time native video frame processor pipeline running pre-encode on local video streams:
 * - iOS: Metal-backed CoreImage (`CIContext`) + pooled `CVPixelBufferPool` GPU filters
 * - Android: OpenGL ES 2.0/3.0 GPU shader pipeline with pooled FBOs and CPU I420 fallback
 *
 * Both the local preview and remote WebRTC peers receive the processed frames at full frame rate
 * without touching the JavaScript UI thread.
 */
@iOS({ language: 'swift', implementation: { className: 'HybridVideoProcessor' } })
@Android({ language: 'kotlin', implementation: { className: 'HybridVideoProcessor' } })
export declare class VideoProcessor extends HybridObject {
  /** Applies a real-time filter to a specific `VideoTrack.id` (or `'*'` for all local video tracks). */
  static setFilter(trackId: string, filter: VideoFilterType, intensity?: number): void

  /** Removes any active filter on `trackId`. */
  static clearFilter(trackId: string): void

  /** Returns the currently active filter on `trackId`. */
  static getActiveFilter(trackId: string): VideoFilterType
}
