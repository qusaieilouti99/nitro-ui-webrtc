import { useEffect, useState } from 'react'
import type { MediaStreamTrack } from '../specs/MediaStreamTrack.nitro'
import type { PeerConnection } from '../specs/PeerConnection.nitro'
import type { ListenerSubscription } from '../specs/types/ListenerSubscription'
import type {
  IceConnectionState,
  IceGatheringState,
  PeerConnectionState,
  SignalingState,
} from '../specs/types/PeerConnectionTypes'

export interface PeerConnectionSnapshot {
  connectionState: PeerConnectionState
  iceConnectionState: IceConnectionState
  iceGatheringState: IceGatheringState
  signalingState: SignalingState
  remoteTracks: MediaStreamTrack[]
}

export function usePeerConnectionState(
  peerConnection: PeerConnection | undefined
): PeerConnectionSnapshot {
  const [connectionState, setConnectionState] = useState<PeerConnectionState>(
    peerConnection === undefined ? 'new' : peerConnection.connectionState
  )
  const [iceConnectionState, setIceConnectionState] = useState<IceConnectionState>(
    peerConnection === undefined ? 'new' : peerConnection.iceConnectionState
  )
  const [iceGatheringState, setIceGatheringState] = useState<IceGatheringState>(
    peerConnection === undefined ? 'new' : peerConnection.iceGatheringState
  )
  const [signalingState, setSignalingState] = useState<SignalingState>(
    peerConnection === undefined ? 'stable' : peerConnection.signalingState
  )
  const [remoteTracks, setRemoteTracks] = useState<MediaStreamTrack[]>([])

  useEffect(() => {
    if (peerConnection === undefined) {
      setConnectionState('new')
      setIceConnectionState('new')
      setIceGatheringState('new')
      setSignalingState('stable')
      setRemoteTracks([])
      return
    }

    setConnectionState(peerConnection.connectionState)
    setIceConnectionState(peerConnection.iceConnectionState)
    setIceGatheringState(peerConnection.iceGatheringState)
    setSignalingState(peerConnection.signalingState)

    const trackEndedSubs = new Map<string, ListenerSubscription>()

    const watchTrackEnded = (track: MediaStreamTrack) => {
      if (trackEndedSubs.has(track.id)) return
      const sub = track.addOnEndedListener(() => {
        trackEndedSubs.delete(track.id)
        sub.remove()
        setRemoteTracks((prev) => prev.filter((t) => t.id !== track.id))
      })
      trackEndedSubs.set(track.id, sub)
    }

    // Seed initial live remote tracks from existing receivers (and clear any tracks
    // left over from a previous PeerConnection instance).
    const initialTracks: MediaStreamTrack[] = []
    const seenIds = new Set<string>()
    for (const receiver of peerConnection.getReceivers()) {
      const track = receiver.track
      if (track !== undefined && track.readyState !== 'ended' && !seenIds.has(track.id)) {
        seenIds.add(track.id)
        initialTracks.push(track)
        watchTrackEnded(track)
      }
    }
    setRemoteTracks(initialTracks)

    const s1 = peerConnection.addOnConnectionStateChangeListener(setConnectionState)
    const s2 = peerConnection.addOnIceConnectionStateChangeListener(setIceConnectionState)
    const s3 = peerConnection.addOnIceGatheringStateChangeListener(setIceGatheringState)
    const s4 = peerConnection.addOnSignalingStateChangeListener(setSignalingState)
    const s5 = peerConnection.addOnTrackListener((event) => {
      if (event.track.readyState === 'ended') return
      watchTrackEnded(event.track)
      setRemoteTracks((prev) => {
        if (prev.some((t) => t.id === event.track.id)) {
          return prev
        }
        return [...prev, event.track]
      })
    })

    return () => {
      s1.remove()
      s2.remove()
      s3.remove()
      s4.remove()
      s5.remove()
      for (const sub of trackEndedSubs.values()) {
        sub.remove()
      }
      trackEndedSubs.clear()
    }
  }, [peerConnection])

  return {
    connectionState,
    iceConnectionState,
    iceGatheringState,
    signalingState,
    remoteTracks,
  }
}
