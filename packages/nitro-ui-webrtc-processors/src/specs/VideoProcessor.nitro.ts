import { Android, iOS, type HybridObject } from 'nitro-core'
import type { VideoFilterType } from './types/VideoProcessorTypes'

export * from '#nitro/VideoProcessor'

/**
 * Real-time native video frame processor pipeline running pre-encode on the camera stream:
 * - iOS: Metal `CIContext` + `CVPixelBufferPool` GPU filters
 * - Android: fast direct YUV/I420 native frame filters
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
