import { Android, iOS } from 'nitro-core'
import type { View } from 'nitro-ui-renderer/hybrids'
import type { AndroidRenderMode, VideoDimensions, VideoFit } from './types/VideoViewTypes'

export * from '#nitro/NativeRTCVideoView'

/**
 * Native NitroUI video renderer backed by:
 * - iOS: `AVSampleBufferDisplayLayer` (direct hardware compositor scanout)
 * - Android: shared singleton `EglBase` with selectable `TextureView` or `SurfaceView`
 */
@iOS({ language: 'swift', implementation: { className: 'HybridNativeRTCVideoView' } })
@Android({ language: 'kotlin', implementation: { className: 'HybridNativeRTCVideoView' } })
export declare class NativeRTCVideoView extends View {
  public constructor()

  trackId?: string
  mirror: boolean
  objectFit: VideoFit
  androidRenderMode: AndroidRenderMode

  onFirstFrameRendered?: () => void
  onVideoSizeChanged?: (dimensions: VideoDimensions) => void

  /** Captures the current rendered video frame to a temporary PNG file and returns its file path. */
  captureFrameToFile(): Promise<string>
}
