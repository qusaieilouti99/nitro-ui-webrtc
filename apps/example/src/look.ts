import { useSyncExternalStore } from 'react'
import { applyVideoFilter, clearVideoFilter, type VideoFilterType } from 'nitro-ui-webrtc-processors'

/** The camera look picked in the Call screen. It is kept while the app runs. */
export interface Look {
  filter: VideoFilterType
  /** 0 to 1. Only looks marked `adjustable` use it. */
  strength: number
}

/**
 * `adjustable` looks take a strength. Noir and Invert are a single treatment:
 * Core Image draws them with no strength at all, so they are fixed everywhere.
 */
export const LOOKS: readonly { filter: VideoFilterType; name: string; adjustable: boolean }[] = [
  { filter: 'none', name: 'Original', adjustable: false },
  { filter: 'noir', name: 'Noir', adjustable: false },
  { filter: 'sepia', name: 'Sepia', adjustable: true },
  { filter: 'vivid', name: 'Vivid', adjustable: true },
  { filter: 'blur', name: 'Blur', adjustable: true },
  { filter: 'pixelate', name: 'Pixelate', adjustable: true },
  { filter: 'invert', name: 'Invert', adjustable: false },
]

let current: Look = { filter: 'none', strength: 0.8 }
const listeners = new Set<() => void>()

export function setLook(next: Look) {
  current = next
  for (const listener of listeners) listener()
}

export function useLook(): Look {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    () => current
  )
}

export function lookName(look: Look): string {
  return LOOKS.find((entry) => entry.filter === look.filter)?.name ?? 'Original'
}

/** Whether the strength scale does anything for this look. */
export function isAdjustable(look: Look): boolean {
  return LOOKS.find((entry) => entry.filter === look.filter)?.adjustable ?? false
}

/** Puts a look on a local camera track. Runs before the encoder, so it needs no renegotiation. */
export function applyLook(track: { readonly id: string }, look: Look) {
  if (look.filter === 'none') clearVideoFilter(track)
  // A fixed look is drawn in full, so it comes out the same on iOS and Android.
  else applyVideoFilter(track, look.filter, isAdjustable(look) ? look.strength : 1)
}
