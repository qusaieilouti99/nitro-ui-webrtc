export type TransceiverDirection =
  | 'sendrecv'
  | 'sendonly'
  | 'recvonly'
  | 'inactive'
  | 'stopped'

export type DegradationPreference =
  | 'maintain-framerate'
  | 'maintain-resolution'
  | 'balanced'

export interface RtpEncodingParameters {
  rid?: string
  active: boolean
  maxBitrateBps?: number
  maxFramerate?: number
  scaleResolutionDownBy?: number
  scalabilityMode?: string
}

export interface RtpSendParameters {
  encodings: RtpEncodingParameters[]
  degradationPreference?: DegradationPreference
}

export interface RtpTransceiverInit {
  direction?: TransceiverDirection
  streamIds?: string[]
  sendEncodings?: RtpEncodingParameters[]
}

export type StatsValue = string | number | boolean

export interface RTCStatsEntry {
  id: string
  type: string
  timestampMs: number
  values: Record<string, StatsValue>
}

export interface RTCStatsReport {
  timestampMs: number
  entries: RTCStatsEntry[]
}
