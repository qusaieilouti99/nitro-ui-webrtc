export interface IceServer {
  urls: string[]
  username?: string
  credential?: string
}

export type IceTransportPolicy = 'all' | 'relay'
export type BundlePolicy = 'balanced' | 'max-compat' | 'max-bundle'
export type RtcpMuxPolicy = 'negotiate' | 'require'
export type ContinualGatheringPolicy = 'gather-once' | 'gather-continually'

export interface RTCConfiguration {
  iceServers?: IceServer[]
  iceTransportPolicy?: IceTransportPolicy
  bundlePolicy?: BundlePolicy
  rtcpMuxPolicy?: RtcpMuxPolicy
  iceCandidatePoolSize?: number
  continualGatheringPolicy?: ContinualGatheringPolicy
  /**
   * Enables Chromium's `sframeRequireFrameEncryption` mode, switching video packetization
   * to opaque generic frame descriptors (`RtpPacketizerGeneric`) so whole-frame E2EE
   * (`nitro-ui-webrtc-e2ee` or custom `NitroFrameCryptorBridge` plugins) works cleanly
   * across H.264, H.265, VP8, VP9, AV1, and Opus without codec NAL parsing failures.
   *
   * When true, attach a FrameCryptor to every RtpSender/RtpReceiver before media flows.
   */
  requireFrameEncryption?: boolean
}
