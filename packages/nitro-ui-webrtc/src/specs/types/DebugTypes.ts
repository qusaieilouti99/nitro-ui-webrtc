export interface WebRTCDebugStats {
  chromiumMilestone: string
  platformEngine: string
  /** True when the linked Chromium binary includes ABI-stable NitroFrameCryptorBridge E2EE hooks. */
  supportsNativeFrameEncryption: boolean
  /** True when the linked Chromium binary includes ABI-stable NitroAudioBridge (NWA1) hooks. */
  supportsNativeAudioProcessing: boolean
  activePeerConnections: number
  activeVideoTracks: number
  activeAudioTracks: number
  activeDataChannels: number
  activeVideoViews: number
}
