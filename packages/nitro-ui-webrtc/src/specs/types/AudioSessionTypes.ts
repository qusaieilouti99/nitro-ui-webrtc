export type AudioRouteKind = 'speaker' | 'earpiece' | 'bluetooth' | 'wired' | 'unknown'
export type AudioSessionMode = 'voice-chat' | 'video-chat' | 'media' | 'ambient'

export interface AudioRoute {
  id: string
  name: string
  kind: AudioRouteKind
  isActive: boolean
}

export interface AudioSessionConfig {
  mode?: AudioSessionMode
  defaultToSpeaker?: boolean
  allowBluetooth?: boolean
  /**
   * When true, WebRTC does not automatically activate/deactivate AVAudioSession (iOS)
   * or override AudioManager focus (Android), enabling clean CallKit / Telecom integration.
   */
  manualAudioSession?: boolean
}
