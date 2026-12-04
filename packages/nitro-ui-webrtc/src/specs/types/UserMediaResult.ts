import type { AudioTrack } from '../AudioTrack.nitro'
import type { VideoTrack } from '../VideoTrack.nitro'

export interface UserMediaResult {
  audioTrack?: AudioTrack
  videoTrack?: VideoTrack
}
