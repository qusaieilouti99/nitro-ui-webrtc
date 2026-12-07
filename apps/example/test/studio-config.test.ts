import { describe, expect, test } from 'bun:test'
import { LOOKS, STUDIO_COLORS, STUDIO_DEFAULTS, activeStages, isAdjustable, toProcessorConfig, type StudioState } from '../src/studio/config'

/** The defaults with some stages changed. */
function studio(patch: { [K in keyof StudioState]?: Partial<StudioState[K]> }): StudioState {
  return {
    background: { ...STUDIO_DEFAULTS.background, ...patch.background },
    lighting: { ...STUDIO_DEFAULTS.lighting, ...patch.lighting },
    beauty: { ...STUDIO_DEFAULTS.beauty, ...patch.beauty },
    look: { ...STUDIO_DEFAULTS.look, ...patch.look },
  }
}

describe('Video Studio config', () => {
  test('nothing switched on is an empty config, which clears the pipeline', () => {
    expect(toProcessorConfig(STUDIO_DEFAULTS)).toEqual({})
    expect(activeStages(STUDIO_DEFAULTS)).toEqual({ background: false, lighting: false, beauty: false, look: false })
  })

  test('portrait blur carries its strength, edge and quality', () => {
    const config = toProcessorConfig(studio({ background: { mode: 'blur', blur: 0.9, edge: 0.2, quality: 'fast' } }))
    expect(config).toEqual({ background: { mode: 'blur', blurIntensity: 0.9, edgeSoftness: 0.2, quality: 'fast' } })
  })

  test('a studio colour is sent as the chosen hex', () => {
    for (const hex of STUDIO_COLORS) {
      const config = toProcessorConfig(studio({ background: { mode: 'color', color: hex } }))
      expect(config.background?.mode).toBe('color')
      expect(config.background?.color).toBe(hex)
      expect(config.background?.imagePath).toBeUndefined()
    }
  })

  test('a scene with no file yet stays out of the pipeline', () => {
    const waiting = studio({ background: { mode: 'image' } })
    expect(activeStages(waiting).background).toBe(false)
    expect(toProcessorConfig(waiting)).toEqual({})

    const painted = toProcessorConfig(studio({ background: { mode: 'image', imagePath: '/tmp/scene.png' } }))
    expect(painted.background).toMatchObject({ mode: 'image', imagePath: '/tmp/scene.png' })
  })

  test('lighting is active for the automatic lift or any manual offset', () => {
    expect(activeStages(studio({ lighting: { auto: true } })).lighting).toBe(true)
    expect(activeStages(studio({ lighting: { warmth: -0.3 } })).lighting).toBe(true)
    expect(activeStages(studio({ lighting: { strength: 1 } })).lighting).toBe(false)

    const config = toProcessorConfig(studio({ lighting: { auto: true, strength: 0.5, exposure: 0.1, contrast: -0.2, warmth: 0.3 } }))
    expect(config.lighting).toEqual({ autoLowLight: true, lowLightStrength: 0.5, exposure: 0.1, contrast: -0.2, warmth: 0.3 })
  })

  test('touch-up is only sent while it is switched on', () => {
    expect(toProcessorConfig(studio({ beauty: { smoothing: 1, brighten: 1 } })).beauty).toBeUndefined()
    expect(toProcessorConfig(studio({ beauty: { enabled: true, smoothing: 0.6, brighten: 0.2 } })).beauty).toEqual({
      enabled: true,
      smoothing: 0.6,
      brighten: 0.2,
    })
  })

  test('adjustable looks keep their strength and fixed looks are drawn in full', () => {
    expect(toProcessorConfig(studio({ look: { filter: 'sepia', strength: 0.4 } }))).toEqual({ filter: 'sepia', filterIntensity: 0.4 })
    expect(toProcessorConfig(studio({ look: { filter: 'noir', strength: 0.4 } }))).toEqual({ filter: 'noir', filterIntensity: 1 })
    expect(toProcessorConfig(studio({ look: { filter: 'invert', strength: 0.1 } })).filterIntensity).toBe(1)
    for (const look of LOOKS) expect(isAdjustable(look.filter)).toBe(look.adjustable)
  })

  test('every stage composes into one config', () => {
    const config = toProcessorConfig(
      studio({
        background: { mode: 'blur' },
        lighting: { auto: true },
        beauty: { enabled: true },
        look: { filter: 'vivid' },
      })
    )
    expect(Object.keys(config).sort()).toEqual(['background', 'beauty', 'filter', 'filterIntensity', 'lighting'])
  })
})
