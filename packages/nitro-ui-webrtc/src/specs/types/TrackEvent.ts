import type { MediaStreamTrack } from '../MediaStreamTrack.nitro'
import type { RtpReceiver } from '../RtpReceiver.nitro'
import type { RtpTransceiver } from '../RtpTransceiver.nitro'

export interface TrackEvent {
  track: MediaStreamTrack
  receiver: RtpReceiver
  transceiver?: RtpTransceiver
  streamIds: string[]
}
