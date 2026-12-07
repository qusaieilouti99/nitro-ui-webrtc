import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { AudioSession } from 'nitro-ui-webrtc'
import {
  NoiseSuppressionBackend,
  NoiseSuppressor,
  attachNoiseSuppressor,
  isNativeNoiseSuppressionSupported,
  type NoiseSuppressionStats,
  type NoiseSuppressorAttachment,
} from 'nitro-ui-webrtc-noise-suppression'

/** What this build can do about noise, worked out once. */
export interface DenoiseSupport {
  /** The linked Chromium has the `NWA1` audio bridge hooks. */
  hooks: boolean
  /** `libdeep_filter` is linked and its model loaded. */
  ready: boolean
  backend: 'DeepFilterNet3' | 'Unavailable'
  /** Both of the above, so a suppressor can be attached. */
  usable: boolean
  /** Why not, in a sentence, when it is not usable. */
  reason: string | undefined
}

export interface DenoiseSettings {
  enabled: boolean
  /** The most the model may take away, in dB. */
  attenuationDb: number
  postFilterBeta: number
}

export const ATTENUATION_PRESETS = [
  { value: '18', db: 18, label: 'Natural', note: 'Keeps some room tone.' },
  { value: '40', db: 40, label: 'Balanced', note: 'Quiet, without sounding gated.' },
  { value: '80', db: 80, label: 'Studio', note: 'Silence between words.' },
  { value: '100', db: 100, label: 'Max', note: 'No limit on what is removed.' },
] as const

export const POST_FILTERS = [
  { value: '0', beta: 0, label: '0.00' },
  { value: '0.02', beta: 0.02, label: '0.02' },
  { value: '0.05', beta: 0.05, label: '0.05' },
] as const

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

let support: DenoiseSupport | undefined

/**
 * Asks the engine for its hooks and loads the model once to see whether it is
 * there. The probe suppressor is disposed straight away and never attached.
 */
export function denoiseSupport(): DenoiseSupport {
  if (support !== undefined) return support
  let hooks = false
  let ready = false
  let linked = false
  let failure: string | undefined
  try {
    hooks = isNativeNoiseSuppressionSupported(AudioSession)
  } catch (error) {
    failure = describe(error)
  }
  try {
    const probe = new NoiseSuppressor()
    try {
      linked = probe.backend === NoiseSuppressionBackend.DEEP_FILTER_NET_3
      ready = probe.isReady
    } finally {
      probe.dispose()
    }
  } catch (error) {
    failure = describe(error)
  }
  const usable = hooks && ready
  support = {
    hooks,
    ready,
    backend: linked ? 'DeepFilterNet3' : 'Unavailable',
    usable,
    reason: usable
      ? undefined
      : !linked
        ? 'This build does not link the DeepFilterNet3 library, so there is no model to run.'
        : !ready
          ? `The DeepFilterNet3 model did not load.${failure !== undefined ? ` ${failure}` : ''}`
          : 'This Chromium build has no NWA1 audio hooks, so nothing can be attached after echo cancellation.',
  }
  return support
}

/** Kept while the app runs, like the camera's studio settings. */
let settings: DenoiseSettings = { enabled: true, attenuationDb: 40, postFilterBeta: 0.02 }
const listeners = new Set<() => void>()
const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function setDenoise(patch: Partial<DenoiseSettings>) {
  settings = { ...settings, ...patch }
  for (const listener of listeners) listener()
}

/**
 * One suppressor, attached to the engine's capture pipeline for as long as it
 * lives. It is not tied to a track or a call: it processes whatever the
 * microphone captures. Closing always detaches before it disposes, so the audio
 * thread never calls into a model that is going away.
 */
class DenoiseSession {
  private readonly suppressor: NoiseSuppressor
  private readonly attachment: NoiseSuppressorAttachment
  private closed = false

  constructor(initial: DenoiseSettings) {
    const suppressor = new NoiseSuppressor({ attenuationLimitDb: initial.attenuationDb, postFilterBeta: initial.postFilterBeta })
    try {
      suppressor.enabled = initial.enabled
      this.attachment = attachNoiseSuppressor(AudioSession, suppressor)
    } catch (error) {
      try {
        suppressor.dispose()
      } catch {
        // Already disposed.
      }
      throw error
    }
    this.suppressor = suppressor
  }

  /** Live changes. None of them renegotiates or detaches anything. */
  apply(next: DenoiseSettings) {
    if (this.closed) return
    if (this.suppressor.enabled !== next.enabled) this.suppressor.enabled = next.enabled
    if (this.suppressor.attenuationLimitDb !== next.attenuationDb) this.suppressor.attenuationLimitDb = next.attenuationDb
    if (this.suppressor.postFilterBeta !== next.postFilterBeta) this.suppressor.postFilterBeta = next.postFilterBeta
  }

