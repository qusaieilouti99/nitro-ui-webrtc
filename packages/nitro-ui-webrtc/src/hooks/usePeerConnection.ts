import { useEffect, useState } from 'react'
import type { MediaStreamTrack } from '../specs/MediaStreamTrack.nitro'
import type { PeerConnection } from '../specs/PeerConnection.nitro'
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

    const s1 = peerConnection.addOnConnectionStateChangeListener(setConnectionState)
    const s2 = peerConnection.addOnIceConnectionStateChangeListener(setIceConnectionState)
    const s3 = peerConnection.addOnIceGatheringStateChangeListener(setIceGatheringState)
    const s4 = peerConnection.addOnSignalingStateChangeListener(setSignalingState)
    const s5 = peerConnection.addOnTrackListener((event) => {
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
