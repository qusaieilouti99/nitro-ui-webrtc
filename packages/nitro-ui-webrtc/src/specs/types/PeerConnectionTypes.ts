export type SdpType = 'offer' | 'pranswer' | 'answer' | 'rollback'

export interface SessionDescription {
  type: SdpType
  sdp: string
}

export interface IceCandidate {
  candidate: string
  sdpMid?: string
  sdpMLineIndex?: number
}

export type PeerConnectionState =
  | 'new'
  | 'connecting'
  | 'connected'
  | 'disconnected'
  | 'failed'
  | 'closed'

export type IceConnectionState =
  | 'new'
  | 'checking'
  | 'connected'
  | 'completed'
  | 'failed'
  | 'disconnected'
  | 'closed'

export type IceGatheringState = 'new' | 'gathering' | 'complete'

export type SignalingState =
  | 'stable'
  | 'have-local-offer'
  | 'have-remote-offer'
  | 'have-local-pranswer'
  | 'have-remote-pranswer'
  | 'closed'

export interface OfferOptions {
  iceRestart?: boolean
  offerToReceiveAudio?: boolean
  offerToReceiveVideo?: boolean
  voiceActivityDetection?: boolean
}

export interface AnswerOptions {
  voiceActivityDetection?: boolean
}
