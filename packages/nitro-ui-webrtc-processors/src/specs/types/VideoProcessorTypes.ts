export type VideoFilterType =
  | 'none'
  | 'blur'
  | 'noir'
  | 'sepia'
  | 'pixelate'
  | 'vivid'
  | 'invert'

export type BackgroundMode = 'none' | 'blur' | 'image' | 'color'

export type SegmentationQuality = 'fast' | 'balanced'

export type SegmentationBackend = 'none' | 'apple-vision' | 'mlkit-selfie'

export interface BackgroundConfig {
  /** Background effect mode. Defaults to `'none'`. */
  mode: BackgroundMode
  /** Portrait blur strength (`0` to `1`) for `mode: 'blur'`. Defaults to `0.7`. */
  blurIntensity?: number
  /** Local image file path (absolute path or `file://` URI) for `mode: 'image'`. */
  imagePath?: string
  /** Hex backdrop color (`#RRGGBB` or `#RGB`) for `mode: 'color'`. Defaults to `'#111827'`. */
  color?: string
  /** Foreground/background matte edge softness (`0` to `1`). Defaults to `0.35`. */
  edgeSoftness?: number
  /** Person segmentation quality/latency tradeoff. Defaults to `'balanced'`. */
  quality?: SegmentationQuality
}

export interface LightingConfig {
  /** Automatically lift dark rooms using a highlight-safe shadow curve. Defaults to `false`. */
  autoLowLight?: boolean
  /** Maximum strength of automatic low-light boost (`0` to `1`). Defaults to `0.65`. */
  lowLightStrength?: number
  /** Manual exposure bias (`-1` to `1`, `0` = neutral). Defaults to `0`. */
  exposure?: number
  /** Manual contrast adjustment (`-1` to `1`, `0` = neutral). Defaults to `0`. */
  contrast?: number
  /** Color temperature warmth (`-1` cool to `1` warm, `0` = neutral). Defaults to `0`. */
  warmth?: number
  /** Color saturation adjustment (`-1` to `1`, `0` = neutral). Defaults to `0`. */
  saturation?: number
}

export interface BeautyConfig {
  /** Enable edge-preserving skin smoothing ("Touch up my appearance"). Defaults to `true` when a `beauty` object is passed; set `false` to disable. */
  enabled?: boolean
  /** Smoothing strength (`0` to `1`). Defaults to `0.45`. */
  smoothing?: number
  /** Subtle facial brightness lift (`0` to `1`). Defaults to `0.15`. */
  brighten?: number
}

export interface VideoProcessorConfig {
  /** Person-segmented background blur, virtual background image, or solid backdrop. */
  background?: BackgroundConfig
  /** Automatic low-light enhancement and manual studio color grading. */
  lighting?: LightingConfig
  /** Edge-preserving skin smoothing and subtle brighten ("Touch up my appearance"). */
  beauty?: BeautyConfig
  /** Optional creative color/stylized look applied after segmentation and lighting. */
  filter?: VideoFilterType
  /** Strength (`0` to `1`) of `filter`. Defaults to `0.85`. */
  filterIntensity?: number
}

export interface VideoProcessorCapabilities {
  readonly supportsGpuPipeline: boolean
  readonly supportsPersonSegmentation: boolean
  readonly supportsVirtualBackground: boolean
  readonly supportsLowLightEnhancement: boolean
  readonly supportsBeauty: boolean
  readonly segmentationBackend: SegmentationBackend
}

export interface VideoProcessorStats {
  readonly processedFrames: number
  readonly droppedFrames: number
  readonly averageProcessTimeMs: number
  readonly averageSegmentationTimeMs: number
  readonly detectedLuma: number
  readonly appliedLowLightBoost: number
}
