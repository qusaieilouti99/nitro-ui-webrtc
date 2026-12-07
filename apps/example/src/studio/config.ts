import type { SegmentationQuality, VideoFilterType, VideoProcessorConfig } from 'nitro-ui-webrtc-processors'

/**
 * Everything the Video Studio can set, kept as plain values. This file has no
 * native imports, so the mapping to a processor config can be tested on its own.
 */
export interface StudioState {
  background: {
    mode: 'none' | 'blur' | 'color' | 'image'
    /** 0 to 1. */
    blur: number
    /** 0 to 1, shared by every background mode. */
    edge: number
    /** iOS only. Android has a single model. */
    quality: SegmentationQuality
    color: string
    /** A file on this device. Unset until one has been made or picked. */
    imagePath: string | undefined
    /** Which source `imagePath` came from, so the panel can mark it. */
    imageSource: string | undefined
  }
  lighting: {
    auto: boolean
    /** 0 to 1. The most the automatic lift may add. */
    strength: number
    /** -1 to 1. */
    exposure: number
    contrast: number
    warmth: number
  }
  beauty: { enabled: boolean; smoothing: number; brighten: number }
  look: { filter: VideoFilterType; strength: number }
}

export const STUDIO_COLORS = ['#0F172A', '#1E293B', '#064E3B', '#3B0764', '#00B140'] as const

/**
 * `adjustable` looks take a strength. Noir and Invert are a single treatment:
 * Core Image draws them with no strength at all, so they are fixed everywhere.
 */
export const LOOKS: readonly { filter: VideoFilterType; name: string; adjustable: boolean }[] = [
  { filter: 'none', name: 'Original', adjustable: false },
  { filter: 'noir', name: 'Noir', adjustable: false },
  { filter: 'sepia', name: 'Sepia', adjustable: true },
  { filter: 'vivid', name: 'Vivid', adjustable: true },
  { filter: 'blur', name: 'Blur', adjustable: true },
  { filter: 'pixelate', name: 'Pixelate', adjustable: true },
  { filter: 'invert', name: 'Invert', adjustable: false },
]

export const STUDIO_DEFAULTS: StudioState = {
  background: { mode: 'none', blur: 0.7, edge: 0.35, quality: 'balanced', color: STUDIO_COLORS[0], imagePath: undefined, imageSource: undefined },
  lighting: { auto: false, strength: 0.65, exposure: 0, contrast: 0, warmth: 0 },
  beauty: { enabled: false, smoothing: 0.45, brighten: 0.15 },
  look: { filter: 'none', strength: 0.8 },
}

export function isAdjustable(filter: VideoFilterType): boolean {
  return LOOKS.find((entry) => entry.filter === filter)?.adjustable ?? false
}

/** Which of the four stages are doing something. */
export function activeStages(state: StudioState): { background: boolean; lighting: boolean; beauty: boolean; look: boolean } {
  const { background, lighting, beauty, look } = state
  return {
    background: background.mode !== 'none' && (background.mode !== 'image' || background.imagePath !== undefined),
    lighting: lighting.auto || lighting.exposure !== 0 || lighting.contrast !== 0 || lighting.warmth !== 0,
    beauty: beauty.enabled,
    look: look.filter !== 'none',
  }
}

/**
 * The whole pipeline as one config, for `configureVideoProcessor`. Stages that
 * are off are left out, and a config with no stage at all clears the pipeline.
 */
export function toProcessorConfig(state: StudioState): VideoProcessorConfig {
  const active = activeStages(state)
  const config: VideoProcessorConfig = {}
  const { background, lighting, beauty, look } = state

  if (active.background) {
    const shared = { edgeSoftness: background.edge, quality: background.quality }
    if (background.mode === 'blur') config.background = { mode: 'blur', blurIntensity: background.blur, ...shared }
    else if (background.mode === 'color') config.background = { mode: 'color', color: background.color, ...shared }
    else config.background = { mode: 'image', imagePath: background.imagePath, ...shared }
  }
  if (active.lighting) {
    config.lighting = {
      autoLowLight: lighting.auto,
      lowLightStrength: lighting.strength,
      exposure: lighting.exposure,
      contrast: lighting.contrast,
      warmth: lighting.warmth,
    }
  }
  if (active.beauty) config.beauty = { enabled: true, smoothing: beauty.smoothing, brighten: beauty.brighten }
  if (active.look) {
    config.filter = look.filter
    // A fixed look is drawn in full, so it comes out the same on iOS and Android.
    config.filterIntensity = isAdjustable(look.filter) ? look.strength : 1
  }
  return config
}
