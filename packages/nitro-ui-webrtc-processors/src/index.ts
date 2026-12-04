import { VideoProcessor } from './specs/VideoProcessor.nitro'
import type { VideoFilterType } from './specs/types/VideoProcessorTypes'

export { AudioProcessor } from './specs/AudioProcessor.nitro'
export { VideoProcessor } from './specs/VideoProcessor.nitro'
export type { AudioFilterType } from './specs/types/AudioProcessorTypes'
export type { VideoFilterType } from './specs/types/VideoProcessorTypes'

export type VideoTrackOrId = string | { readonly id: string }

function resolveTrackId(trackOrId: VideoTrackOrId): string {
  return typeof trackOrId === 'string' ? trackOrId : trackOrId.id
}

/**
 * Applies a pre-encode GPU video filter to a local `VideoTrack` (or `'*'` for all local tracks).
 * Because processing runs inside the camera capture pipeline before Chromium encodes,
 * both the local `<RTCVideoView>` preview and remote WebRTC peers receive the filtered stream.
 */
export function applyVideoFilter(
  trackOrId: VideoTrackOrId,
  filter: VideoFilterType,
  intensity?: number
): void {
  VideoProcessor.setFilter(resolveTrackId(trackOrId), filter, intensity)
}

/** Removes any active pre-encode GPU video filter from a local `VideoTrack` (or `'*'`). */
export function clearVideoFilter(trackOrId: VideoTrackOrId): void {
  VideoProcessor.clearFilter(resolveTrackId(trackOrId))
}

/** Returns the active pre-encode GPU video filter for a local `VideoTrack` (or `'*'`). */
export function getActiveVideoFilter(trackOrId: VideoTrackOrId): VideoFilterType {
  return VideoProcessor.getActiveFilter(resolveTrackId(trackOrId))
}
