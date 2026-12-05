import { WebSocket } from 'nitro-networking'
import type { IceCandidate, SessionDescription } from 'nitro-ui-webrtc'

/** What two peers exchange to set up a call. */
export type PeerSignal =
  | { type: 'offer'; sdp: SessionDescription }
  | { type: 'answer'; sdp: SessionDescription }
  | { type: 'ice'; candidate: IceCandidate }

export interface RoomEvents {
  /** The server accepted us into the room. */
  onJoined: () => void
  /** A second peer is here. The caller sends the offer. */
  onPaired: (role: 'caller' | 'callee', peerName: string) => void
  onSignal: (signal: PeerSignal) => void
  onPeerLeft: () => void
  /** The room already holds a call between two other peers. The socket is closed. */
  onRoomFull: () => void
  /** The socket failed or closed without being asked to. */
  onLost: (reason: string) => void
}

/** Turns what was typed into a `ws://` URL. A bare `host:port` is enough. */
export function signalingUrl(address: string): string {
  const trimmed = address.trim()
  if (trimmed.startsWith('ws://') || trimmed.startsWith('wss://')) return trimmed
  return `ws://${trimmed}`
}

/**
 * Client for `apps/example/signaling-server.ts`: joins a room of two, learns its
 * role when the second peer arrives, and relays offers, answers and ICE candidates.
 */
export class RoomSignaling {
  private socket: WebSocket | undefined

  constructor(url: string, room: string, peerName: string, events: RoomEvents) {
    const socket = new WebSocket(url)
    this.socket = socket

    socket.addOnOpenedListener(() => {
      this.send({ type: 'join', room, peerName })
    })

    socket.addOnMessageReceivedListener((raw) => {
      if (this.socket !== socket || typeof raw !== 'string') return
      let message: Record<string, unknown>
      try {
        message = JSON.parse(raw) as Record<string, unknown>
      } catch {
        return
      }
      switch (message.type) {
        case 'joined':
          events.onJoined()
          break
        case 'ready':
          events.onPaired(
            message.role === 'caller' ? 'caller' : 'callee',
            typeof message.remoteName === 'string' ? message.remoteName : 'The other phone'
          )
          break
        case 'offer':
        case 'answer':
          if (message.sdp !== undefined) events.onSignal({ type: message.type, sdp: message.sdp as SessionDescription })
          break
        case 'ice':
          if (message.candidate !== undefined) events.onSignal({ type: 'ice', candidate: message.candidate as IceCandidate })
          break
        case 'peer-left':
          events.onPeerLeft()
          break
        case 'room-full':
          // Let go of the socket first, so its closing is not reported as a lost connection.
          this.socket = undefined
          socket.close()
          events.onRoomFull()
          break
      }
    })

    socket.addOnErrorListener((error) => {
      if (this.socket !== socket) return
      this.socket = undefined
      events.onLost(error.message)
    })
    socket.addOnClosedListener(() => {
      if (this.socket !== socket) return
      this.socket = undefined
      events.onLost('The signaling server closed the connection.')
    })
  }

  signal(signal: PeerSignal) {
    this.send(signal)
  }

  /** Leaves the room and closes the socket. No further events are delivered. */
  close() {
    const socket = this.socket
    if (socket === undefined) return
    this.socket = undefined
    socket
      .send(JSON.stringify({ type: 'leave' }))
      .catch(() => {})
      .then(() => socket.close())
  }

  private send(payload: Record<string, unknown>) {
    this.socket?.send(JSON.stringify(payload)).catch(() => {})
  }
}
