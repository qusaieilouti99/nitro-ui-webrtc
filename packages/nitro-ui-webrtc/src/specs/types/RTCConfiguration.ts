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
}
