export interface WebRTCDebugStats {
  chromiumMilestone: string
  platformEngine: string
  /** True when the linked Chromium binary includes ABI-stable NitroFrameCryptorBridge E2EE hooks. */
  supportsNativeFrameEncryption: boolean
  activePeerConnections: number
  activeVideoTracks: number
  activeAudioTracks: number
  activeDataChannels: number
  activeVideoViews: number
}
