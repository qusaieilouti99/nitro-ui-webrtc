import { useCallback, useEffect, useState } from 'react'
import { AudioSession } from '../specs/AudioSession.nitro'
import type { AudioRoute, AudioRouteKind } from '../specs/types/AudioSessionTypes'

export interface UseAudioRouteResult {
  routes: AudioRoute[]
  activeRoute: AudioRoute | undefined
  selectRoute: (kind: AudioRouteKind) => Promise<void>
  refresh: () => void
}

export function useAudioRoute(): UseAudioRouteResult {
  const [routes, setRoutes] = useState<AudioRoute[]>(() => AudioSession.getAvailableRoutes())

  const refresh = useCallback(() => {
    setRoutes(AudioSession.getAvailableRoutes())
  }, [])

  const selectRoute = useCallback(async (kind: AudioRouteKind) => {
    await AudioSession.selectRoute(kind)
    setRoutes(AudioSession.getAvailableRoutes())
  }, [])

  useEffect(() => {
    const sub = AudioSession.addOnRouteChangeListener((updated) => {
      setRoutes(updated)
    })
    return () => {
      sub.remove()
    }
  }, [])

  const activeRoute = routes.find((r) => r.isActive)
  return { routes, activeRoute, selectRoute, refresh }
}
