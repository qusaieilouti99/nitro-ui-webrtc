import { Android, iOS } from 'nitro-core'
import { MediaStreamTrack } from './MediaStreamTrack.nitro'
import type { ListenerSubscription } from './types/ListenerSubscription'
import type { AudioLevelInfo } from './types/MediaTypes'

export * from '#nitro/AudioTrack'

/**
 * A live local or remote audio track backed by Chromium libwebrtc.
 * Includes native-side RMS/VAD audio level metering for 120fps voice UI waveforms.
 */
@iOS({ language: 'swift', implementation: { className: 'HybridAudioTrack' } })
@Android({ language: 'kotlin', implementation: { className: 'HybridAudioTrack' } })
export declare class AudioTrack extends MediaStreamTrack {
  /** Output playback volume multiplier in `[0.0, 10.0]` (1.0 = normal). */
  volume: number

  /**
   * Registers a throttled native audio level / voice activity observer.
   * Computes RMS/VAD natively so the UI thread never processes raw PCM frames.
   */
  addOnAudioLevelListener(
    intervalMs: number,
    listener: (info: AudioLevelInfo) => void
  ): ListenerSubscription
}
