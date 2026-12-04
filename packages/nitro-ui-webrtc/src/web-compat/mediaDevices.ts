import { MediaDevices } from '../specs/MediaDevices.nitro'
import type {
  AudioConstraints,
  CameraFacing,
  MediaDeviceInfo,
  UserMediaConstraints,
  VideoConstraints,
} from '../specs/types/MediaTypes'
import { MediaStream } from './MediaStream'
import { MediaStreamTrack } from './MediaStreamTrack'

export interface W3CMediaStreamConstraints {
  audio?: boolean | AudioConstraints
  video?:
    | boolean
    | (VideoConstraints & {
        facingMode?: 'user' | 'environment' | { ideal?: string; exact?: string }
        frameRate?: number | { ideal?: number; max?: number }
      })
}

function parseFacingMode(
  facingMode?: 'user' | 'environment' | { ideal?: string; exact?: string }
): CameraFacing | undefined {
  const raw = typeof facingMode === 'string'
    ? facingMode
    : facingMode === undefined
      ? undefined
      : (facingMode.exact === undefined ? facingMode.ideal : facingMode.exact)
  if (raw === 'user') return 'front'
  if (raw === 'environment') return 'back'
  return undefined
}

function toNitroConstraints(input: W3CMediaStreamConstraints): UserMediaConstraints {
  const result: UserMediaConstraints = {}

  if (typeof input.audio === 'boolean') {
    result.enableAudio = input.audio
  } else if (input.audio !== undefined) {
    result.enableAudio = true
    result.audio = input.audio
  }

  if (typeof input.video === 'boolean') {
    result.enableVideo = input.video
  } else if (input.video !== undefined) {
    result.enableVideo = true
    const fps = typeof input.video.frameRate === 'number'
      ? input.video.frameRate
      : input.video.frameRate === undefined
        ? input.video.fps
        : (input.video.frameRate.ideal === undefined
            ? input.video.frameRate.max
            : input.video.frameRate.ideal)
    result.video = {
      facing: input.video.facing === undefined
        ? parseFacingMode(input.video.facingMode)
        : input.video.facing,
      deviceId: input.video.deviceId,
      width: input.video.width,
      height: input.video.height,
      fps,
    }
  }

  return result
}

export const mediaDevices = {
  async getUserMedia(constraints: W3CMediaStreamConstraints): Promise<MediaStream> {
    const nitro = toNitroConstraints(constraints)
    const result = await MediaDevices.getUserMedia(nitro)
    const tracks: MediaStreamTrack[] = []
    if (result.audioTrack !== undefined) {
      tracks.push(new MediaStreamTrack(result.audioTrack))
    }
    if (result.videoTrack !== undefined) {
      tracks.push(new MediaStreamTrack(result.videoTrack))
    }
    return new MediaStream(tracks)
  },

  async enumerateDevices(): Promise<MediaDeviceInfo[]> {
    return MediaDevices.enumerateDevices()
  },
}
