export type MediaKind = 'audio' | 'video'
export type TrackReadyState = 'live' | 'ended'
export type CameraFacing = 'front' | 'back'
export type MediaDeviceKind = 'audioinput' | 'audiooutput' | 'videoinput'
export type PermissionState = 'granted' | 'denied' | 'not-determined' | 'restricted'

export interface VideoConstraints {
  facing?: CameraFacing
  deviceId?: string
  width?: number
  height?: number
  fps?: number
}

export interface AudioConstraints {
  echoCancellation?: boolean
  noiseSuppression?: boolean
  autoGainControl?: boolean
  highpassFilter?: boolean
}

export interface UserMediaConstraints {
  enableVideo?: boolean
  enableAudio?: boolean
  video?: VideoConstraints
  audio?: AudioConstraints
}

export interface MediaDeviceInfo {
  deviceId: string
  kind: MediaDeviceKind
  label: string
  facing?: CameraFacing
}

export interface VideoTrackSettings {
  width: number
  height: number
  fps: number
  facing?: CameraFacing
  deviceId?: string
  zoom: number
  minZoom: number
  maxZoom: number
  hasTorch: boolean
  torchEnabled: boolean
}

export interface AudioLevelInfo {
  /** Normalized linear audio level in [0.0, 1.0]. */
  level: number
  /** True when native RMS/VAD exceeds speech activity threshold. */
  voiceDetected: boolean
  /** Monotonic timestamp in milliseconds. */
  timestampMs: number
}

export interface MediaPermissions {
  camera: PermissionState
  microphone: PermissionState
}
