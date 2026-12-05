import { useEffect, useState } from 'react'
import { PeerConnection, type MediaStreamTrack, type VideoTrack } from 'nitro-ui-webrtc'

export interface TrackLoopback {
  /** The connection the track is published on. Unset while there is no track. */
  connection: PeerConnection | undefined
  /** The same picture after it was encoded, sent to a second connection and decoded. */
  received: VideoTrack | undefined
  problem: string | undefined
}

const NOTHING: TrackLoopback = { connection: undefined, received: undefined, problem: undefined }

/**
 * Publishes a video track the way a call would: `addTrack` on one peer
 * connection, with a second one on this device receiving it. Both close when
 * the track goes away. The track itself is left alone, since its owner stops it.
 */
export function useTrackLoopback(track: VideoTrack | undefined): TrackLoopback {
  const [loopback, setLoopback] = useState(NOTHING)

  useEffect(() => {
    if (track === undefined) return
    let closed = false
    let sender: PeerConnection | undefined
    let receiver: PeerConnection | undefined
    let received: VideoTrack | undefined

    const fail = (error: unknown) => {
      if (closed) return
      const problem = error instanceof Error ? error.message : String(error)
      setLoopback((current) => ({ ...current, problem }))
    }

    const publish = async (from: PeerConnection, to: PeerConnection) => {
      from.addOnIceCandidateListener((candidate) => {
        if (candidate !== undefined && !closed) to.addIceCandidate(candidate).catch(() => {})
      })
      to.addOnIceCandidateListener((candidate) => {
        if (candidate !== undefined && !closed) from.addIceCandidate(candidate).catch(() => {})
      })
      to.addOnTrackListener((event) => {
        if (closed || event.track.kind !== 'video') return
        received = event.track as VideoTrack
        setLoopback((current) => ({ ...current, received }))
      })

      from.addTrack(track, ['screen'])
      const offer = await from.createOffer()
      await from.setLocalDescription(offer)
      await to.setRemoteDescription(offer)
      const answer = await to.createAnswer()
      await to.setLocalDescription(answer)
      await from.setRemoteDescription(answer)
    }

    try {
      sender = new PeerConnection({})
      receiver = new PeerConnection({})
      setLoopback({ ...NOTHING, connection: sender })
      publish(sender, receiver).catch(fail)
    } catch (error) {
      fail(error)
    }

    return () => {
      closed = true
      // A receiver's track stays a live native handle until it is stopped or garbage
      // collected, and every receiver has one, including the publishing side's unused one.
      const decoded: MediaStreamTrack[] = received !== undefined ? [received] : []
      for (const connection of [sender, receiver]) {
        try {
          for (const { track: remote } of connection?.getReceivers() ?? []) {
            if (remote !== undefined && !decoded.includes(remote)) decoded.push(remote)
          }
        } catch {}
      }
      sender?.close()
      receiver?.close()
      for (const remote of decoded) {
        try {
          remote.stop()
        } catch {}
      }
      setLoopback(NOTHING)
    }
  }, [track])

  return loopback
}
