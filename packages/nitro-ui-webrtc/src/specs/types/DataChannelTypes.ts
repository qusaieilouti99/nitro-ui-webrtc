export type DataChannelState = 'connecting' | 'open' | 'closing' | 'closed'

export interface DataChannelInit {
  ordered?: boolean
  maxPacketLifeTime?: number
  maxRetransmits?: number
  subprotocol?: string
  negotiated?: boolean
  id?: number
}
