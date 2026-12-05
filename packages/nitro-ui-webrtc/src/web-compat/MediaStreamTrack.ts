import type { MediaStreamTrack as NativeMediaStreamTrack } from '../specs/MediaStreamTrack.nitro'
import type { VideoTrack as NativeVideoTrack } from '../specs/VideoTrack.nitro'
import type { ListenerSubscription } from '../specs/types/ListenerSubscription'
import type {
  CameraFacing,
  MediaKind,
  TrackReadyState,
  VideoConstraints,
  VideoTrackSettings,
} from '../specs/types/MediaTypes'
import { CompatEventTarget, type CompatEvent } from './EventTarget'

export interface CompatMediaTrackSettings {
  deviceId?: string
  width?: number
  height?: number
  frameRate?: number
  aspectRatio?: number
  facingMode?: 'user' | 'environment'
  echoCancellation?: boolean
  noiseSuppression?: boolean
  autoGainControl?: boolean
  sampleRate?: number
  channelCount?: number
}

export interface CompatMediaTrackConstraints {
  deviceId?: string | string[] | { exact?: string | string[]; ideal?: string | string[] }
  width?: number | { exact?: number; ideal?: number; min?: number; max?: number }
  height?: number | { exact?: number; ideal?: number; min?: number; max?: number }
  frameRate?: number | { exact?: number; ideal?: number; min?: number; max?: number }
  facingMode?: string | string[] | { exact?: string | string[]; ideal?: string | string[] }
  facing?: CameraFacing
  fps?: number | { exact?: number; ideal?: number; min?: number; max?: number }
  echoCancellation?: boolean | { exact?: boolean; ideal?: boolean }
  noiseSuppression?: boolean | { exact?: boolean; ideal?: boolean }
  autoGainControl?: boolean | { exact?: boolean; ideal?: boolean }
  highpassFilter?: boolean | { exact?: boolean; ideal?: boolean }
}

export interface CompatMediaTrackCapabilities {
  deviceId?: string
  width?: { min: number; max: number }
  height?: { min: number; max: number }
  frameRate?: { min: number; max: number }
  facingMode?: Array<'user' | 'environment'>
  echoCancellation?: boolean[]
  noiseSuppression?: boolean[]
  autoGainControl?: boolean[]
  sampleRate?: { min: number; max: number }
  channelCount?: { min: number; max: number }
}

function extractNumberConstraint(
  value?: number | { exact?: number; ideal?: number; min?: number; max?: number }
): number | undefined {
  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : undefined
  }
  if (value !== undefined && typeof value === 'object') {
    for (const candidate of [value.exact, value.ideal, value.max, value.min]) {
      if (typeof candidate === 'number' && Number.isFinite(candidate)) {
        return candidate
      }
    }
  }
  return undefined
}

function extractBooleanConstraint(
  value?: boolean | { exact?: boolean; ideal?: boolean }
): boolean | undefined {
  if (typeof value === 'boolean') return value
  if (value !== undefined && typeof value === 'object') {
    if (typeof value.exact === 'boolean') return value.exact
    if (typeof value.ideal === 'boolean') return value.ideal
  }
  return undefined
}

function extractStringConstraint(
  value?: string | string[] | { exact?: string | string[]; ideal?: string | string[] }
): string | undefined {
  if (typeof value === 'string') return value
  if (Array.isArray(value)) {
    return typeof value[0] === 'string' ? value[0] : undefined
  }
  if (value !== undefined && typeof value === 'object') {
    const raw = value.exact !== undefined ? value.exact : value.ideal
    if (typeof raw === 'string') return raw
    if (Array.isArray(raw) && typeof raw[0] === 'string') return raw[0]
  }
  return undefined
}

function parseFacingConstraint(
  facingMode?: string | string[] | { exact?: string | string[]; ideal?: string | string[] }
): CameraFacing | undefined {
  const raw = extractStringConstraint(facingMode)
  if (raw === 'user' || raw === 'front') return 'front'
  if (raw === 'environment' || raw === 'back') return 'back'
  return undefined
}

function toW3CFacingMode(facing?: CameraFacing): 'user' | 'environment' | undefined {
  if (facing === 'front') return 'user'
  if (facing === 'back') return 'environment'
  return undefined
}

function hasNativeVideoSettings(track: NativeMediaStreamTrack): track is NativeVideoTrack {
  return (
    track.kind === 'video' &&
    typeof (track as Partial<NativeVideoTrack>).getSettings === 'function'
  )
}

function hasNativeApplyConstraints(track: NativeMediaStreamTrack): track is NativeVideoTrack {
  return (
    track.kind === 'video' &&
    typeof (track as Partial<NativeVideoTrack>).applyConstraints === 'function'
  )
}

/**
 * W3C-compatible `MediaStreamTrack` wrapping a NitroUI WebRTC `MediaStreamTrack` HybridObject.
 * Access `.nativeTrack` to pass directly into `<RTCVideoView track={...} />`.
 */
export class MediaStreamTrack extends CompatEventTarget {
  readonly nativeTrack: NativeMediaStreamTrack
  onended: ((event: CompatEvent) => void) | null = null
  onmute: ((event: CompatEvent) => void) | null = null
  onunmute: ((event: CompatEvent) => void) | null = null

  private _contentHint: string = ''
  private _constraints: CompatMediaTrackConstraints
  private readonly endedSub: ListenerSubscription
  private readonly muteSub: ListenerSubscription

