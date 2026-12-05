import { CompatEventTarget, type CompatEvent } from './EventTarget'
import type { MediaStreamTrack } from './MediaStreamTrack'

let nextStreamId = 1

export interface MediaStreamTrackEvent extends CompatEvent {
  readonly track: MediaStreamTrack
}

/** W3C-compatible `MediaStream` container over NitroUI WebRTC tracks. */
export class MediaStream extends CompatEventTarget {
  readonly id: string
  onaddtrack: ((event: MediaStreamTrackEvent) => void) | null = null
  onremovetrack: ((event: MediaStreamTrackEvent) => void) | null = null

  private readonly tracks: MediaStreamTrack[]

  constructor(tracksOrStream?: MediaStream | MediaStreamTrack[], id?: string) {
    super()
    this.id = id === undefined ? `stream-${nextStreamId++}` : id
    if (tracksOrStream instanceof MediaStream) {
      this.tracks = tracksOrStream.getTracks()
    } else {
      this.tracks = tracksOrStream === undefined ? [] : [...tracksOrStream]
    }
  }

  get active(): boolean {
    return this.tracks.some((t) => t.readyState === 'live')
  }

  getTracks(): MediaStreamTrack[] {
    return [...this.tracks]
  }

  getAudioTracks(): MediaStreamTrack[] {
    return this.tracks.filter((t) => t.kind === 'audio')
  }

  getVideoTracks(): MediaStreamTrack[] {
    return this.tracks.filter((t) => t.kind === 'video')
  }

  getTrackById(id: string): MediaStreamTrack | null {
    const found = this.tracks.find((t) => t.id === id)
    return found === undefined ? null : found
  }

  addTrack(track: MediaStreamTrack): void {
    if (!this.tracks.some((t) => t.id === track.id)) {
      this.tracks.push(track)
      this.emitCompatEvent<MediaStreamTrackEvent>({ type: 'addtrack', track }, this.onaddtrack)
    }
  }

  removeTrack(track: MediaStreamTrack): void {
    const idx = this.tracks.findIndex((t) => t.id === track.id)
    if (idx !== -1) {
      this.tracks.splice(idx, 1)
      this.emitCompatEvent<MediaStreamTrackEvent>(
        { type: 'removetrack', track },
        this.onremovetrack
      )
    }
  }

  clone(): MediaStream {
    const clonedTracks = this.tracks.map((track) =>
      typeof track.clone === 'function' ? track.clone() : track
    )
    return new MediaStream(clonedTracks)
  }
}
