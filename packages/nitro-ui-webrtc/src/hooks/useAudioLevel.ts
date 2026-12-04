import { useEffect, useState } from 'react'
import type { AudioTrack } from '../specs/AudioTrack.nitro'
import type { AudioLevelInfo } from '../specs/types/MediaTypes'

const SILENT: AudioLevelInfo = {
  level: 0,
  voiceDetected: false,
  timestampMs: 0,
}

export function useAudioLevel(
  track: AudioTrack | undefined,
  intervalMs: number = 50
): AudioLevelInfo {
  const [info, setInfo] = useState<AudioLevelInfo>(SILENT)

  useEffect(() => {
    if (track === undefined) {
      setInfo(SILENT)
      return
    }
    const sub = track.addOnAudioLevelListener(intervalMs, (next) => {
      setInfo(next)
    })
    return () => {
      sub.remove()
    }
  }, [track, intervalMs])

  return info
}
