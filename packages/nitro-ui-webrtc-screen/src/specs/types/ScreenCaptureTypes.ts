export interface ListenerSubscription {
  remove: () => void
}

export type ScreenCaptureState = 'idle' | 'starting' | 'capturing' | 'stopped' | 'error'

export interface ScreenCaptureOptions {
  width?: number
  height?: number
  fps?: number
  /** iOS only: App Group ID shared with a ReplayKit Broadcast Upload Extension for system-wide capture. */
  appGroupId?: string
  /** iOS only: Bundle ID of the ReplayKit Broadcast Upload Extension. Omit for zero-setup in-app capture. */
  broadcastExtensionBundleId?: string
  /**
   * Capture in-app / system playback audio and mix it into the outgoing call audio stream
   * at `NitroAudioStage.MIX` (300), after noise suppression so shared music/video is preserved.
   * Defaults to `false`.
   */
  captureAudio?: boolean
  /** Linear mix gain for captured screen audio (`0.0` to `2.0`, default `1.0`). */
  audioGain?: number
}

export interface ScreenCaptureStatus {
  state: ScreenCaptureState
  isSupported: boolean
  activeTrackId?: string
  errorMessage?: string
  /** `true` while screen audio is actively wired into the call's outgoing audio pipeline. */
  audioCaptured?: boolean
  /**
   * Non-fatal explanation when `captureAudio: true` was requested but audio capture could not be
   * activated (e.g. Android API < 29, missing `RECORD_AUDIO` permission, or engine lacking `NWA1`
   * hooks). Video capture still succeeds cleanly.
   */
  audioWarning?: string
}
