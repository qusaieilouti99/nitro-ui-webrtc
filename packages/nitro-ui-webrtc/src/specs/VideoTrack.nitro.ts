import { Android, iOS } from 'nitro-core'
import { MediaStreamTrack } from './MediaStreamTrack.nitro'
import type { VideoConstraints, VideoTrackSettings } from './types/MediaTypes'

export * from '#nitro/VideoTrack'

/**
 * A live local or remote video track backed by Chromium libwebrtc.
 * Pass directly to `<RTCVideoView track={videoTrack} />` — no URL string indirection.
 */
@iOS({ language: 'swift', implementation: { className: 'HybridVideoTrack' } })
@Android({ language: 'kotlin', implementation: { className: 'HybridVideoTrack' } })
export declare class VideoTrack extends MediaStreamTrack {
  /** Whether this track is backed by a local camera capturer. */
  readonly isLocal: boolean

  /** Returns current resolved capture/track settings (resolution, fps, facing, zoom, torch). */
  getSettings(): VideoTrackSettings

  /** Switches between front and back cameras on a local video track. */
  switchCamera(): Promise<void>

  /** Updates optical/digital camera zoom factor on a local video track. */
  setZoom(zoom: number): Promise<void>

  /** Toggles the camera flashlight/torch on a local video track. */
  setTorch(enabled: boolean): Promise<void>

  /** Dynamically updates capture constraints (resolution, fps, facing, deviceId). */
  applyConstraints(constraints: VideoConstraints): Promise<void>
}