  constructor(
    nativeTrack: NativeMediaStreamTrack,
    initialConstraints?: CompatMediaTrackConstraints
  ) {
    super()
    this.nativeTrack = nativeTrack
    this._constraints = initialConstraints === undefined ? {} : { ...initialConstraints }
    this.endedSub = nativeTrack.addOnEndedListener(() => {
      this.emitCompatEvent({ type: 'ended' }, this.onended)
    })
    this.muteSub = nativeTrack.addOnMuteChangeListener((muted) => {
      this.emitCompatEvent({ type: muted ? 'mute' : 'unmute' }, muted ? this.onmute : this.onunmute)
    })
  }

  get id(): string {
    return this.nativeTrack.id
  }

  get kind(): MediaKind {
    return this.nativeTrack.kind
  }

  get label(): string {
    return this.nativeTrack.label
  }

  get muted(): boolean {
    return this.nativeTrack.muted
  }

  get readyState(): TrackReadyState {
    return this.nativeTrack.readyState
  }

  get enabled(): boolean {
    return this.nativeTrack.enabled
  }

  set enabled(value: boolean) {
    this.nativeTrack.enabled = value
  }

  get contentHint(): string {
    return this._contentHint
  }

  set contentHint(value: string) {
    this._contentHint = value
  }

  getSettings(): CompatMediaTrackSettings {
    if (hasNativeVideoSettings(this.nativeTrack)) {
      const s: VideoTrackSettings = this.nativeTrack.getSettings()
      const settings: CompatMediaTrackSettings = {
        width: s.width,
        height: s.height,
        frameRate: s.fps,
      }
      if (s.height > 0) {
        settings.aspectRatio = s.width / s.height
      }
      if (s.deviceId !== undefined) {
        settings.deviceId = s.deviceId
      }
      const facingMode = toW3CFacingMode(s.facing)
      if (facingMode !== undefined) {
        settings.facingMode = facingMode
      }
      return settings
    }

    if (this.nativeTrack.kind === 'video') {
      const width = extractNumberConstraint(this._constraints.width) ?? 1280
      const height = extractNumberConstraint(this._constraints.height) ?? 720
      const frameRate =
        extractNumberConstraint(this._constraints.frameRate) ??
        extractNumberConstraint(this._constraints.fps) ??
        30
      const deviceId = extractStringConstraint(this._constraints.deviceId)
      const facingMode = toW3CFacingMode(
        this._constraints.facing ?? parseFacingConstraint(this._constraints.facingMode)
      )
      const settings: CompatMediaTrackSettings = {
        width,
        height,
        frameRate,
        aspectRatio: height > 0 ? width / height : undefined,
      }
      if (deviceId !== undefined) settings.deviceId = deviceId
      if (facingMode !== undefined) settings.facingMode = facingMode
      return settings
    }

    const deviceId = extractStringConstraint(this._constraints.deviceId)
    const settings: CompatMediaTrackSettings = {
      echoCancellation: extractBooleanConstraint(this._constraints.echoCancellation) ?? true,
      noiseSuppression: extractBooleanConstraint(this._constraints.noiseSuppression) ?? true,
      autoGainControl: extractBooleanConstraint(this._constraints.autoGainControl) ?? true,
      sampleRate: 48000,
      channelCount: 1,
    }
    if (deviceId !== undefined) settings.deviceId = deviceId
    return settings
  }

  getConstraints(): CompatMediaTrackConstraints {
    return { ...this._constraints }
  }

  getCapabilities(): CompatMediaTrackCapabilities {
    const settings = this.getSettings()
    if (this.nativeTrack.kind === 'video') {
      const caps: CompatMediaTrackCapabilities = {
        width: { min: 160, max: 3840 },
        height: { min: 120, max: 2160 },
        frameRate: { min: 1, max: 60 },
        facingMode: ['user', 'environment'],
      }
      if (settings.deviceId !== undefined) {
        caps.deviceId = settings.deviceId
      }
      return caps
    }

    const caps: CompatMediaTrackCapabilities = {
      echoCancellation: [true, false],
      noiseSuppression: [true, false],
      autoGainControl: [true, false],
      sampleRate: { min: 8000, max: 48000 },
      channelCount: { min: 1, max: 2 },
    }
    if (settings.deviceId !== undefined) {
      caps.deviceId = settings.deviceId
    }
    return caps
  }

  async applyConstraints(constraints?: CompatMediaTrackConstraints): Promise<void> {
    this._constraints = constraints === undefined ? {} : { ...constraints }
    if (constraints !== undefined && hasNativeApplyConstraints(this.nativeTrack)) {
      const normalized: VideoConstraints = {}
      const facing = constraints.facing ?? parseFacingConstraint(constraints.facingMode)
      const deviceId = extractStringConstraint(constraints.deviceId)
      const width = extractNumberConstraint(constraints.width)
      const height = extractNumberConstraint(constraints.height)
      const fps =
        extractNumberConstraint(constraints.frameRate) ?? extractNumberConstraint(constraints.fps)
      if (facing !== undefined) normalized.facing = facing
      if (deviceId !== undefined) normalized.deviceId = deviceId
      if (width !== undefined) normalized.width = width
      if (height !== undefined) normalized.height = height
      if (fps !== undefined) normalized.fps = fps
      await this.nativeTrack.applyConstraints(normalized)
    }
  }

  clone(): MediaStreamTrack {
    const cloned = new MediaStreamTrack(this.nativeTrack, { ...this._constraints })
    cloned.contentHint = this._contentHint
    return cloned
  }

  stop(): void {
    this.endedSub.remove()
    this.muteSub.remove()
    this.nativeTrack.stop()
  }
}
