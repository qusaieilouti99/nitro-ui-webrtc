import { Android, iOS, type HybridObject } from 'nitro-core'
import type {
  ListenerSubscription,
  ScreenCaptureOptions,
  ScreenCaptureStatus,
} from './types/ScreenCaptureTypes'

export * from '#nitro/ScreenCapture'

/**
 * Native screen capture controller:
 * - iOS: ReplayKit (`RPScreenRecorder` in-app capture or `RPSystemBroadcastPickerView` system-wide broadcast)
 * - Android: `MediaProjectionManager` + Chromium `ScreenCapturerAndroid`
 */
@iOS({ language: 'swift', implementation: { className: 'HybridScreenCapture' } })
@Android({ language: 'kotlin', implementation: { className: 'HybridScreenCapture' } })
export declare class ScreenCapture extends HybridObject {
  static isSupported(): boolean
  static isAudioCaptureSupported(): boolean
  static getStatus(): ScreenCaptureStatus
  static startCapture(options: ScreenCaptureOptions): Promise<ScreenCaptureStatus>
  static stopCapture(): Promise<void>
  static setAudioGain(gain: number): void
  static setAudioMuted(muted: boolean): void
  static addOnStatusChangeListener(
    listener: (status: ScreenCaptureStatus) => void
  ): ListenerSubscription
}
