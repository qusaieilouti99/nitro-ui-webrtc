import { createVideoProcessorApi } from './helpers'
import { VideoProcessor } from './specs/VideoProcessor.nitro'

export { VideoProcessor } from './specs/VideoProcessor.nitro'
export type {
  BackgroundBlurOptions,
  BackgroundColorOptions,
  VideoProcessorHost,
  VideoTrackOrId,
  VirtualBackgroundOptions,
} from './helpers'
export type {
  BackgroundConfig,
  BackgroundMode,
  BeautyConfig,
  LightingConfig,
  SegmentationBackend,
  SegmentationQuality,
  VideoFilterType,
  VideoProcessorCapabilities,
  VideoProcessorConfig,
  VideoProcessorStats,
} from './specs/types/VideoProcessorTypes'

const api = createVideoProcessorApi(VideoProcessor)

/**
 * Replaces the full pre-encode video processing pipeline for a local `VideoTrack` (or `'*'`).
 * Background blur/virtual background, low-light enhancement, skin smoothing, and creative filters
 * can all run together in a single GPU pass chain before Chromium encodes.
 */
export const configureVideoProcessor = api.configureVideoProcessor

/**
 * Merges a partial configuration update into the currently active pipeline on `trackOrId`
 * without disturbing other stages (for example, toggling low-light boost while keeping background blur).
 */
export const updateVideoProcessor = api.updateVideoProcessor

/** Removes all active video processing stages on `trackOrId` and releases GPU/ML resources. */
export const clearVideoProcessor = api.clearVideoProcessor

/** Returns the active video processor configuration for `trackOrId`. */
export const getVideoProcessorConfig = api.getVideoProcessorConfig

/** Returns what this platform build supports and which segmentation backend it uses. */
export const getVideoProcessorCapabilities = api.getVideoProcessorCapabilities

/** Returns live frame timing, segmentation timing, and low-light telemetry for `trackOrId`. */
export const getVideoProcessorStats = api.getVideoProcessorStats

/** Resets accumulated processing stats for `trackOrId`. */
export const resetVideoProcessorStats = api.resetVideoProcessorStats

/**
 * Enables person-segmented portrait background blur on a local `VideoTrack` (or `'*'`),
 * preserving any active lighting, beauty, or creative filter settings.
 */
export const setBackgroundBlur = api.setBackgroundBlur

/**
 * Replaces the background behind the person with a local image file (`file://` URI or absolute path),
 * preserving any active lighting, beauty, or creative filter settings.
 */
export const setVirtualBackground = api.setVirtualBackground

/**
 * Replaces the background behind the person with a solid studio color (`#RRGGBB` or `#RGB`),
 * preserving any active lighting, beauty, or creative filter settings.
 */
export const setBackgroundColor = api.setBackgroundColor

/** Clears only the background effect while keeping lighting, beauty, and creative filter stages intact. */
export const clearBackgroundEffect = api.clearBackgroundEffect

/**
 * Configures automatic low-light boost and/or studio color grading on a local `VideoTrack` (or `'*'`),
 * preserving any active background, beauty, or creative filter settings.
 */
export const setLightingAdjustment = api.setLightingAdjustment

/**
 * Configures edge-preserving skin smoothing ("Touch up my appearance") on a local `VideoTrack` (or `'*'`),
 * preserving any active background, lighting, or creative filter settings.
 */
export const setBeautyEffect = api.setBeautyEffect

/**
 * Applies a pre-encode GPU creative filter to a local `VideoTrack` (or `'*'` for all local tracks).
 * Preserves any active background, lighting, or beauty stages.
 */
export const applyVideoFilter = api.applyVideoFilter

/** Removes the active creative filter from a local `VideoTrack` (or `'*'`). */
export const clearVideoFilter = api.clearVideoFilter

/** Returns the active creative filter for a local `VideoTrack` (or `'*'`). */
export const getActiveVideoFilter = api.getActiveVideoFilter
