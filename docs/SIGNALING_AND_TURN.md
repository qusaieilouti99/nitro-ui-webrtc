# Signaling and TURN

WebRTC sends media directly between two devices. Before it can, the devices have to tell each other what they want to send and where they can be reached. This guide covers that exchange and the servers that help a connection get through real networks.

- [What peers exchange](#what-peers-exchange)
- [Offer and answer](#offer-and-answer)
- [Trickle ICE](#trickle-ice)
- [Glare and the polite peer](#glare-and-the-polite-peer)
- [Renegotiation](#renegotiation)
- [STUN and TURN](#stun-and-turn)
- [ICE restart](#ice-restart)
- [Watching a connection](#watching-a-connection)

The code uses the core API from `nitro-ui-webrtc`. `signaling` stands for your own transport: a WebSocket, an HTTP endpoint, a push message, anything that delivers a message to the other device. [Getting started](./GETTING_STARTED.md#5-call-another-device) has a small WebSocket version.

## What peers exchange

Three kinds of message, and nothing else:

| Message | Says | Type |
| --- | --- | --- |
| Offer | "Here is what I want to send and receive." | `SessionDescription` with `type: 'offer'` |
| Answer | "Here is what I agree to." | `SessionDescription` with `type: 'answer'` |
| ICE candidate | "Here is an address you might reach me on." | `IceCandidate` |

Both types are plain objects, so they pass through `JSON.stringify` unchanged:

```ts
interface SessionDescription {
  type: 'offer' | 'pranswer' | 'answer' | 'rollback'
  sdp: string
}

interface IceCandidate {
  candidate: string
  sdpMid?: string
  sdpMLineIndex?: number
}
```

Your signaling server does not need to understand any of it. It only has to deliver each message to the right peer, in order.

## Offer and answer

The caller:

```ts
const offer = await pc.createOffer()
await pc.setLocalDescription(offer)
signaling.send({ type: 'offer', description: offer })
```

The callee:

```ts
await pc.setRemoteDescription(offer)
const answer = await pc.createAnswer()
await pc.setLocalDescription(answer)
signaling.send({ type: 'answer', description: answer })
```

The caller again:

```ts
await pc.setRemoteDescription(answer)
```

`pc.signalingState` tells you where you are:

| Step | Caller | Callee |
| --- | --- | --- |
| Start | `stable` | `stable` |
| Offer set | `have-local-offer` | `have-remote-offer` |
| Answer set | `stable` | `stable` |

Add your tracks and create your DataChannels **before** `createOffer()`. The offer describes what exists at that moment.

`setLocalDescription()` also works with no argument. It creates the right description for the current state, an offer when stable and an answer when a remote offer is set, and applies it. Read the result from `pc.localDescription`:

```ts
await pc.setLocalDescription()
signaling.send({ type: 'offer', description: pc.localDescription! })
```

## Trickle ICE

Finding addresses takes time. Instead of waiting for all of them, each side sends candidates as they are found. This is trickle ICE, and it is why calls connect quickly.

```ts
pc.addOnIceCandidateListener((candidate) => {
  if (candidate) {
    signaling.send({ type: 'candidate', candidate })
  } else {
    // `undefined` means this side has finished gathering.
  }
})
```

On the receiving side:

```ts
await pc.addIceCandidate(candidate)
```

Two details matter in practice.

**A candidate must not be added before the remote description.** Candidates and descriptions travel separately and can arrive in either order. Hold candidates until `setRemoteDescription()` has resolved:

```ts
const waiting: IceCandidate[] = []
let hasRemoteDescription = false

async function onRemoteDescription(description: SessionDescription) {
  await pc.setRemoteDescription(description)
  hasRemoteDescription = true
  for (const candidate of waiting.splice(0)) await pc.addIceCandidate(candidate)
}

async function onRemoteCandidate(candidate: IceCandidate) {
  if (hasRemoteDescription) await pc.addIceCandidate(candidate)
  else waiting.push(candidate)
}
```

**You cannot miss your own candidates.** Gathering starts as soon as `setLocalDescription()` resolves. If you attach `addOnIceCandidateListener` a little later, the candidates found in between are held and delivered, in order, to the first listener.

### Sending everything at once

Some signaling has no channel for candidates, for example a single HTTP request and response. In that case wait until gathering is complete and send the final description, which then contains every candidate:

```ts
function gatheringComplete(pc: PeerConnection): Promise<void> {
  if (pc.iceGatheringState === 'complete') return Promise.resolve()
  return new Promise((resolve) => {
    const subscription = pc.addOnIceGatheringStateChangeListener((state) => {
      if (state === 'complete') {
        subscription.remove()
        resolve()
      }
    })
  })
}

await pc.setLocalDescription(await pc.createOffer())
await gatheringComplete(pc)
const completeOffer = pc.localDescription! // includes all candidates
```

This is simpler and slower. Use trickle when you can.

## Glare and the polite peer

Glare is when both sides send an offer at the same moment. Each is in `have-local-offer` and receives an offer it cannot apply.

The simplest fix is to avoid it: decide once who makes offers. In a one-to-one call, the caller offers and the callee only answers.

When either side may need to renegotiate at any time, give the two peers different roles. The **polite** peer gives way when offers collide. The **impolite** peer ignores the incoming offer and carries on. Assign the roles by something both sides already agree on, such as who joined first or whose id sorts lower.

Either side can now send an offer or an answer, so both travel as one `description` message:

```ts
function negotiate(pc: PeerConnection, signaling: Signaling, polite: boolean) {
  let makingOffer = false
  let ignoringOffer = false

  pc.addOnNegotiationNeededListener(async () => {
    try {
      makingOffer = true
      await pc.setLocalDescription()
      signaling.send({ type: 'description', description: pc.localDescription! })
    } finally {
      makingOffer = false
    }
  })

  signaling.onMessage(async (message) => {
    if (message.type === 'description') {
      const { description } = message
      const collision =
        description.type === 'offer' && (makingOffer || pc.signalingState !== 'stable')

      ignoringOffer = !polite && collision
      if (ignoringOffer) return

      if (collision) {
        // The polite peer withdraws its own offer first.
        await pc.setLocalDescription({ type: 'rollback', sdp: '' })
      }

      await pc.setRemoteDescription(description)

      if (description.type === 'offer') {
        await pc.setLocalDescription()
        signaling.send({ type: 'description', description: pc.localDescription! })
      }
    } else if (message.type === 'candidate') {
      try {
        await pc.addIceCandidate(message.candidate)
      } catch (error) {
        // Candidates for an offer we ignored are expected to fail.
        if (!ignoringOffer) throw error
      }
    }
  })
}
```

One thing differs from browser code you may have seen. A browser rolls back automatically when a polite peer applies a colliding offer. The native engine does not, so the polite peer rolls back explicitly, as above.

## Renegotiation

A call changes while it runs. Some changes need a new offer and answer. Some do not.

| Change | Needs a new offer? |
| --- | --- |
| Add a track with `addTrack()` or `addTransceiver()` | Yes |
| Remove a track with `removeTrack()` | Yes |
| Change a transceiver's `direction` | Yes |
| Create the first DataChannel | Yes |
| Create another DataChannel | No |
| Swap what a sender sends with `sender.replaceTrack()` | No |
| Mute with `track.enabled = false` | No |
| Change bitrate or resolution with `sender.setParameters()` | No |
| Switch camera with `videoTrack.switchCamera()` | No |

When a new offer is needed, the connection tells you:

```ts
pc.addOnNegotiationNeededListener(async () => {
  await pc.setLocalDescription()
  signaling.send({ type: 'offer', description: pc.localDescription! })
})
```

Then the same offer and answer steps run again on the existing connection. Media that is already flowing keeps flowing.

To switch between camera and screen during a call, prefer `replaceTrack()`. It takes effect immediately and involves no signaling.

## STUN and TURN

A device on Wi-Fi or mobile data usually does not know its public address, and its network may block incoming connections. Two kinds of server help.

- **STUN** tells a device what its address looks like from the outside. It is cheap, carries no media, and is enough when both networks allow direct connections.
- **TURN** relays the media when a direct connection is impossible. It carries all of the call's traffic, so it costs bandwidth, and you need one for calls to work reliably on mobile and corporate networks.

```ts
const pc = new PeerConnection({
  iceServers: [
    { urls: ['stun:stun.example.com:3478'] },
    {
      urls: [
        'turn:turn.example.com:3478?transport=udp',
        'turn:turn.example.com:3478?transport=tcp',
        'turns:turn.example.com:443?transport=tcp',
      ],
      username: 'user',
      credential: 'secret',
    },
  ],
})
```

`urls` is always an array. List UDP first, then TCP, then TLS on port 443. ICE tries them all and keeps the best path that works. The TLS entry is the one that gets through networks that only allow web traffic.

### Credentials

Do not ship a long-lived TURN password in your app. Have your server issue short-lived credentials when a call starts, and pass them in when you create the connection. Most TURN servers and hosted TURN services support this.

If credentials expire during a long call, replace them without recreating the connection:

```ts
pc.setConfiguration({
  iceServers: [{ urls: ['turns:turn.example.com:443?transport=tcp'], username, credential }],
})
```

`setConfiguration()` is synchronous and throws if the connection is closed or the engine rejects the change. New servers are used the next time ICE gathers, which you can trigger with an [ICE restart](#ice-restart).

### Forcing the relay

```ts
const pc = new PeerConnection({
  iceServers: [turnServer],
  iceTransportPolicy: 'relay',
})
```

With `'relay'`, only TURN candidates are used. Use it to test that your TURN server works, or when you do not want peers to learn each other's IP addresses. The default, `'all'`, uses a direct path when one exists.

### Other options

| Option | Values | What it does |
| --- | --- | --- |
| `iceCandidatePoolSize` | number | Gathers candidates before `setLocalDescription()` so the first connection is faster. |
| `continualGatheringPolicy` | `'gather-once'`, `'gather-continually'` | With `'gather-continually'`, the engine keeps looking for new candidates as networks come and go, which helps when a phone moves between Wi-Fi and mobile data. |
| `bundlePolicy` | `'balanced'`, `'max-compat'`, `'max-bundle'` | How media sections share transports. |
| `rtcpMuxPolicy` | `'negotiate'`, `'require'` | Whether RTCP shares the RTP port. |

## ICE restart

When the network path dies, for example when a phone leaves Wi-Fi, the connection can find a new path without tearing the call down. That is an ICE restart: new candidates, same call.

```ts
pc.addOnConnectionStateChangeListener((state) => {
  if (state === 'failed') pc.restartIce()
})
```

`restartIce()` marks the connection as needing a restart and fires the negotiation-needed listener. Your normal renegotiation code then sends a new offer, and that offer carries fresh ICE credentials. If you already have the listener from [Renegotiation](#renegotiation), there is nothing else to write.

If you drive offers yourself, ask for the restart directly:

```ts
const offer = await pc.createOffer({ iceRestart: true })
await pc.setLocalDescription(offer)
signaling.send({ type: 'offer', description: offer })
```

Only the side that makes offers should restart. `'disconnected'` often recovers by itself within a few seconds, so wait for `'failed'`, or for `'disconnected'` to last, before restarting.

An ICE restart needs working signaling. If your signaling socket died with the network, reconnect it first.

## Watching a connection

Every state is a cached, synchronous read, and each has a listener:

| Property | Listener | Tells you |
| --- | --- | --- |
| `connectionState` | `addOnConnectionStateChangeListener` | The overall state: `new`, `connecting`, `connected`, `disconnected`, `failed`, `closed`. Drive your UI from this one. |
| `iceConnectionState` | `addOnIceConnectionStateChangeListener` | The ICE layer alone. |
| `iceGatheringState` | `addOnIceGatheringStateChangeListener` | Whether this side is still finding candidates. |
| `signalingState` | `addOnSignalingStateChangeListener` | Where the offer and answer exchange stands. |

In a component, `usePeerConnectionState(pc)` from `nitro-ui-webrtc/hooks` gives you all four and the remote tracks.

### Is the call relayed?

`getStats()` returns the engine's statistics. The selected candidate pair shows which path won:

```ts
const report = await pc.getStats()

const transport = report.entries.find((entry) => entry.type === 'transport')
const pair = report.entries.find(
  (entry) => entry.id === transport?.values.selectedCandidatePairId
)
const local = report.entries.find((entry) => entry.id === pair?.values.localCandidateId)

console.log(local?.values.candidateType) // 'host', 'srflx', 'prflx' or 'relay'
```

`'relay'` means the call is going through TURN. `useConnectionStats(pc)` gives you bitrate, packet loss and round-trip time without reading the report yourself.

## Checklist for production

- Signaling delivers messages in order, to the right peer, and reconnects.
- Candidates are held until the remote description is set.
- One side makes offers, or both sides use the polite and impolite roles.
- A TURN server is configured, with UDP, TCP and TLS on 443, and short-lived credentials.
- `'failed'` triggers an ICE restart, and the UI shows the reconnecting state.
- The connection, tracks and audio session are closed when the call ends.
