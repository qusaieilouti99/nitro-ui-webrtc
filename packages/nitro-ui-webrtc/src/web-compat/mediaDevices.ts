import { MediaDevices } from '../specs/MediaDevices.nitro'
import type {
  AudioConstraints,
  CameraFacing,
  MediaDeviceInfo,
  UserMediaConstraints,
  VideoConstraints,
} from '../specs/types/MediaTypes'
import { CompatEventTarget, type CompatEvent } from './EventTarget'
import { MediaStream } from './MediaStream'
import { MediaStreamTrack, type CompatMediaTrackConstraints } from './MediaStreamTrack'

export type ConstrainULong =
  | number
  | { exact?: number; ideal?: number; min?: number; max?: number }

export type ConstrainDouble =
  | number
  | { exact?: number; ideal?: number; min?: number; max?: number }

export type ConstrainBoolean = boolean | { exact?: boolean; ideal?: boolean }

export type ConstrainDOMString =
  | string
  | string[]
  | { exact?: string | string[]; ideal?: string | string[] }

export interface W3CAudioTrackConstraints {
  deviceId?: ConstrainDOMString
  echoCancellation?: ConstrainBoolean
  noiseSuppression?: ConstrainBoolean
  autoGainControl?: ConstrainBoolean
  highpassFilter?: ConstrainBoolean
  sampleRate?: ConstrainULong
  channelCount?: ConstrainULong
}

export interface W3CVideoTrackConstraints {
  facing?: CameraFacing
  facingMode?: ConstrainDOMString
  deviceId?: ConstrainDOMString
  width?: ConstrainULong
  height?: ConstrainULong
  frameRate?: ConstrainDouble
  fps?: ConstrainDouble
  aspectRatio?: ConstrainDouble
}

export interface W3CMediaStreamConstraints {
  audio?: boolean | W3CAudioTrackConstraints
  video?: boolean | W3CVideoTrackConstraints
}

export interface MediaTrackSupportedConstraints {
  width: boolean
  height: boolean
  aspectRatio: boolean
  frameRate: boolean
  facingMode: boolean
  deviceId: boolean
  echoCancellation: boolean
  noiseSuppression: boolean
  autoGainControl: boolean
  sampleRate: boolean
  channelCount: boolean
}

function extractNumber(value?: ConstrainULong | ConstrainDouble): number | undefined {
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

function extractBoolean(value?: ConstrainBoolean): boolean | undefined {
  if (typeof value === 'boolean') return value
  if (value !== undefined && typeof value === 'object') {
    if (typeof value.exact === 'boolean') return value.exact
    if (typeof value.ideal === 'boolean') return value.ideal
  }
  return undefined
}

function extractString(value?: ConstrainDOMString): string | undefined {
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

function parseFacingMode(facingMode?: ConstrainDOMString): CameraFacing | undefined {
  const raw = extractString(facingMode)
  if (raw === 'user' || raw === 'front') return 'front'
  if (raw === 'environment' || raw === 'back') return 'back'
  return undefined
}

/**
 * Normalizes W3C `MediaStreamConstraints` (including `{ ideal, exact, min, max }` constraint
 * dictionaries) into flat NitroUI `UserMediaConstraints`.
 */
export function normalizeMediaStreamConstraints(
  input?: W3CMediaStreamConstraints
): UserMediaConstraints {
  if (input === undefined) {
    return {}
  }

  const result: UserMediaConstraints = {}

  if (typeof input.audio === 'boolean') {
    result.enableAudio = input.audio
  } else if (input.audio !== undefined) {
    result.enableAudio = true
    const audio: AudioConstraints = {}
    const echoCancellation = extractBoolean(input.audio.echoCancellation)
    const noiseSuppression = extractBoolean(input.audio.noiseSuppression)
    const autoGainControl = extractBoolean(input.audio.autoGainControl)
    const highpassFilter = extractBoolean(input.audio.highpassFilter)
    if (echoCancellation !== undefined) audio.echoCancellation = echoCancellation
    if (noiseSuppression !== undefined) audio.noiseSuppression = noiseSuppression
    if (autoGainControl !== undefined) audio.autoGainControl = autoGainControl
    if (highpassFilter !== undefined) audio.highpassFilter = highpassFilter
    result.audio = audio
  }

  if (typeof input.video === 'boolean') {
    result.enableVideo = input.video
  } else if (input.video !== undefined) {
    result.enableVideo = true
    const video: VideoConstraints = {}
    const facing =
      input.video.facing === undefined
        ? parseFacingMode(input.video.facingMode)
        : input.video.facing
    const deviceId = extractString(input.video.deviceId)
    const width = extractNumber(input.video.width)
    const height = extractNumber(input.video.height)
    const fps = extractNumber(input.video.frameRate) ?? extractNumber(input.video.fps)
    if (facing !== undefined) video.facing = facing
    if (deviceId !== undefined) video.deviceId = deviceId
    if (width !== undefined) video.width = width
    if (height !== undefined) video.height = height
    if (fps !== undefined) video.fps = fps
    result.video = video
  }

  return result
}

export class CompatMediaDevices extends CompatEventTarget {
  ondevicechange: ((event: CompatEvent) => void) | null = null

  async getUserMedia(constraints?: W3CMediaStreamConstraints): Promise<MediaStream> {
    const nitro = normalizeMediaStreamConstraints(constraints)
    const result = await MediaDevices.getUserMedia(nitro)
    const tracks: MediaStreamTrack[] = []
    if (result.audioTrack !== undefined) {
      const audioInit =
        constraints !== undefined && typeof constraints.audio === 'object'
          ? (constraints.audio as CompatMediaTrackConstraints)
          : undefined
      tracks.push(new MediaStreamTrack(result.audioTrack, audioInit))
    }
    if (result.videoTrack !== undefined) {
      const videoInit =
        constraints !== undefined && typeof constraints.video === 'object'
          ? (constraints.video as CompatMediaTrackConstraints)
          : undefined
      tracks.push(new MediaStreamTrack(result.videoTrack, videoInit))
    }
    return new MediaStream(tracks)
  }

  async enumerateDevices(): Promise<MediaDeviceInfo[]> {
    return MediaDevices.enumerateDevices()
  }

  getSupportedConstraints(): MediaTrackSupportedConstraints {
    return {
      width: true,
      height: true,
      aspectRatio: true,
      frameRate: true,
      facingMode: true,
      deviceId: true,
      echoCancellation: true,
      noiseSuppression: true,
      autoGainControl: true,
      sampleRate: true,
      channelCount: true,
    }
  }

  override dispatchEvent(event: CompatEvent): boolean {
    if (event.type === 'devicechange' && this.ondevicechange !== null) {
      if (!Object.isFrozen(event)) {
        try {
          if (event.target === undefined) event.target = this
          event.currentTarget = this
        } catch {
          // Ignore non-writable event fields.
        }
      }
      this.ondevicechange(event)
    }
    return super.dispatchEvent(event)
  }
}

export const mediaDevices = new CompatMediaDevices()
