import { useCallback, useEffect, useRef, useState } from 'react'
import type { AudioTrack } from '../specs/AudioTrack.nitro'
import { MediaDevices } from '../specs/MediaDevices.nitro'
import type { VideoTrack } from '../specs/VideoTrack.nitro'
import type { UserMediaConstraints } from '../specs/types/MediaTypes'

export interface UseUserMediaOptions {
  constraints: UserMediaConstraints
  /** Automatically start capturing on mount. Defaults to `true`. */
  autoStart?: boolean
}

export interface UseUserMediaResult {
  audioTrack: AudioTrack | undefined
  videoTrack: VideoTrack | undefined
  isLoading: boolean
  error: Error | undefined
  isAudioEnabled: boolean
  isVideoEnabled: boolean
  start: () => Promise<void>
  stop: () => void
  toggleAudio: () => void
  toggleVideo: () => void
  switchCamera: () => Promise<void>
}

export function useUserMedia(options: UseUserMediaOptions): UseUserMediaResult {
  const autoStart = options.autoStart === undefined ? true : options.autoStart
  const constraintsRef = useRef(options.constraints)
  constraintsRef.current = options.constraints

  const [audioTrack, setAudioTrack] = useState<AudioTrack | undefined>(undefined)
  const [videoTrack, setVideoTrack] = useState<VideoTrack | undefined>(undefined)
  const [isLoading, setIsLoading] = useState<boolean>(autoStart)
  const [error, setError] = useState<Error | undefined>(undefined)
  const [isAudioEnabled, setIsAudioEnabled] = useState<boolean>(true)
  const [isVideoEnabled, setIsVideoEnabled] = useState<boolean>(true)

  const tracksRef = useRef<{ audio?: AudioTrack; video?: VideoTrack }>({})
  const mountedRef = useRef(true)

  const stop = useCallback(() => {
    const currentAudio = tracksRef.current.audio
    const currentVideo = tracksRef.current.video
    tracksRef.current = {}
    if (currentAudio !== undefined) {
      currentAudio.stop()
    }
    if (currentVideo !== undefined) {
      currentVideo.stop()
    }
    if (mountedRef.current) {
      setAudioTrack(undefined)
      setVideoTrack(undefined)
    }
  }, [])

  const start = useCallback(async () => {
    stop()
    if (mountedRef.current) {
      setIsLoading(true)
      setError(undefined)
    }
    try {
      const c = constraintsRef.current
      const wantVideo = c.enableVideo === true || c.video !== undefined
      const wantAudio = c.enableAudio === true || c.audio !== undefined
      await MediaDevices.requestPermissions(wantVideo, wantAudio)
      const result = await MediaDevices.getUserMedia(c)
      if (!mountedRef.current) {
        if (result.audioTrack !== undefined) result.audioTrack.stop()
        if (result.videoTrack !== undefined) result.videoTrack.stop()
        return
      }
      tracksRef.current = {
        audio: result.audioTrack,
        video: result.videoTrack,
      }
      setAudioTrack(result.audioTrack)
      setVideoTrack(result.videoTrack)
      setIsAudioEnabled(result.audioTrack !== undefined ? result.audioTrack.enabled : false)
      setIsVideoEnabled(result.videoTrack !== undefined ? result.videoTrack.enabled : false)
    } catch (err) {
      if (mountedRef.current) {
        setError(err instanceof Error ? err : new Error(String(err)))
      }
    } finally {
      if (mountedRef.current) {
        setIsLoading(false)
      }
    }
  }, [stop])

  const toggleAudio = useCallback(() => {
    const track = tracksRef.current.audio
    if (track === undefined) return
    const next = !track.enabled
    track.enabled = next
    setIsAudioEnabled(next)
  }, [])

  const toggleVideo = useCallback(() => {
    const track = tracksRef.current.video
    if (track === undefined) return
    const next = !track.enabled
    track.enabled = next
    setIsVideoEnabled(next)
  }, [])

  const switchCamera = useCallback(async () => {
    const track = tracksRef.current.video
    if (track === undefined) return
    await track.switchCamera()
  }, [])

  useEffect(() => {
    mountedRef.current = true
    if (autoStart) {
      start().catch(() => {})
    }
    return () => {
      mountedRef.current = false
      stop()
    }
  }, [autoStart, start, stop])

  return {
    audioTrack,
    videoTrack,
    isLoading,
    error,
    isAudioEnabled,
    isVideoEnabled,
    start,
    stop,
    toggleAudio,
    toggleVideo,
    switchCamera,
  }
}
