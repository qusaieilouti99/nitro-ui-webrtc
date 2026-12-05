import { Android, iOS, type HybridObject } from 'nitro-core'
import type {
  MediaDeviceInfo,
  MediaPermissions,
  UserMediaConstraints,
} from './types/MediaTypes'
import type { UserMediaResult } from './types/UserMediaResult'
import type { VideoTrack } from './VideoTrack.nitro'

export * from '#nitro/MediaDevices'

/** Static entry point for camera/microphone enumeration, permissions, and media capture. */
@iOS({ language: 'swift', implementation: { className: 'HybridMediaDevices' } })
@Android({ language: 'kotlin', implementation: { className: 'HybridMediaDevices' } })
export declare class MediaDevices extends HybridObject {
  static enumerateDevices(): Promise<MediaDeviceInfo[]>
  static checkPermissions(): Promise<MediaPermissions>
  static requestPermissions(camera: boolean, microphone: boolean): Promise<MediaPermissions>
  static getUserMedia(constraints: UserMediaConstraints): Promise<UserMediaResult>

  /**
   * Adopts a natively registered `RTCVideoTrack` (for example from `nitro-ui-webrtc-screen`
   * `ScreenCapture.startCapture()`) into a first-class `VideoTrack` usable in
   * `PeerConnection.addTrack()`, `RtpSender.replaceTrack()`, and `<RTCVideoView />`.
   */
  static getVideoTrack(trackId: string): VideoTrack | undefined
}
