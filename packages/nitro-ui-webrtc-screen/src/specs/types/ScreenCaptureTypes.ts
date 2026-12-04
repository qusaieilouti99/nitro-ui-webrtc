export interface ListenerSubscription {
  remove: () => void
}

export type ScreenCaptureState = 'idle' | 'starting' | 'capturing' | 'stopped' | 'error'

export interface ScreenCaptureOptions {
  width?: number
  height?: number
  fps?: number
  captureAudio?: boolean
  /** iOS only: App Group ID shared with a ReplayKit Broadcast Upload Extension for system-wide capture. */
  appGroupId?: string
  /** iOS only: Bundle ID of the ReplayKit Broadcast Upload Extension. Omit for zero-setup in-app capture. */
  broadcastExtensionBundleId?: string
}

export interface ScreenCaptureStatus {
  state: ScreenCaptureState
  isSupported: boolean
  activeTrackId?: string
  errorMessage?: string
}
