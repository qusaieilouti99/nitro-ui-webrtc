import type { IceCandidate } from '../specs/types/PeerConnectionTypes'

export class RTCIceCandidate {
  readonly candidate: string
  readonly sdpMid: string | null
  readonly sdpMLineIndex: number | null

  constructor(init: IceCandidate) {
    this.candidate = init.candidate
    this.sdpMid = init.sdpMid === undefined ? null : init.sdpMid
    this.sdpMLineIndex = init.sdpMLineIndex === undefined ? null : init.sdpMLineIndex
  }

  toJSON(): IceCandidate {
    return {
      candidate: this.candidate,
      sdpMid: this.sdpMid === null ? undefined : this.sdpMid,
      sdpMLineIndex: this.sdpMLineIndex === null ? undefined : this.sdpMLineIndex,
    }
  }
}
