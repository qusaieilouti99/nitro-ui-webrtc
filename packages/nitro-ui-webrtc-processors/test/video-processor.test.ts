import { describe, expect, it } from 'bun:test'
import {
  createVideoProcessorApi,
  mergeProcessorConfig,
  resolveTrackId,
  type VideoProcessorHost,
} from '../src/helpers'
import type {
  VideoFilterType,
  VideoProcessorCapabilities,
  VideoProcessorConfig,
  VideoProcessorStats,
} from '../src/specs/types/VideoProcessorTypes'

function makeMockHost(): {
  host: VideoProcessorHost
  configs: Map<string, VideoProcessorConfig>
  resetCalls: string[]
} {
  const configs = new Map<string, VideoProcessorConfig>()
  const resetCalls: string[] = []
  const caps: VideoProcessorCapabilities = {
    supportsGpuPipeline: true,
    supportsPersonSegmentation: true,
    supportsVirtualBackground: true,
    supportsLowLightEnhancement: true,
    supportsBeauty: true,
    segmentationBackend: 'apple-vision',
  }
  const host: VideoProcessorHost = {
    setConfig(trackId, config) {
      if (!config.background && !config.lighting && !config.beauty && (!config.filter || config.filter === 'none')) {
        configs.delete(trackId)
      } else {
        configs.set(trackId, config)
      }
    },
    getConfig(trackId) {
      return configs.get(trackId) ?? {}
    },
    clearConfig(trackId) {
      configs.delete(trackId)
    },
    getCapabilities() {
      return caps
    },
    getStats(_trackId): VideoProcessorStats {
      return {
        processedFrames: 120,
        droppedFrames: 1,
        averageProcessTimeMs: 4.2,
        averageSegmentationTimeMs: 2.1,
        detectedLuma: 0.34,
        appliedLowLightBoost: 0.15,
      }
    },
    resetStats(trackId) {
      resetCalls.push(trackId)
    },
    setFilter(trackId, filter, intensity) {
      const current = configs.get(trackId) ?? {}
      if (filter === 'none') {
        const next = { ...current }
        delete next.filter
        delete next.filterIntensity
        this.setConfig(trackId, next)
      } else {
        this.setConfig(trackId, {
          ...current,
          filter,
          filterIntensity: intensity ?? 0.85,
        })
      }
    },
    clearFilter(trackId) {
      this.setFilter(trackId, 'none')
    },
    getActiveFilter(trackId): VideoFilterType {
      return configs.get(trackId)?.filter ?? 'none'
    },
  }
  return { host, configs, resetCalls }
}