  stats(): NoiseSuppressionStats | undefined {
    if (this.closed) return undefined
    try {
      return this.suppressor.getStats()
    } catch {
      return undefined
    }
  }

  close() {
    if (this.closed) return
    this.closed = true
    try {
      this.attachment.detach()
    } catch {
      // The engine is already gone. Dispose regardless.
    }
    try {
      this.suppressor.dispose()
    } catch {
      // Already disposed.
    }
  }
}

export interface Denoise {
  support: DenoiseSupport
  settings: DenoiseSettings
  /** A suppressor is attached to the engine right now. */
  attached: boolean
  /** Why attaching failed, when it did. */
  problem: string | undefined
  /** The suppressor's counters, or nothing while none is attached. Cheap enough to poll. */
  readStats: () => NoiseSuppressionStats | undefined
  /** Detaches and disposes the active suppressor immediately. Idempotent. */
  close: () => void
}

/**
 * Attaches a suppressor while `wanted` holds and this build can run one, and
 * takes it away again when the component unmounts or `wanted` drops. The
 * on/off switch, the limit and the post-filter are applied to the live
 * suppressor, so they take effect mid-call without touching the connection.
 */
export function useDenoise(wanted: boolean): Denoise {
  const found = denoiseSupport()
  const current = useSyncExternalStore(subscribe, () => settings)
  const session = useRef<DenoiseSession | undefined>(undefined)
  const [attached, setAttached] = useState(false)
  const [problem, setProblem] = useState<string | undefined>(undefined)

  useEffect(() => {
    if (!wanted || !found.usable) return
    let opened: DenoiseSession
    try {
      opened = new DenoiseSession(settings)
    } catch (error) {
      setProblem(describe(error))
      return
    }
    session.current = opened
    setAttached(true)
    setProblem(undefined)
    return () => {
      session.current = undefined
      opened.close()
      setAttached(false)
    }
  }, [wanted, found.usable])

  useEffect(() => {
    try {
      session.current?.apply(current)
    } catch (error) {
      setProblem(describe(error))
    }
  }, [current, attached])

  const readStats = useCallback(() => session.current?.stats(), [])
  const close = useCallback(() => {
    const active = session.current
    session.current = undefined
    active?.close()
    setAttached(false)
  }, [])
  return { support: found, settings: current, attached, problem, readStats, close }
}

/**
 * The audio constraints for a microphone capture. Echo cancellation always
 * stays on. Chromium's own suppressor is switched off when the neural one will
 * run, so speech is not processed twice and the on/off switch is a true A/B.
 */
export function microphoneConstraints(neural: boolean) {
  return { echoCancellation: true, noiseSuppression: !neural, autoGainControl: true } as const
}

export interface DenoiseBenchmark {
  frames: number
  /** Mean time for one 10 ms frame, in microseconds. */
  microsPerFrame: number
  /** How many times faster than real time that is. The audio thread needs well over 1. */
  realtimeFactor: number
}

const now = (): number => (typeof performance !== 'undefined' ? performance.now() : Date.now())

/**
 * Times `processFrame()` on this device: 48 kHz mono, 480 samples a frame, a
 * voice-band tone under steady noise. It uses its own suppressor and never
 * touches a live call. Frames run in short bursts so the screen keeps drawing.
 */
export async function benchmarkDenoise(
  frames: number = 300,
  isCancelled?: () => boolean
): Promise<DenoiseBenchmark> {
  const suppressor = new NoiseSuppressor({ attenuationLimitDb: 100 })
  try {
    if (!suppressor.isReady) throw new Error('The DeepFilterNet3 model is not available in this build.')
    const frame = new Float32Array(480)
    let seed = 0x2545f491
    const fill = (offset: number) => {
      for (let i = 0; i < frame.length; i++) {
        seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
        const noise = (seed / 0xffffffff - 0.5) * 0.12
        frame[i] = Math.sin(((offset + i) / 48000) * 2 * Math.PI * 220) * 0.3 + noise
      }
    }
    // The first frames allocate the offline model state. They are not what a call pays.
    for (let warm = 0; warm < 20; warm++) {
      if (isCancelled?.() === true) break
      fill(warm * 480)
      suppressor.processFrame(frame.buffer)
    }
    let spent = 0
    let done = 0
    while (done < frames && isCancelled?.() !== true) {
      const burst = Math.min(25, frames - done)
      for (let i = 0; i < burst; i++) {
        fill((done + i) * 480)
        const started = now()
        suppressor.processFrame(frame.buffer)
        spent += now() - started
      }
      done += burst
      await new Promise<void>((resolve) => setTimeout(resolve, 0))
    }
    const microsPerFrame = done > 0 ? (spent / done) * 1000 : 0
    return { frames: done, microsPerFrame, realtimeFactor: microsPerFrame > 0 ? 10000 / microsPerFrame : 0 }
  } finally {
    try {
      suppressor.dispose()
    } catch {
      // Already disposed.
    }
  }
}
