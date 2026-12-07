import { useCallback, useEffect, useRef, useState } from 'react'
import {
  PeerConnection,
  type AudioTrack,
  type ListenerSubscription,
  type MediaStreamTrack,
  type VideoTrack,
} from 'nitro-ui-webrtc'

export interface TrackLoopback {
  /** The connection the track is published on. Unset while there is no track. */
  connection: PeerConnection | undefined
  /** The same picture after it was encoded, sent to a second connection and decoded. */
  received: VideoTrack | undefined
  /** The audio that arrived with it: the microphone with any shared sound already mixed in. */
  receivedAudio: AudioTrack | undefined
  problem: string | undefined
  /** Closes both loopback connections and stops their remote tracks immediately. Idempotent. */
  close: () => void
}

const NOTHING = {
  connection: undefined as PeerConnection | undefined,
  received: undefined as VideoTrack | undefined,
  receivedAudio: undefined as AudioTrack | undefined,
  problem: undefined as string | undefined,
}

/**
 * Publishes a video track the way a call would: `addTrack` on one peer
 * connection, with a second one on this device receiving it. An audio track
 * given with it is sent on the same connection. Both connections close when a
 * track goes away. The tracks themselves are left alone, since their owner
 * stops them.
 *
 * The received audio is this phone's own microphone a moment late, so it stays
 * silent unless `monitor` asks to hear it.
 */
export function useTrackLoopback(track: VideoTrack | undefined, audio?: AudioTrack, monitor: boolean = false): TrackLoopback {
  const [loopback, setLoopback] = useState(NOTHING)
  const listening = useRef(monitor)
  listening.current = monitor
  const teardownRef = useRef<(() => void) | undefined>(undefined)

  const close = useCallback(() => {
    const teardown = teardownRef.current
    teardownRef.current = undefined
    teardown?.()
  }, [])

  useEffect(() => {
    if (track === undefined) return
    let closed = false
    let sender: PeerConnection | undefined
    let receiver: PeerConnection | undefined
    const arrived: MediaStreamTrack[] = []
    const subscriptions: ListenerSubscription[] = []

    const teardown = () => {
      if (closed) return
      closed = true
      for (const sub of subscriptions) {
        try {
          sub.remove()
        } catch {}
      }
      subscriptions.length = 0
      // A receiver's track stays a live native handle until it is stopped or garbage
      // collected, and every receiver has one, including the publishing side's unused ones.
      const decoded: MediaStreamTrack[] = [...arrived]
      for (const connection of [sender, receiver]) {
        try {
          for (const { track: remote } of connection?.getReceivers() ?? []) {
            if (remote !== undefined && !decoded.includes(remote)) decoded.push(remote)
          }
        } catch {}
      }
      try {
        sender?.close()
      } catch {}
      try {
        receiver?.close()
      } catch {}
      sender = undefined
      receiver = undefined
      for (const remote of decoded) {
        try {
          remote.stop()
        } catch {}
      }
      arrived.length = 0
      setLoopback(NOTHING)
    }

    teardownRef.current = teardown

    const fail = (error: unknown) => {
      if (closed) return
      const problem = error instanceof Error ? error.message : String(error)
      teardown()
      setLoopback({ ...NOTHING, problem })
    }

    const publish = async (from: PeerConnection, to: PeerConnection) => {
      subscriptions.push(
        from.addOnIceCandidateListener((candidate) => {
          if (candidate !== undefined && !closed) to.addIceCandidate(candidate).catch(() => {})
        })
      )
      subscriptions.push(
        to.addOnIceCandidateListener((candidate) => {
          if (candidate !== undefined && !closed) from.addIceCandidate(candidate).catch(() => {})
        })
      )
      subscriptions.push(
        to.addOnTrackListener((event) => {
          if (closed) return
          arrived.push(event.track)
          if (event.track.kind === 'video') {
            const received = event.track as VideoTrack
            setLoopback((current) => ({ ...current, received }))
          } else {
            const receivedAudio = event.track as AudioTrack
            receivedAudio.enabled = listening.current
            setLoopback((current) => ({ ...current, receivedAudio }))
          }
        })
      )

      from.addTrack(track, ['screen'])
      if (audio !== undefined) from.addTrack(audio, ['screen'])
      const offer = await from.createOffer()
      if (closed) return
      await from.setLocalDescription(offer)
      if (closed) return
      await to.setRemoteDescription(offer)
      if (closed) return
      const answer = await to.createAnswer()
      if (closed) return
      await to.setLocalDescription(answer)
      if (closed) return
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
      if (teardownRef.current === teardown) teardownRef.current = undefined
      teardown()
    }
  }, [track, audio])

  const receivedAudio = loopback.receivedAudio
  useEffect(() => {
    if (receivedAudio === undefined) return
    try {
      receivedAudio.enabled = monitor
    } catch {
      // The connection closed under it.
    }
  }, [receivedAudio, monitor])

  return { ...loopback, close }
}
