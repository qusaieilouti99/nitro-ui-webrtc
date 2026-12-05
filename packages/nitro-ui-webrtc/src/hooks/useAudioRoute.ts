import { useCallback, useEffect, useRef, useState } from 'react'
import { AudioSession } from '../specs/AudioSession.nitro'
import type { AudioRoute, AudioRouteKind } from '../specs/types/AudioSessionTypes'

export interface UseAudioRouteResult {
  routes: AudioRoute[]
  activeRoute: AudioRoute | undefined
  selectRoute: (kind: AudioRouteKind) => Promise<void>
  refresh: () => void
}

function readAvailableRoutesSafely(): AudioRoute[] {
  try {
    return AudioSession.getAvailableRoutes()
  } catch {
    return []
  }
}

export function useAudioRoute(): UseAudioRouteResult {
  const [routes, setRoutes] = useState<AudioRoute[]>(readAvailableRoutesSafely)
  const routeEventSeqRef = useRef<number>(0)

  const refresh = useCallback(() => {
    setRoutes(readAvailableRoutesSafely())
  }, [])

  const selectRoute = useCallback(async (kind: AudioRouteKind) => {
    const seqBefore = routeEventSeqRef.current
    await AudioSession.selectRoute(kind)
    if (routeEventSeqRef.current === seqBefore) {
      setRoutes(readAvailableRoutesSafely())
    }
  }, [])

  useEffect(() => {
    const sub = AudioSession.addOnRouteChangeListener((updated) => {
      routeEventSeqRef.current += 1
      setRoutes(updated)
    })
    return () => {
      sub.remove()
    }
  }, [])

  const activeRoute = routes.find((r) => r.isActive)
  return { routes, activeRoute, selectRoute, refresh }
}
