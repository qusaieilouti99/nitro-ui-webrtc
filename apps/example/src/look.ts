import { useSyncExternalStore } from 'react'
import { applyVideoFilter, clearVideoFilter, type VideoFilterType } from 'nitro-ui-webrtc-processors'

/** The camera look picked in the Call screen. It is kept while the app runs. */
export interface Look {
  filter: VideoFilterType
  /** 0 to 1. */
  strength: number
}

export const LOOKS: readonly { filter: VideoFilterType; name: string }[] = [
  { filter: 'none', name: 'Original' },
  { filter: 'noir', name: 'Noir' },
  { filter: 'sepia', name: 'Sepia' },
  { filter: 'vivid', name: 'Vivid' },
  { filter: 'blur', name: 'Blur' },
  { filter: 'pixelate', name: 'Pixelate' },
  { filter: 'invert', name: 'Invert' },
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

/** Puts a look on a local camera track. Runs before the encoder, so it needs no renegotiation. */
export function applyLook(track: { readonly id: string }, look: Look) {
  if (look.filter === 'none') clearVideoFilter(track)
  else applyVideoFilter(track, look.filter, look.strength)
}
