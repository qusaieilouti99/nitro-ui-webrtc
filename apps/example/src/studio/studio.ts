import { useEffect, useState, useSyncExternalStore } from 'react'
import { ImageFactory } from 'nitro-ui-renderer/hybrids'
import {
  clearVideoProcessor,
  configureVideoProcessor,
  getVideoProcessorCapabilities,
  getVideoProcessorStats,
  type VideoProcessorCapabilities,
  type VideoProcessorStats,
} from 'nitro-ui-webrtc-processors'
import { STUDIO_DEFAULTS, toProcessorConfig, type StudioState } from './config'

export * from './config'

/** The studio as the screen sees it: what was asked for, and why the last change did not take, if it did not. */
export interface Studio extends StudioState {
  problem: string | undefined
}

/** Kept while the app runs, so the camera looks the same the next time the Call screen opens. */
let current: Studio = { ...STUDIO_DEFAULTS, problem: undefined }
const listeners = new Set<() => void>()

function publish(next: Studio) {
  current = next
  for (const listener of listeners) listener()
}

const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function useStudio(): Studio {
  return useSyncExternalStore(subscribe, () => current)
}

/** Changes one stage. Each stage is merged field by field, so a slider only names what it moved. */
export function setStudio(patch: {
  background?: Partial<StudioState['background']>
  lighting?: Partial<StudioState['lighting']>
  beauty?: Partial<StudioState['beauty']>
  look?: Partial<StudioState['look']>
}) {
  publish({
    background: { ...current.background, ...patch.background },
    lighting: { ...current.lighting, ...patch.lighting },
    beauty: { ...current.beauty, ...patch.beauty },
    look: { ...current.look, ...patch.look },
    problem: undefined,
  })
}

export function resetStudio() {
  publish({ ...STUDIO_DEFAULTS, problem: undefined })
}

export function setStudioProblem(problem: string | undefined) {
  if (current.problem !== problem) publish({ ...current, problem })
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** How long a drag has to rest before the pipeline is swapped. One frame and a bit. */
const SETTLE_MS = 70

/**
 * Keeps a local camera track's pipeline on the studio's settings. Changes are
 * applied once they have settled, so a slider drag is a handful of pipeline
 * swaps, and the pipeline is cleared when the track goes away or the screen
 * closes. A change the native side refuses is reported and the picture keeps
 * its previous pipeline.
 */
export function useStudioPipeline(track: { readonly id: string } | undefined) {
  const studio = useStudio()
  const { background, lighting, beauty, look } = studio

  // Releases the GPU and segmentation state with the track.
  useEffect(() => {
    if (track === undefined) return
    return () => {
      try {
        clearVideoProcessor(track)
      } catch {
        // The track is already gone.
      }
    }
  }, [track])

  useEffect(() => {
    if (track === undefined) return
    const timer = setTimeout(() => {
      try {
        configureVideoProcessor(track, toProcessorConfig({ background, lighting, beauty, look }))
      } catch (error) {
        setStudioProblem(describe(error))
      }
    }, SETTLE_MS)
    return () => clearTimeout(timer)
  }, [track, background, lighting, beauty, look])
}

const NO_CAPABILITIES: VideoProcessorCapabilities = {
  supportsGpuPipeline: false,
  supportsPersonSegmentation: false,
  supportsVirtualBackground: false,
  supportsLowLightEnhancement: false,
  supportsBeauty: false,
  segmentationBackend: 'none',
}

let capabilities: VideoProcessorCapabilities | undefined

/** What this build can do. Read once: it cannot change while the app runs. */
export function studioCapabilities(): VideoProcessorCapabilities {
  if (capabilities === undefined) {
    try {
      capabilities = getVideoProcessorCapabilities()
    } catch {
      capabilities = NO_CAPABILITIES
    }
  }
  return capabilities
}

export function segmentationName(backend: VideoProcessorCapabilities['segmentationBackend']): string {
  return backend === 'apple-vision' ? 'Apple Vision' : backend === 'mlkit-selfie' ? 'ML Kit Selfie' : 'No segmentation'
}

/** Frame timings for a track, read twice a second while `active`. */
export function useStudioStats(track: { readonly id: string } | undefined, active: boolean): VideoProcessorStats | undefined {
  const [stats, setStats] = useState<VideoProcessorStats | undefined>(undefined)
  useEffect(() => {
    if (track === undefined || !active) {
      setStats(undefined)
      return
    }
    const read = () => {
      try {
        setStats(getVideoProcessorStats(track))
      } catch {
        setStats(undefined)
      }
    }
    read()
    const timer = setInterval(read, 500)
    return () => clearInterval(timer)
  }, [track, active])
  return stats
}

/** Scenes painted on the device, so the demo needs no photo in its bundle. Top colour to bottom colour. */
export const SCENES = [
  { name: 'Dusk', stops: [0x1b1f3b, 0x53354a, 0xe0714a, 0xf6c177] },
  { name: 'Paper', stops: [0xf3f0e8, 0xebe5da, 0xe4d5c8, 0xd9c4b0] },
  { name: 'Deep sea', stops: [0x03121f, 0x063447, 0x0b6b6f, 0x49a59a] },
] as const

const scenePaths = new Map<string, string>()
const pendingScenes = new Map<string, Promise<string>>()

function channel(packed: number, shift: number): number {
  return ((packed >> shift) & 0xff) / 255
}

function clampUnit(value: number): number {
  return Math.min(1, Math.max(0, value))
}

/**
 * Paints a scene as a tall gradient and writes it to a temporary file, which is
 * what a virtual background needs: a real path, not an asset name. The gradient
 * is drawn as bands at a small size and left to the scaler to smooth.
 */
export function scenePath(name: string): Promise<string> {
  const known = scenePaths.get(name)
  if (known !== undefined) return Promise.resolve(known)
  const existing = pendingScenes.get(name)
  if (existing !== undefined) return existing
  const scene = SCENES.find((entry) => entry.name === name)
  if (scene === undefined) return Promise.reject(new Error(`There is no scene called ${name}.`))

  const task = (async () => {
    const width = 90
    const height = 160
    const bands = 40
    const { stops } = scene
    let canvas = await ImageFactory.createBlankImageAsync(width, height, false, {
      r: channel(stops[0], 16),
      g: channel(stops[0], 8),
      b: channel(stops[0], 0),
      a: 1,
    })
    for (let band = 0; band < bands; band++) {
      const along = (band / (bands - 1)) * (stops.length - 1)
      const base = Math.min(stops.length - 2, Math.floor(along))
      const from = stops[base]
      const to = stops[base + 1]
      const mix = along - base
      const blend = (shift: number) => clampUnit(channel(from, shift) + (channel(to, shift) - channel(from, shift)) * mix)
      const swatch = await ImageFactory.createBlankImageAsync(2, 2, false, {
        r: blend(16),
        g: blend(8),
        b: blend(0),
        a: 1,
      })
      canvas = await canvas.renderIntoAsync(swatch, 0, (band * height) / bands, width, height / bands + 1)
    }
    const path = await canvas.saveToTemporaryFileAsync('png')
    scenePaths.set(name, path)
    return path
  })()

  pendingScenes.set(name, task)
  task.then(
    () => pendingScenes.delete(name),
    () => pendingScenes.delete(name)
  )
  return task
}
