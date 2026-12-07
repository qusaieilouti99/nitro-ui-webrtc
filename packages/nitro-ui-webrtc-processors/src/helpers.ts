import type {
  BackgroundConfig,
  BeautyConfig,
  LightingConfig,
  SegmentationQuality,
  VideoFilterType,
  VideoProcessorCapabilities,
  VideoProcessorConfig,
  VideoProcessorStats,
} from './specs/types/VideoProcessorTypes'

export type VideoTrackOrId = string | { readonly id: string }

export interface BackgroundBlurOptions {
  /** Blur strength (`0` to `1`). Defaults to `0.7`. */
  blurIntensity?: number
  /** Foreground/background matte edge softness (`0` to `1`). Defaults to `0.35`. */
  edgeSoftness?: number
  /** Person segmentation quality/latency tradeoff. Defaults to `'balanced'`. */
  quality?: SegmentationQuality
}

export interface VirtualBackgroundOptions {
  /** Local image file path (absolute path or `file://` URI). */
  imagePath: string
  /** Foreground/background matte edge softness (`0` to `1`). Defaults to `0.35`. */
  edgeSoftness?: number
  /** Person segmentation quality/latency tradeoff. Defaults to `'balanced'`. */
  quality?: SegmentationQuality
}

export interface BackgroundColorOptions {
  /** Hex backdrop color (`#RRGGBB` or `#RGB`). */
  color: string
  /** Foreground/background matte edge softness (`0` to `1`). Defaults to `0.35`. */
  edgeSoftness?: number
  /** Person segmentation quality/latency tradeoff. Defaults to `'balanced'`. */
  quality?: SegmentationQuality
}

/** Minimal native host interface satisfied by `VideoProcessor` (and test doubles). */
export interface VideoProcessorHost {
  setConfig(trackId: string, config: VideoProcessorConfig): void
  getConfig(trackId: string): VideoProcessorConfig
  clearConfig(trackId: string): void
  getCapabilities(): VideoProcessorCapabilities
  getStats(trackId: string): VideoProcessorStats
  resetStats(trackId: string): void
  setFilter(trackId: string, filter: VideoFilterType, intensity?: number): void
  clearFilter(trackId: string): void
  getActiveFilter(trackId: string): VideoFilterType
}

export function resolveTrackId(trackOrId: VideoTrackOrId): string {
  const id = typeof trackOrId === 'string' ? trackOrId : trackOrId.id
  if (!id || id.trim().length === 0) {
    throw new Error('VideoProcessor requires a non-empty VideoTrack id (or "*").')
  }
  return id.trim()
}

export function mergeProcessorConfig(
  current: VideoProcessorConfig,
  patch: Partial<VideoProcessorConfig>
): VideoProcessorConfig {
  const next: VideoProcessorConfig = { ...current }
  if ('background' in patch) {
    if (patch.background === undefined || patch.background.mode === 'none') {
      delete next.background
    } else {
      next.background = patch.background
    }
  }
  if ('lighting' in patch) {
    if (patch.lighting === undefined) {
      delete next.lighting
    } else {
      next.lighting = { ...current.lighting, ...patch.lighting }
    }
  }
  if ('beauty' in patch) {
    if (patch.beauty === undefined || patch.beauty.enabled === false) {
      delete next.beauty
    } else {
      next.beauty = { ...current.beauty, ...patch.beauty }
    }
  }
  if ('filter' in patch) {
    if (patch.filter === undefined || patch.filter === 'none') {
      delete next.filter
      delete next.filterIntensity
    } else {
      next.filter = patch.filter
    }
  }
  if ('filterIntensity' in patch) {
    if (patch.filterIntensity === undefined) {
      delete next.filterIntensity
    } else {
      next.filterIntensity = patch.filterIntensity
    }
  }
  return next
}

