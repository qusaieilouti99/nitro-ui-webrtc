import { useEffect, useState, useSyncExternalStore } from 'react'
import type { AudioTrack, IceCandidate, PeerConnection, TrackEvent, VideoTrack } from 'nitro-ui-webrtc'
import { RoomSignaling, signalingUrl, type PeerSignal } from '../signaling/RoomSignaling'
import { CallEnd, type FrameStats, type MediaSeal, type ReceivedMessage, type SentMessage } from './CallEnd'

/** The room both phones join on the signaling server. */
const ROOM = 'demo'

/**
 * Two phones have nowhere private to agree on a key in this demo, so both
 * derive theirs from the room name. It shows the mechanics, not a key exchange.
 */
const ROOM_SECRET = `nitro-ui-webrtc-example/${ROOM}`

export interface CallState {
  /**
   * `joining` while the signaling socket opens, `waiting` alone in the room,
   * `calling` once a peer connection exists.
   */
  phase: 'idle' | 'joining' | 'waiting' | 'calling'
  /** The connection to read state and stats from while calling. */
  connection: PeerConnection | undefined
  remoteVideo: VideoTrack | undefined
  /** The far end's voice. In a loopback it is this phone's own microphone, decoded. */
  remoteAudio: AudioTrack | undefined
  /**
   * Whether the far end's audio is played. Always true between two phones. A
   * loopback starts silent, because the far end is this phone's own voice a moment late.
   */
  monitor: boolean
  /** The other phone's name. Unset in a loopback. */
  peerName: string | undefined
  /** Why the last call could not start or ended early. */
  problem: string | undefined
  /** Both ends of the call are on this phone. */
  loopback: boolean
  /** The messages channel is open. */
  channelOpen: boolean
  /** How audio and video leave this phone. Unset until a call exists. */
  media: MediaSeal | undefined
  sealMessages: boolean
  /** Starts at 1 and grows with every key rotation. */
  keyGeneration: number
  lastSent: SentMessage | undefined
  /** In a loopback this is the second connection reading `lastSent`. */
  lastReceived: ReceivedMessage | undefined
}

const IDLE: CallState = {
  phase: 'idle',
  connection: undefined,
  remoteVideo: undefined,
  remoteAudio: undefined,
  monitor: true,
  peerName: undefined,
  problem: undefined,
  loopback: false,
  channelOpen: false,
  media: undefined,
  sealMessages: true,
  keyGeneration: 1,
  lastSent: undefined,
  lastReceived: undefined,
}

const NO_FRAMES: FrameStats = { sealed: 0, opened: 0, refused: 0 }

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** A secret for one loopback call. Both of its ends live in this process. */
function throwawaySecret(): string {
  let secret = ''
  for (let i = 0; i < 4; i++) secret += Math.floor(Math.random() * 0xffffffff).toString(16)
  return secret
}

/** One call at a time: a loopback on this device, or a room shared with a second phone. */
export class CallSession {
  private state: CallState = IDLE
  private readonly listeners = new Set<() => void>()
  private video: VideoTrack | undefined
  private audio: AudioTrack | undefined
  /** The end that sends this phone's media and messages. */
  private near: CallEnd | undefined
  /** The end that receives: the second connection in a loopback, `near` itself in a room. */
  private far: CallEnd | undefined
  private room: RoomSignaling | undefined
  private pendingIce: IceCandidate[] = []
  private hasRemoteDescription = false
  private nextArrivalId = 1
  /** Bumped whenever a call ends, so late async work from an old call can tell. */
  private generation = 0

