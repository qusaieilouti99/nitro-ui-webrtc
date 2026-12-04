import type { MediaStreamTrack } from './MediaStreamTrack'

let nextStreamId = 1

/** W3C-compatible `MediaStream` container over NitroUI WebRTC tracks. */
export class MediaStream {
  readonly id: string
  private readonly tracks: MediaStreamTrack[]

  constructor(tracks?: MediaStreamTrack[], id?: string) {
    this.id = id === undefined ? `stream-${nextStreamId++}` : id
    this.tracks = tracks === undefined ? [] : [...tracks]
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
    }
  }

  removeTrack(track: MediaStreamTrack): void {
    const idx = this.tracks.findIndex((t) => t.id === track.id)
    if (idx !== -1) {
      this.tracks.splice(idx, 1)
    }
  }
}