export function createVideoProcessorApi(host: VideoProcessorHost) {
  function configureVideoProcessor(
    trackOrId: VideoTrackOrId,
    config: VideoProcessorConfig
  ): void {
    host.setConfig(resolveTrackId(trackOrId), config)
  }

  function updateVideoProcessor(
    trackOrId: VideoTrackOrId,
    patch: Partial<VideoProcessorConfig>
  ): VideoProcessorConfig {
    const trackId = resolveTrackId(trackOrId)
    const merged = mergeProcessorConfig(host.getConfig(trackId), patch)
    host.setConfig(trackId, merged)
    return host.getConfig(trackId)
  }

  function clearVideoProcessor(trackOrId: VideoTrackOrId): void {
    host.clearConfig(resolveTrackId(trackOrId))
  }

  function getVideoProcessorConfig(trackOrId: VideoTrackOrId): VideoProcessorConfig {
    return host.getConfig(resolveTrackId(trackOrId))
  }

  function getVideoProcessorCapabilities(): VideoProcessorCapabilities {
    return host.getCapabilities()
  }

  function getVideoProcessorStats(trackOrId: VideoTrackOrId): VideoProcessorStats {
    return host.getStats(resolveTrackId(trackOrId))
  }

  function resetVideoProcessorStats(trackOrId: VideoTrackOrId): void {
    host.resetStats(resolveTrackId(trackOrId))
  }

  function setBackgroundBlur(
    trackOrId: VideoTrackOrId,
    intensityOrOptions?: number | BackgroundBlurOptions
  ): void {
    const opts: BackgroundBlurOptions =
      typeof intensityOrOptions === 'number'
        ? { blurIntensity: intensityOrOptions }
        : (intensityOrOptions ?? {})
    const background: BackgroundConfig = {
      mode: 'blur',
      blurIntensity: opts.blurIntensity ?? 0.7,
      edgeSoftness: opts.edgeSoftness,
      quality: opts.quality,
    }
    updateVideoProcessor(trackOrId, { background })
  }

  function setVirtualBackground(
    trackOrId: VideoTrackOrId,
    imagePathOrOptions: string | VirtualBackgroundOptions
  ): void {
    const opts: VirtualBackgroundOptions =
      typeof imagePathOrOptions === 'string'
        ? { imagePath: imagePathOrOptions }
        : imagePathOrOptions
    if (!opts.imagePath || opts.imagePath.trim().length === 0) {
      throw new Error('setVirtualBackground requires a non-empty local imagePath.')
    }
    const background: BackgroundConfig = {
      mode: 'image',
      imagePath: opts.imagePath,
      edgeSoftness: opts.edgeSoftness,
      quality: opts.quality,
    }
    updateVideoProcessor(trackOrId, { background })
  }

  function setBackgroundColor(
    trackOrId: VideoTrackOrId,
    colorOrOptions: string | BackgroundColorOptions
  ): void {
    const opts: BackgroundColorOptions =
      typeof colorOrOptions === 'string' ? { color: colorOrOptions } : colorOrOptions
    const background: BackgroundConfig = {
      mode: 'color',
      color: opts.color,
      edgeSoftness: opts.edgeSoftness,
      quality: opts.quality,
    }
    updateVideoProcessor(trackOrId, { background })
  }

  function clearBackgroundEffect(trackOrId: VideoTrackOrId): void {
    updateVideoProcessor(trackOrId, { background: undefined })
  }

  function setLightingAdjustment(
    trackOrId: VideoTrackOrId,
    enabledOrConfig: boolean | LightingConfig
  ): void {
    const lighting: LightingConfig | undefined =
      typeof enabledOrConfig === 'boolean'
        ? enabledOrConfig
          ? { autoLowLight: true }
          : undefined
        : enabledOrConfig
    updateVideoProcessor(trackOrId, { lighting })
  }

  function setBeautyEffect(
    trackOrId: VideoTrackOrId,
    enabledOrConfig: boolean | number | BeautyConfig
  ): void {
    let beauty: BeautyConfig | undefined
    if (typeof enabledOrConfig === 'boolean') {
      beauty = enabledOrConfig ? { enabled: true } : undefined
    } else if (typeof enabledOrConfig === 'number') {
      beauty = enabledOrConfig > 0 ? { enabled: true, smoothing: enabledOrConfig } : undefined
    } else {
      beauty = enabledOrConfig.enabled === false ? undefined : { enabled: true, ...enabledOrConfig }
    }
    updateVideoProcessor(trackOrId, { beauty })
  }

  function applyVideoFilter(
    trackOrId: VideoTrackOrId,
    filter: VideoFilterType,
    intensity?: number
  ): void {
    host.setFilter(resolveTrackId(trackOrId), filter, intensity)
  }

  function clearVideoFilter(trackOrId: VideoTrackOrId): void {
    host.clearFilter(resolveTrackId(trackOrId))
  }

  function getActiveVideoFilter(trackOrId: VideoTrackOrId): VideoFilterType {
    return host.getActiveFilter(resolveTrackId(trackOrId))
  }

  return {
    configureVideoProcessor,
    updateVideoProcessor,
    clearVideoProcessor,
    getVideoProcessorConfig,
    getVideoProcessorCapabilities,
    getVideoProcessorStats,
    resetVideoProcessorStats,
    setBackgroundBlur,
    setVirtualBackground,
    setBackgroundColor,
    clearBackgroundEffect,
    setLightingAdjustment,
    setBeautyEffect,
    applyVideoFilter,
    clearVideoFilter,
    getActiveVideoFilter,
  }
}
