import type { SdpType, SessionDescription } from '../specs/types/PeerConnectionTypes'

export class RTCSessionDescription {
  readonly type: SdpType
  readonly sdp: string

  constructor(init: SessionDescription) {
    this.type = init.type
    this.sdp = init.sdp
  }

  toJSON(): SessionDescription {
    return { type: this.type, sdp: this.sdp }
  }
}
