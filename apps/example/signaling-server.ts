import type { ServerWebSocket } from 'bun'

/**
 * Signaling for the example's "Two phones" call. A room seats two peers, and
 * whatever one of them says (an offer, an answer, ICE candidates) is passed to
 * the other. Media never comes through here.
 *
 *   bun run example:signaling
 *
 * Messages a client sends:     join { room, peerName } · leave · anything else is relayed
 * Messages the server sends:   joined · ready { role } · peer-left · room-full
 */

interface PeerData {
  id: string
  room?: string
  name: string
}

type Peer = ServerWebSocket<PeerData>

const PORT = Number(process.env.PORT ?? 9090)

/** A call is one offer and one answer, so a room never seats more than two. */
const ROOM_CAPACITY = 2

/** `WebSocket.OPEN`. */
const OPEN = 1

const rooms = new Map<string, Set<Peer>>()
let nextPeerSeq = 1

function now(): string {
  return new Date().toISOString().slice(11, 23)
}

function sendJson(ws: Peer, payload: Record<string, unknown>) {
  try {
    ws.send(JSON.stringify(payload))
  } catch {
    // Socket already closing.
  }
}

/** Frees the peer's seat and tells whoever is left. Safe to call for a peer that has no seat. */
function removeFromRoom(ws: Peer) {
  const roomName = ws.data.room
  if (roomName === undefined) return
  ws.data.room = undefined
  const members = rooms.get(roomName)
  if (members === undefined || !members.delete(ws)) return

  console.log(`[${now()}] - ${ws.data.name} (${ws.data.id}) left room "${roomName}" (${members.size} left)`)
  for (const peer of members) {
    sendJson(peer, { type: 'peer-left', peerId: ws.data.id, peerName: ws.data.name })
  }
  if (members.size === 0) rooms.delete(roomName)
}

/** Seats the peer, or returns false when the room already holds a call. */
function seat(ws: Peer, roomName: string): boolean {
  // A socket that dropped without a close frame must not keep its seat.
  for (const member of [...(rooms.get(roomName) ?? [])]) {
    if (member.readyState !== OPEN) removeFromRoom(member)
  }

  const members = rooms.get(roomName) ?? new Set<Peer>()
  if (members.size >= ROOM_CAPACITY) return false
  members.add(ws)
  rooms.set(roomName, members)
  ws.data.room = roomName
  return true
}

function join(ws: Peer, msg: Record<string, unknown>) {
  removeFromRoom(ws)
  const roomName = typeof msg.room === 'string' && msg.room.trim() ? msg.room.trim() : 'demo'
  ws.data.name = typeof msg.peerName === 'string' && msg.peerName.trim() ? msg.peerName.trim() : ws.data.id

  if (!seat(ws, roomName)) {
    console.log(`[${now()}] ! ${ws.data.name} (${ws.data.id}) turned away: room "${roomName}" is full`)
    // The peer is not seated, so nothing it sends is relayed into the call already in the room.
    sendJson(ws, {
      type: 'room-full',
      room: roomName,
      capacity: ROOM_CAPACITY,
      message: `Room "${roomName}" already has ${ROOM_CAPACITY} peers in a call. Hang up on one of them, or join another room.`,
    })
    return
  }

  const members = [...(rooms.get(roomName) ?? [])]
  console.log(`[${now()}] > ${ws.data.name} (${ws.data.id}) joined room "${roomName}" (${members.length} of ${ROOM_CAPACITY})`)
  sendJson(ws, { type: 'joined', peerId: ws.data.id, room: roomName, peersInRoom: members.length })

  if (members.length === ROOM_CAPACITY) {
    // Whoever was waiting makes the offer.
    const [caller, callee] = members
    console.log(`[${now()}] * Pairing room "${roomName}": caller=${caller.data.name} <-> callee=${callee.data.name}`)
    sendJson(caller, { type: 'ready', role: 'caller', remoteId: callee.data.id, remoteName: callee.data.name })
    sendJson(callee, { type: 'ready', role: 'callee', remoteId: caller.data.id, remoteName: caller.data.name })
  }
}

/** Passes a signaling message to the other peer in the sender's room. */
function relay(ws: Peer, msg: Record<string, unknown>) {
  const members = ws.data.room === undefined ? undefined : rooms.get(ws.data.room)
  if (members === undefined) return
  const out = JSON.stringify({ ...msg, fromId: ws.data.id, fromName: ws.data.name })
  for (const peer of members) {
    if (peer === ws) continue
    try {
      peer.send(out)
    } catch {
      // Ignore a closed peer. Its close event frees the seat.
    }
  }
}

const server = Bun.serve<PeerData>({
  hostname: '0.0.0.0',
  port: PORT,
  fetch(req, srv) {
    const url = new URL(req.url)
    if (url.pathname === '/health') {
      const summary: Record<string, string[]> = {}
      for (const [room, members] of rooms) {
        summary[room] = [...members].map((member) => `${member.data.name} (${member.data.id})`)
      }
      return Response.json({ ok: true, port: PORT, roomCapacity: ROOM_CAPACITY, rooms: summary })
    }
    const id = `peer-${nextPeerSeq++}`
    if (srv.upgrade(req, { data: { id, name: id } })) {
      return
    }
    return new Response('NitroUI WebRTC Signaling Server — connect via WebSocket', { status: 200 })
  },
  websocket: {
    open(ws) {
      console.log(`[${now()}] + WebSocket connected: ${ws.data.id}`)
    },
    message(ws, raw) {
      const text = typeof raw === 'string' ? raw : new TextDecoder().decode(raw)
      let msg: Record<string, unknown>
      try {
        msg = JSON.parse(text) as Record<string, unknown>
      } catch {
        return
      }

      if (msg.type === 'join') join(ws, msg)
      else if (msg.type === 'leave') removeFromRoom(ws)
      else relay(ws, msg)
    },
    close(ws) {
      removeFromRoom(ws)
    },
  },
})

console.log(`NitroUI WebRTC Signaling Server listening on ws://0.0.0.0:${server.port}`)
console.log(`Health endpoint: http://127.0.0.1:${server.port}/health`)
