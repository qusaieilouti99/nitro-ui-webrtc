# Integrations

A lot of WebRTC code is written for browsers: realtime AI APIs, SFU client SDKs, and your own web app. [`nitro-ui-webrtc-web-compat`](../packages/nitro-ui-webrtc-web-compat/README.md) gives that code the classes it expects, backed by the native engine.

This guide shows how to wire it up, gives recipes for common cases, and lists exactly where it differs from a browser.

- [Two ways to use it](#two-ways-to-use-it)
- [What a web SDK needs besides WebRTC](#what-a-web-sdk-needs-besides-webrtc)
- [Recipe: OpenAI Realtime API](#recipe-openai-realtime-api)
- [Recipe: SFU client SDKs](#recipe-sfu-client-sdks)
- [Recipe: your own browser code](#recipe-your-own-browser-code)
- [Differences from browser WebRTC](#differences-from-browser-webrtc)
- [Evaluating an SDK](#evaluating-an-sdk)

> **What is tested.** The compat layer is tested against its own API, in unit tests and on devices, including a full offer, answer and DataChannel round trip through the browser-style classes. The third-party SDKs named here are **not** part of that test suite. The recipes show the wiring and the places that usually need attention. Verify the SDK version you ship.

## Two ways to use it

### Import the classes

Use this when the WebRTC code is yours, or the SDK lets you pass the classes in.

```ts
import { RTCPeerConnection, MediaStream, mediaDevices } from 'nitro-ui-webrtc-web-compat'

const pc = new RTCPeerConnection({ iceServers: [{ urls: 'stun:stun.l.google.com:19302' }] })
```

Nothing global changes. This is the safer choice.

### Register globals

Use this when an SDK refers to `RTCPeerConnection` or `navigator.mediaDevices` by name.

```ts
import { registerWebRTCGlobals } from 'nitro-ui-webrtc-web-compat/globals'

registerWebRTCGlobals()
```

It sets these on `globalThis`: `RTCPeerConnection`, `RTCSessionDescription`, `RTCIceCandidate`, `RTCDataChannel`, `RTCRtpSender`, `RTCRtpReceiver`, `RTCRtpTransceiver`, `MediaStream` and `MediaStreamTrack`. It also sets `navigator.mediaDevices`, creating `navigator` if it does not exist.

Call it once, **before** the SDK's module is evaluated. Many SDKs check for these globals when they load. Imports run in order, so put the call in its own module and import that first:

```ts
// webrtc-globals.ts
import { registerWebRTCGlobals } from 'nitro-ui-webrtc-web-compat/globals'

registerWebRTCGlobals()
```

```ts
// index.tsx
import './webrtc-globals' // must be the first import
import { App } from './App' // anything that imports the SDK comes after
```

## What a web SDK needs besides WebRTC

This package covers the WebRTC surface only. SDKs usually reach for more.

| The SDK uses | In a NitroUI app |
| --- | --- |
| `fetch`, `Headers`, `AbortController` | `nitro-networking` provides them. Call `installNetworkingGlobals()` from `nitro-networking/installNetworkingGlobals`. |
| `WebSocket` | `nitro-networking` exports a `WebSocket` class, but its API is listener methods (`addOnMessageReceivedListener`, `send()` returning a promise), not `onmessage`. An SDK that opens its own socket needs a small browser-shaped adapter around it. |
| `<video>` and `<audio>` elements, `srcObject` | They do not exist. Render video with `<RTCVideoView />`. Remote audio plays through the device's audio session with no element. |
| `document`, `window`, `navigator.userAgent` | Not provided by this package. An SDK that sniffs the browser needs to be told which engine it is talking to, or given a minimal stub. |
| Permission prompts inside `getUserMedia()` | Call `MediaDevices.requestPermissions()` from `nitro-ui-webrtc` first. |

Check these before you start. The WebRTC part is usually the easy part.

## Recipe: OpenAI Realtime API

The Realtime API accepts a WebRTC connection: you send your microphone, it sends back speech, and events travel over a DataChannel. The connection is set up with one HTTP request that carries your SDP offer and returns the answer.

Because the app code is yours, import the classes directly.

```ts
import { AudioSession, MediaDevices } from 'nitro-ui-webrtc'
import { RTCPeerConnection, mediaDevices } from 'nitro-ui-webrtc-web-compat'
import { installNetworkingGlobals } from 'nitro-networking/installNetworkingGlobals'

installNetworkingGlobals() // provides fetch

export async function startRealtimeSession(ephemeralKey: string, sdpUrl: string) {
  // 1. Microphone and call audio.
  await MediaDevices.requestPermissions(false, true)
  await AudioSession.configure({ mode: 'voice-chat', defaultToSpeaker: true, allowBluetooth: true })
  await AudioSession.setActive(true)

  const stream = await mediaDevices.getUserMedia({ audio: true })

  // 2. Connection, microphone track and the events channel.
  const pc = new RTCPeerConnection()
  for (const track of stream.getTracks()) pc.addTrack(track, stream)

  const events = pc.createDataChannel('oai-events')
  events.onmessage = (event) => {
    const message = JSON.parse(event.data as string)
    console.log(message.type)
  }

  // 3. Offer out, answer back, over HTTP.
  const offer = await pc.createOffer()
  await pc.setLocalDescription(offer)

  const response = await fetch(sdpUrl, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${ephemeralKey}`,
      'Content-Type': 'application/sdp',
    },
    body: offer.sdp,
  })
  if (!response.ok) throw new Error(`Realtime session failed: ${response.status}`)

  await pc.setRemoteDescription({ type: 'answer', sdp: await response.text() })

  return {
    send: (event: object) => events.send(JSON.stringify(event)),
    close: async () => {
      events.close()
      pc.close()
      for (const track of stream.getTracks()) track.stop()
      await AudioSession.setActive(false)
    },
  }
}
```

Notes:

- **`sdpUrl` and the event format come from OpenAI's Realtime documentation.** Take the current endpoint and model parameters from there. They are not part of this library.
- **Mint the key on your server.** `ephemeralKey` is a short-lived client secret your backend requests from OpenAI. Never put your API key in the app.
- **You do not attach the remote audio to anything.** The model's voice arrives as a remote audio track and plays through the audio session. Route it with `AudioSession.selectRoute('speaker')` or `'earpiece'`.
- **To mute**, set `enabled = false` on the microphone track.
- The same shape works for any service that takes an SDP offer over HTTP and returns an answer.

## Recipe: SFU client SDKs

Client SDKs for SFUs such as LiveKit and mediasoup do three things: talk to their server over a WebSocket, drive one or two `RTCPeerConnection`s, and hand you tracks to render. The compat layer covers the second. You supply the first and replace the third.

### 1. Install globals before the SDK loads

```ts
import { installNetworkingGlobals } from 'nitro-networking/installNetworkingGlobals'
import { registerWebRTCGlobals } from 'nitro-ui-webrtc-web-compat/globals'

installNetworkingGlobals()
registerWebRTCGlobals()
```

### 2. Give the SDK a browser-shaped WebSocket if it opens its own

Both LiveKit's client and most mediasoup signaling layers expect `new WebSocket(url)` with `onopen`, `onmessage`, `onclose`, `onerror` and a synchronous `send()`. Wrap the `nitro-networking` socket:

```ts
import { WebSocket as NativeWebSocket } from 'nitro-networking'

class BrowserWebSocket {
  static readonly CONNECTING = 0
  static readonly OPEN = 1
  static readonly CLOSING = 2
  static readonly CLOSED = 3

  readyState = BrowserWebSocket.CONNECTING
  binaryType = 'arraybuffer'
  onopen: (() => void) | null = null
  onmessage: ((event: { data: string | ArrayBuffer }) => void) | null = null
  onclose: (() => void) | null = null
  onerror: ((event: { error: Error }) => void) | null = null

  private readonly socket: NativeWebSocket

  constructor(url: string) {
    this.socket = new NativeWebSocket(url)
    this.socket.addOnOpenedListener(() => {
      this.readyState = BrowserWebSocket.OPEN
      this.onopen?.()
    })
    this.socket.addOnMessageReceivedListener((data) => this.onmessage?.({ data }))
    this.socket.addOnClosedListener(() => {
      this.readyState = BrowserWebSocket.CLOSED
      this.onclose?.()
    })
    this.socket.addOnErrorListener((error) => this.onerror?.({ error }))
  }

  send(data: string | ArrayBuffer) {
    this.socket.send(data).catch((error) => this.onerror?.({ error }))
  }

  close() {
    this.readyState = BrowserWebSocket.CLOSING
    this.socket.close()
  }
}

;(globalThis as Record<string, unknown>).WebSocket = BrowserWebSocket
```

This is a starting point. If the SDK uses `addEventListener` on the socket, close codes, or subprotocols, extend it to match.

With mediasoup you write the signaling yourself, so you can skip the adapter and use the `nitro-networking` socket directly.

### 3. Tell the SDK which engine it is talking to

SDKs that detect the browser from `navigator.userAgent` will not recognize this environment. The engine is Chromium WebRTC M159 with Unified Plan, so choose the SDK's modern Chrome path where it lets you. With mediasoup-client, that means passing a handler name when you create the `Device` instead of relying on detection.

### 4. Render native tracks, not elements

Wherever the SDK would have you call something like `track.attach(videoElement)`, take the underlying `MediaStreamTrack` and give its native track to the view instead:

```tsx
import type { VideoTrack } from 'nitro-ui-webrtc'
import { RTCVideoView } from 'nitro-ui-webrtc-view'

// `mediaStreamTrack` is the compat MediaStreamTrack the SDK exposes for a participant.
<RTCVideoView
  track={mediaStreamTrack.nativeTrack as VideoTrack}
  objectFit="cover"
  layout={{ flex: 1 }}
/>
```

Audio needs nothing. Remote audio tracks play as soon as they arrive.

### 5. Know what the SDK will not find

Go through [Differences from browser WebRTC](#differences-from-browser-webrtc) with the SDK's features in mind. The ones that most often matter for SFU clients:

- **No insertable streams or `RTCRtpScriptTransform`.** An SDK's built-in end-to-end encryption that depends on them will not work. Use [`nitro-ui-webrtc-e2ee`](../packages/nitro-ui-webrtc-e2ee/README.md) on `sender.nativeSender` and `receiver.nativeReceiver`.
- **No `getDisplayMedia()`.** Start a capture with [`nitro-ui-webrtc-screen`](../packages/nitro-ui-webrtc-screen/README.md), wrap its native track in a compat `MediaStreamTrack`, and publish that.
- **`getParameters()` returns encodings only.** `codecs` and `headerExtensions` are empty. SDKs that read encodings and set `active`, `maxBitrate` or `scaleResolutionDownBy` work. SDKs that read negotiated codecs from parameters need the SDP instead.
- **No implicit rollback.** See below.

If an SDK needs more than this, using its server protocol with the core `nitro-ui-webrtc` API directly is often less work than shimming a browser.

## Recipe: your own browser code

If you are porting a web app's call code, import the classes and change three things.

**1. Ask for permission before `getUserMedia()`.**

```ts
import { MediaDevices } from 'nitro-ui-webrtc'
import { mediaDevices } from 'nitro-ui-webrtc-web-compat'

await MediaDevices.requestPermissions(true, true)
const stream = await mediaDevices.getUserMedia({
  audio: { echoCancellation: true, noiseSuppression: true },
  video: { facingMode: 'user', width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 30 } },
})
```

**2. Replace `<video>` with `<RTCVideoView />`.**

```tsx
// Browser:  videoElement.srcObject = event.streams[0]
// NitroUI:
pc.ontrack = (event) => {
  if (event.track.kind === 'video') setRemoteTrack(event.track.nativeTrack as VideoTrack)
}

<RTCVideoView track={remoteTrack} layout={{ flex: 1 }} />
```

**3. Expect `ArrayBuffer` on DataChannels.**

```ts
channel.onmessage = (event) => {
  if (typeof event.data === 'string') handleText(event.data)
  else handleBytes(new Uint8Array(event.data)) // always an ArrayBuffer, never a Blob
}
```

Everything else, including offers, answers, candidates, `addTrack`, `ontrack`, transceivers and `getStats()`, keeps its shape.

You can also mix the two APIs. Every wrapper exposes its native object, and you can wrap a native connection you already have:

```ts
const compat = new RTCPeerConnection(undefined, nativePeerConnection)
```

## Differences from browser WebRTC

These are all the known differences. If a feature is not listed and not in the [API summary](../packages/nitro-ui-webrtc-web-compat/README.md#api-summary), assume it is not implemented.

### Media and devices

| Browser | Here |
| --- | --- |
| `<video>.srcObject = stream` | No media elements. Use `<RTCVideoView track={track.nativeTrack} />`. |
| `getUserMedia()` prompts for permission | It does not prompt. Call `MediaDevices.requestPermissions()` first. |
| `getDisplayMedia()` | Not available. Use `nitro-ui-webrtc-screen`. |
| `enumerateDevices()` returns `groupId` | Returns `deviceId`, `kind`, `label` and `facing`. |
| `devicechange` events | `ondevicechange` exists but is never fired. |
| `track.clone()` makes an independent track | Returns a second wrapper around the same native track. Stopping one stops both. |
| `track.getCapabilities()` reflects the device | Returns fixed ranges. |
| `track.contentHint` influences encoding | Stored and returned, with no effect. |
| Audio `track.getSettings()` reflects the device | Reports the constraints you asked for. |
| Constraints with `exact` reject when unmet | Each constraint is reduced to one value (`exact`, then `ideal`, then `max`, then `min`) and passed to the camera as a preference. Nothing is rejected for being unmet. `aspectRatio`, `sampleRate` and `channelCount` are accepted and ignored. |

### Peer connection

| Browser | Here |
| --- | --- |
| Full `RTCConfiguration` | `iceServers`, `iceTransportPolicy`, `bundlePolicy`, `rtcpMuxPolicy` and `iceCandidatePoolSize`. |
| Applying a colliding offer rolls back implicitly | It does not. Call `setLocalDescription({ type: 'rollback', sdp: '' })` first. See [Glare and the polite peer](./SIGNALING_AND_TURN.md#glare-and-the-polite-peer). |
| `getStats()` resolves with an `RTCStatsReport` | Resolves with a `Map` of plain objects keyed by id, each with `id`, `type` and `timestamp`. |
| `icecandidateerror` events | `onicecandidateerror` exists but is never fired. |
| `addIceCandidate()` with no argument signals end of candidates | A `null`, `undefined` or empty candidate is ignored. |
| `RTCPeerConnection.generateCertificate()` | Not available. |
| `pc.sctp`, `sender.transport`, `RTCDtlsTransport` | Not available. |
| `sender.dtmf` | Not available. |
| `RTCRtpScriptTransform`, `createEncodedStreams()` | Not available. Use the native E2EE package. |

### Senders and receivers

| Browser | Here |
| --- | --- |
| `getParameters()` returns codecs, header extensions and RTCP | Real `encodings`. `codecs` and `headerExtensions` are empty, `rtcp.cname` is empty, and `transactionId` is generated. |
| `RTCRtpSender.getCapabilities()` returns header extensions | Real codecs, with `headerExtensions` empty. |
| `encoding.maxBitrate` | Supported, and mapped to the native `maxBitrateBps`. |

### DataChannel

| Browser | Here |
| --- | --- |
| `binaryType` may be `'blob'` or `'arraybuffer'` | Always `'arraybuffer'`. |
| `send()` accepts `Blob` | Accepts `string`, `ArrayBuffer` and typed arrays. |
| `send()` on a channel that is not open throws `InvalidStateError` | The same. It also throws `OperationError` if the native send queue rejects the message. |

### Events

Events are plain objects with the fields each handler needs, such as `event.candidate`, `event.track`, `event.streams`, `event.channel` and `event.data`. They are delivered through `on…` properties and `addEventListener`, including the `{ once: true }` option. They are not DOM `Event` instances, so there is no `preventDefault()`, bubbling or `instanceof Event`.

## Evaluating an SDK

Before you commit to an SDK, spend ten minutes on these:

1. **Search its source for `document.`, `window.` and `navigator.userAgent`.** Each hit is something to stub or avoid.
2. **Find how it opens its signaling connection.** A browser `WebSocket` needs the adapter above. An injectable transport is easier.
3. **Find how it renders.** If it insists on a media element, check that it also exposes the raw `MediaStreamTrack`.
4. **Check for `RTCRtpScriptTransform`, `createEncodedStreams`, `getDisplayMedia` and `generateCertificate`.** These have no compat equivalent.
5. **Run its connection flow in the example app's environment first**, on a device, and watch `WebRTCDebug.getStats()` from `nitro-ui-webrtc` after you disconnect. Counts that do not return to zero mean the SDK is holding tracks or connections you need to close yourself.

If you get an SDK working and it needed a shim, a pull request that adds the recipe here is very welcome.