  readonly subscribe = (listener: () => void) => {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  readonly getState = () => this.state

  /** The tracks the next peer connection sends. */
  setLocalTracks(video: VideoTrack | undefined, audio: AudioTrack | undefined) {
    this.video = video
    this.audio = audio
  }

  /** Calls this device: one connection sends, a second receives, joined in memory. */
  startLoopback() {
    this.end()
    if (this.video === undefined && this.audio === undefined) {
      this.update({ problem: 'The camera and microphone are not ready yet.' })
      return
    }
    const generation = this.generation
    const secret = throwawaySecret()
    let caller: CallEnd
    let callee: CallEnd
    try {
      caller = new CallEnd({
        role: 'caller',
        secret,
        configuration: {},
        video: this.video,
        audio: this.audio,
        events: {
          onIceCandidate: (candidate) => {
            this.far?.connection.addIceCandidate(candidate).catch(() => {})
          },
          onTrack: () => {},
          onMessage: () => {},
          onChange: () => this.follow(),
        },
      })
      this.near = caller
      callee = new CallEnd({
        role: 'callee',
        secret,
        configuration: {},
        events: {
          onIceCandidate: (candidate) => {
            this.near?.connection.addIceCandidate(candidate).catch(() => {})
          },
          onTrack: (event) => {
            if (event.track.kind === 'video') {
              this.update({ remoteVideo: event.track as VideoTrack })
            } else {
              // The decoded audio is our own voice. It stays silent until someone asks to hear it.
              event.track.enabled = this.state.monitor
              this.update({ remoteAudio: event.track as AudioTrack })
            }
          },
          onMessage: (message) => this.arrive(message),
          onChange: () => {},
        },
      })
      this.far = callee
    } catch (error) {
      this.fail(generation, describe(error))
      return
    }
    this.update({ phase: 'calling', connection: caller.connection, loopback: true, monitor: false, media: caller.media })

    const negotiate = async () => {
      const offer = await caller.connection.createOffer({ offerToReceiveAudio: true, offerToReceiveVideo: true })
      if (generation !== this.generation) return
      await caller.connection.setLocalDescription(offer)
      if (generation !== this.generation) return
      await callee.connection.setRemoteDescription(offer)
      if (generation !== this.generation) return
      const answer = await callee.connection.createAnswer()
      if (generation !== this.generation) return
      await callee.connection.setLocalDescription(answer)
      if (generation !== this.generation) return
      await caller.connection.setRemoteDescription(answer)
    }
    negotiate().catch((error) => this.fail(generation, describe(error)))
  }

  /** Joins the room on a signaling server and waits for a second phone. */
  joinRoom(address: string, deviceName: string) {
    this.end()
    const generation = this.generation
    try {
      this.room = new RoomSignaling(signalingUrl(address), ROOM, deviceName, {
        onJoined: () => {
          if (this.state.phase === 'joining') this.update({ phase: 'waiting' })
        },
        onPaired: (role, peerName) => {
          this.connectToPeer(role, peerName).catch((error) => this.fail(generation, describe(error)))
        },
        onSignal: (signal) => {
          this.receive(signal).catch((error) => this.fail(generation, describe(error)))
        },
        onPeerLeft: () => {
          this.closeEnds()
          this.update({ ...IDLE, phase: 'waiting' })
        },
        onRoomFull: () => {
          this.fail(generation, 'That room already has two phones in a call. Hang up on one of them, then join again.')
        },
        onLost: (reason) => this.fail(generation, `The signaling server is unreachable. ${reason}`),
      })
    } catch (error) {
      this.update({ problem: `That server address did not work. ${describe(error)}` })
      return
    }
    this.update({ phase: 'joining' })
  }

  /** Hangs up, leaves the room and clears any earlier problem. */
  end() {
    this.generation += 1
    this.room?.close()
    this.room = undefined
    this.closeEnds()
    this.update(IDLE)
  }

  /** Sends a message over the call's DataChannel. */
  send(text: string) {
    const sent = this.near?.send(text)
    if (sent === undefined) return
    // In a loopback the reply below `lastSent` is the second connection reading it. Clear the old one.
    this.update({ lastSent: sent, lastReceived: this.state.loopback ? undefined : this.state.lastReceived })
  }

  /**
   * Plays or silences the far end. A silent track reports no level, so the
   * loopback's meter only moves while this is on.
   */
  setMonitor(monitor: boolean) {
    if (this.state.phase !== 'calling' || this.state.monitor === monitor) return
    try {
      const track = this.state.remoteAudio
      if (track !== undefined) track.enabled = monitor
    } catch {
      return
    }
    this.update({ monitor })
  }

  setSealMessages(seal: boolean) {
    this.near?.setSealMessages(seal)
  }

  setSealMedia(seal: boolean) {
    this.near?.setSealMedia(seal)
  }

  rotateKey() {
    if (this.near?.rotateKey() === true) this.update({ keyGeneration: this.state.keyGeneration + 1 })
  }

  /** Frames this phone has sealed on the way out and opened on the way in. Cheap enough to poll. */
  frameStats(): FrameStats {
    if (this.near === undefined || this.far === undefined) return NO_FRAMES
    const incoming = this.far.frameStats()
    return { sealed: this.near.frameStats().sealed, opened: incoming.opened, refused: incoming.refused }
  }

  private async connectToPeer(role: 'caller' | 'callee', peerName: string) {
    this.closeEnds()
    const end = new CallEnd({
      role,
      secret: ROOM_SECRET,
      configuration: { iceServers: [{ urls: ['stun:stun.l.google.com:19302'] }] },
      video: this.video,
      audio: this.audio,
      events: {
        onIceCandidate: (candidate) => this.room?.signal({ type: 'ice', candidate }),
        onTrack: (event: TrackEvent) => {
          if (event.track.kind === 'video') this.update({ remoteVideo: event.track as VideoTrack })
          else this.update({ remoteAudio: event.track as AudioTrack })
        },
        onMessage: (message) => this.arrive(message),
        onChange: () => this.follow(),
      },
    })
    this.near = end
    this.far = end
    this.update({ ...IDLE, phase: 'calling', connection: end.connection, peerName, media: end.media })

    if (role === 'caller') {
      const offer = await end.connection.createOffer({ offerToReceiveAudio: true, offerToReceiveVideo: true })
      if (this.near !== end) return
      await end.connection.setLocalDescription(offer)
      if (this.near !== end) return
      this.room?.signal({ type: 'offer', sdp: offer })
    }
  }

  private async receive(signal: PeerSignal) {
    const end = this.near
    const connection = end?.connection
    if (end === undefined || connection === undefined) return

    if (signal.type === 'ice') {
      // Candidates can arrive before the description they belong to.
      if (this.hasRemoteDescription) await connection.addIceCandidate(signal.candidate).catch(() => {})
      else this.pendingIce.push(signal.candidate)
      return
    }

    await connection.setRemoteDescription(signal.sdp)
    if (this.near !== end) return
    this.hasRemoteDescription = true
    const queued = this.pendingIce
    this.pendingIce = []
    for (const candidate of queued) {
      if (this.near !== end) return
      await connection.addIceCandidate(candidate).catch(() => {})
    }

    if (signal.type === 'offer') {
      const answer = await connection.createAnswer()
      if (this.near !== end) return
      await connection.setLocalDescription(answer)
      if (this.near !== end) return
      this.room?.signal({ type: 'answer', sdp: answer })
    }
  }

  /** Mirrors what the sending end knows into the state the screen reads. */
  private follow() {
    const near = this.near
    if (near === undefined) return
    this.update({ channelOpen: near.messagesOpen, media: near.media, sealMessages: near.sealMessages })
  }

  private arrive(message: Omit<ReceivedMessage, 'id'>) {
    this.update({ lastReceived: { ...message, id: this.nextArrivalId++ } })
  }

  private closeEnds() {
    this.near?.close()
    if (this.far !== this.near) this.far?.close()
    this.near = undefined
    this.far = undefined
    this.pendingIce = []
    this.hasRemoteDescription = false
  }

  private fail(generation: number, problem: string) {
    if (generation !== this.generation) return
    this.end()
    this.update({ problem })
  }

  private update(patch: Partial<CallState>) {
    this.state = { ...this.state, ...patch }
    for (const listener of this.listeners) listener()
  }
}

/** A call session owned by the calling component. It hangs up when the component unmounts. */
export function useCallSession(): [CallState, CallSession] {
  const [session] = useState(() => new CallSession())
  const state = useSyncExternalStore(session.subscribe, session.getState)
  useEffect(() => () => session.end(), [session])
  return [state, session]
}
