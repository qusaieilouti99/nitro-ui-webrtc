import type { ServerWebSocket } from 'bun'

interface PeerData {
  id: string
  room?: string
  name: string
}

const PORT = Number(process.env.PORT ?? 9090)
const rooms = new Map<string, Set<ServerWebSocket<PeerData>>>()
let nextPeerSeq = 1

function now(): string {
  return new Date().toISOString().slice(11, 23)
}

function sendJson(ws: ServerWebSocket<PeerData>, payload: Record<string, unknown>) {
  try {
    ws.send(JSON.stringify(payload))
  } catch {
    // Socket already closing.
  }
}

function removeFromRoom(ws: ServerWebSocket<PeerData>) {
  const roomName = ws.data.room
  if (!roomName) return
  const members = rooms.get(roomName)
  if (!members) return
  members.delete(ws)
  ws.data.room = undefined

  console.log(`[${now()}] - ${ws.data.name} (${ws.data.id}) left room "${roomName}" (${members.size} left)`)
  for (const peer of members) {
    sendJson(peer, {
      type: 'peer-left',
      peerId: ws.data.id,
      peerName: ws.data.name,
    })
  }
  if (members.size === 0) {
    rooms.delete(roomName)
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
        summary[room] = [...members].map((m) => `${m.data.name} (${m.data.id})`)
      }
      return Response.json({ ok: true, port: PORT, rooms: summary })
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

      if (msg.type === 'join') {
        removeFromRoom(ws)
        const roomName = typeof msg.room === 'string' && msg.room.trim() ? msg.room.trim() : 'demo'
        const peerName = typeof msg.peerName === 'string' && msg.peerName.trim() ? msg.peerName.trim() : ws.data.id
        ws.data.room = roomName
        ws.data.name = peerName

        let members = rooms.get(roomName)
        if (!members) {
          members = new Set()
          rooms.set(roomName, members)
        }
        // Keep room clean at 2 active peers max by replacing stale same-name sockets if rejoining.
        for (const existing of [...members]) {
          if (existing.readyState !== 1) {
            members.delete(existing)
          }
        }
        members.add(ws)
        const list = [...members]
        console.log(`[${now()}] > ${peerName} (${ws.data.id}) joined room "${roomName}" (${list.length} peers)`)

        sendJson(ws, {
          type: 'joined',
          peerId: ws.data.id,
          room: roomName,
          peersInRoom: list.length,
        })

        if (list.length >= 2) {
          const caller = list[list.length - 2]
          const callee = list[list.length - 1]
          console.log(
            `[${now()}] * Pairing room "${roomName}": caller=${caller.data.name} <-> callee=${callee.data.name}`
          )
          sendJson(caller, {
            type: 'ready',
            role: 'caller',
            remoteId: callee.data.id,
            remoteName: callee.data.name,
          })
          sendJson(callee, {
            type: 'ready',
            role: 'callee',
            remoteId: caller.data.id,
            remoteName: caller.data.name,
          })
        }
        return
      }

      if (msg.type === 'leave') {
        removeFromRoom(ws)
        return
      }

      // Relay WebRTC signaling & metadata to all other peers in the same room.
      const roomName = ws.data.room
      if (!roomName) return
      const members = rooms.get(roomName)
      if (!members) return

      const out = JSON.stringify({
        ...msg,
        fromId: ws.data.id,
        fromName: ws.data.name,
      })
      for (const peer of members) {
        if (peer !== ws) {
          try {
            peer.send(out)
          } catch {
            // Ignore closed peer.
          }
        }
      }
    },
    close(ws) {
      removeFromRoom(ws)
    },
  },
})

console.log(`NitroUI WebRTC Signaling Server listening on ws://0.0.0.0:${server.port}`)
console.log(`Health endpoint: http://127.0.0.1:${server.port}/health`)
