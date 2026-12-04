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

export interface RtpCodecCapability {
  /** Standard MIME type such as `"video/AV1"`, `"video/H264"`, `"video/VP9"`, or `"audio/opus"`. */
  mimeType: string
  /** Codec clock rate in Hz (e.g., `90000` for video, `48000` for Opus). */
  clockRate: number
  /** Audio channel count (e.g., `2` for stereo Opus); omitted for video codecs. */
  channels?: number
  /** Optional `a=fmtp` parameter string (e.g., `"profile-level-id=42e01f;level-asymmetry-allowed=1"`). */
  sdpFmtpLine?: string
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