describe('nitro-ui-webrtc-processors composable pipeline helpers', () => {
  it('validates and trims track IDs from strings or track objects', () => {
    expect(resolveTrackId('track-1')).toBe('track-1')
    expect(resolveTrackId({ id: ' track-2 ' })).toBe('track-2')
    expect(resolveTrackId('*')).toBe('*')
    expect(() => resolveTrackId('')).toThrow(/non-empty/)
    expect(() => resolveTrackId('   ')).toThrow(/non-empty/)
    expect(() => resolveTrackId({ id: '' })).toThrow(/non-empty/)
  })

  it('composes background blur, low-light lighting, beauty, and creative filter independently', () => {
    const { host, configs } = makeMockHost()
    const api = createVideoProcessorApi(host)
    const track = { id: 'cam-front' }

    api.setBackgroundBlur(track, { blurIntensity: 0.8, edgeSoftness: 0.4, quality: 'fast' })
    api.setLightingAdjustment(track, { autoLowLight: true, warmth: 0.25 })
    api.setBeautyEffect(track, { smoothing: 0.5, brighten: 0.2 })
    api.applyVideoFilter(track, 'vivid', 0.4)

    expect(api.getVideoProcessorConfig(track)).toEqual({
      background: {
        mode: 'blur',
        blurIntensity: 0.8,
        edgeSoftness: 0.4,
        quality: 'fast',
      },
      lighting: {
        autoLowLight: true,
        warmth: 0.25,
      },
      beauty: {
        enabled: true,
        smoothing: 0.5,
        brighten: 0.2,
      },
      filter: 'vivid',
      filterIntensity: 0.4,
    })

    // Clearing only the background preserves lighting, beauty, and creative filter.
    api.clearBackgroundEffect(track)
    expect(api.getVideoProcessorConfig(track).background).toBeUndefined()
    expect(api.getVideoProcessorConfig(track).lighting?.autoLowLight).toBe(true)
    expect(api.getVideoProcessorConfig(track).beauty?.smoothing).toBe(0.5)
    expect(api.getActiveVideoFilter(track)).toBe('vivid')

    // Clearing only the creative filter leaves lighting and beauty intact.
    api.clearVideoFilter(track)
    expect(api.getActiveVideoFilter(track)).toBe('none')
    expect(api.getVideoProcessorConfig(track).lighting?.autoLowLight).toBe(true)

    // Clearing the whole processor removes everything.
    api.clearVideoProcessor(track)
    expect(configs.has('cam-front')).toBe(false)
    expect(api.getVideoProcessorConfig(track)).toEqual({})
  })

  it('supports shorthand helpers for background blur, virtual background, color, low-light, and beauty', () => {
    const { host } = makeMockHost()
    const api = createVideoProcessorApi(host)

    api.setBackgroundBlur('t1', 0.6)
    expect(api.getVideoProcessorConfig('t1').background).toEqual({
      mode: 'blur',
      blurIntensity: 0.6,
      edgeSoftness: undefined,
      quality: undefined,
    })

    api.setVirtualBackground('t1', '/tmp/studio.jpg')
    expect(api.getVideoProcessorConfig('t1').background).toEqual({
      mode: 'image',
      imagePath: '/tmp/studio.jpg',
      edgeSoftness: undefined,
      quality: undefined,
    })
    expect(() => api.setVirtualBackground('t1', '   ')).toThrow(/imagePath/)

    api.setBackgroundColor('t1', '#1e293b')
    expect(api.getVideoProcessorConfig('t1').background?.mode).toBe('color')
    expect(api.getVideoProcessorConfig('t1').background?.color).toBe('#1e293b')

    api.setLightingAdjustment('t1', true)
    expect(api.getVideoProcessorConfig('t1').lighting).toEqual({ autoLowLight: true })
    api.setLightingAdjustment('t1', false)
    expect(api.getVideoProcessorConfig('t1').lighting).toBeUndefined()

    api.setBeautyEffect('t1', 0.55)
    expect(api.getVideoProcessorConfig('t1').beauty).toEqual({ enabled: true, smoothing: 0.55 })
    api.setBeautyEffect('t1', 0)
    expect(api.getVideoProcessorConfig('t1').beauty).toBeUndefined()
  })

  it('merges partial lighting and beauty updates without dropping sibling fields', () => {
    const next = mergeProcessorConfig(
      {
        background: { mode: 'blur', blurIntensity: 0.7 },
        lighting: { autoLowLight: true, warmth: 0.2 },
        beauty: { enabled: true, smoothing: 0.4 },
        filter: 'vivid',
        filterIntensity: 0.5,
      },
      { lighting: { contrast: 0.15 }, beauty: { brighten: 0.25 } }
    )
    expect(next.background).toEqual({ mode: 'blur', blurIntensity: 0.7 })
    expect(next.lighting).toEqual({ autoLowLight: true, warmth: 0.2, contrast: 0.15 })
    expect(next.beauty).toEqual({ enabled: true, smoothing: 0.4, brighten: 0.25 })
    expect(next.filter).toBe('vivid')
    expect(next.filterIntensity).toBe(0.5)

    // Background mode 'none' and filter 'none' remove those stages cleanly.
    const removed = mergeProcessorConfig(next, {
      background: { mode: 'none' },
      filter: 'none',
      beauty: { enabled: false },
    })
    expect(removed.background).toBeUndefined()
    expect(removed.filter).toBeUndefined()
    expect(removed.filterIntensity).toBeUndefined()
    expect(removed.beauty).toBeUndefined()
    expect(removed.lighting).toEqual({ autoLowLight: true, warmth: 0.2, contrast: 0.15 })
  })

  it('exposes capabilities, stats, and resetStats cleanly', () => {
    const { host, resetCalls } = makeMockHost()
    const api = createVideoProcessorApi(host)

    expect(api.getVideoProcessorCapabilities().segmentationBackend).toBe('apple-vision')
    expect(api.getVideoProcessorStats({ id: 't9' }).processedFrames).toBe(120)
    api.resetVideoProcessorStats({ id: 't9' })
    expect(resetCalls).toEqual(['t9'])
  })
})
