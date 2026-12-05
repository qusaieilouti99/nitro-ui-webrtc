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
  const [isAudioEnabled, setIsAudioEnabled] = useState<boolean>(false)
  const [isVideoEnabled, setIsVideoEnabled] = useState<boolean>(false)

  const tracksRef = useRef<{ audio?: AudioTrack; video?: VideoTrack }>({})
  const mountedRef = useRef(true)
  const requestIdRef = useRef(0)

  const stopTracks = useCallback(() => {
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
      setIsAudioEnabled(false)
      setIsVideoEnabled(false)
    }
  }, [])

  const stop = useCallback(() => {
    requestIdRef.current += 1
    stopTracks()
    if (mountedRef.current) {
      setIsLoading(false)
    }
  }, [stopTracks])

  const start = useCallback(async () => {
    const requestId = ++requestIdRef.current
    stopTracks()
    if (mountedRef.current) {
      setIsLoading(true)
      setError(undefined)
    }
    try {
      const c = constraintsRef.current
      const wantVideo = c.enableVideo === true || c.video !== undefined
      const wantAudio = c.enableAudio === true || c.audio !== undefined

      const permissions = await MediaDevices.requestPermissions(wantVideo, wantAudio)
      if (!mountedRef.current || requestId !== requestIdRef.current) {
        return
      }

      const denied: string[] = []
      if (wantVideo && permissions.camera !== 'granted') {
        denied.push(`camera (${permissions.camera})`)
      }
      if (wantAudio && permissions.microphone !== 'granted') {
        denied.push(`microphone (${permissions.microphone})`)
      }
      if (denied.length > 0) {
        throw new Error(`Media permission denied: ${denied.join(', ')}`)
      }

      const result = await MediaDevices.getUserMedia(c)
      if (!mountedRef.current || requestId !== requestIdRef.current) {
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
      if (mountedRef.current && requestId === requestIdRef.current) {
        setError(err instanceof Error ? err : new Error(String(err)))
        setIsAudioEnabled(false)
        setIsVideoEnabled(false)
      }
    } finally {
      if (mountedRef.current && requestId === requestIdRef.current) {
        setIsLoading(false)
      }
    }
  }, [stopTracks])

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
