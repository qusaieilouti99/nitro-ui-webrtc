# nitro-ui-webrtc-web-compat

The browser WebRTC API (`RTCPeerConnection`, `MediaStream`, `navigator.mediaDevices`) on top of [`nitro-ui-webrtc`](https://www.npmjs.com/package/nitro-ui-webrtc), so code and SDKs written for the web run in a [NitroUI](https://nitro-ui.com) app.

[![npm](https://img.shields.io/npm/v/nitro-ui-webrtc-web-compat.svg)](https://www.npmjs.com/package/nitro-ui-webrtc-web-compat)
![stability: experimental](https://img.shields.io/badge/stability-experimental-f59e0b.svg)
[![license: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](https://github.com/qusaieilouti99/nitro-ui-webrtc/blob/main/LICENSE)

> **Stability: Experimental.** It covers the part of the W3C API that calling SDKs use most. It is not a complete browser implementation, and its surface may change in any release. The differences are listed below.

It is plain TypeScript with no native code of its own. Every class wraps a native object from `nitro-ui-webrtc` and gives you a way back to it.

## Installation

```bash
bun add nitro-ui-webrtc nitro-ui-webrtc-web-compat
bun run nitro-ui prepare
```

| Peer dependency | Version |
| --- | --- |
| `nitro-ui-webrtc` | `>=0.1.0 <1.0.0` |

Camera and microphone permissions are described in the [`nitro-ui-webrtc` README](https://www.npmjs.com/package/nitro-ui-webrtc).

## Example

Import the classes directly when the code is yours:

```ts
import { MediaDevices, type VideoTrack } from 'nitro-ui-webrtc'
import { RTCPeerConnection, mediaDevices } from 'nitro-ui-webrtc-web-compat'

// The compat getUserMedia() does not show the permission prompt. Ask first.
await MediaDevices.requestPermissions(true, true)

const stream = await mediaDevices.getUserMedia({
  audio: true,
  video: { facingMode: 'user', width: { ideal: 1280 }, height: { ideal: 720 } },
})

const pc = new RTCPeerConnection({
  iceServers: [{ urls: 'stun:stun.l.google.com:19302' }],
})

for (const track of stream.getTracks()) pc.addTrack(track, stream)

pc.onicecandidate = (event) => {
  if (event.candidate) signaling.send({ type: 'candidate', candidate: event.candidate })
}

pc.ontrack = (event) => {
  if (event.track.kind === 'video') {
    // There is no <video srcObject>. Hand the native track to <RTCVideoView />.
    showRemoteVideo(event.track.nativeTrack as VideoTrack)
  }
}

const offer = await pc.createOffer()
await pc.setLocalDescription(offer)
signaling.send({ type: 'offer', sdp: offer.sdp })
```

Register globals when a third-party SDK reaches for `RTCPeerConnection` or `navigator.mediaDevices` by name:

```ts
import { registerWebRTCGlobals } from 'nitro-ui-webrtc-web-compat/globals'

// Call this once, before the SDK is imported or constructed.
registerWebRTCGlobals()
```

Nothing is installed on `globalThis` until you call it.

## API summary

| Export | Notes |
| --- | --- |
| `RTCPeerConnection` | `createOffer`, `createAnswer`, `setLocalDescription` (also with no arguments), `setRemoteDescription`, `addIceCandidate`, `addTrack`, `removeTrack`, `addTransceiver`, `getSenders`, `getReceivers`, `getTransceivers`, `createDataChannel`, `getStats`, `getConfiguration`, `setConfiguration`, `restartIce`, `close`. State getters, `currentLocalDescription` / `pendingLocalDescription` and their remote counterparts, `canTrickleIceCandidates`. |
| `RTCDataChannel` | `send(string \| ArrayBuffer \| ArrayBufferView)`, `close`, `bufferedAmount`, `bufferedAmountLowThreshold`, `onopen`, `onmessage`, `onclosing`, `onclose`, `onerror`, `onbufferedamountlow`. |
| `RTCRtpSender`, `RTCRtpReceiver`, `RTCRtpTransceiver` | `replaceTrack`, `getParameters` / `setParameters` with `maxBitrate`, `getStats`, `getCapabilities`, `setCodecPreferences`, `direction`, `stop`. |
| `MediaStream`, `MediaStreamTrack` | `getTracks`, `getAudioTracks`, `getVideoTracks`, `addTrack`, `removeTrack`, `clone`; `enabled`, `stop`, `getSettings`, `applyConstraints`, `onended`, `onmute`, `onunmute`. |
| `mediaDevices` | `getUserMedia(constraints)`, `enumerateDevices()`, `getSupportedConstraints()`. |
| `RTCSessionDescription`, `RTCIceCandidate` | Plain value classes. |
| `registerWebRTCGlobals()` | Installs all of the above on `globalThis` and sets `navigator.mediaDevices`. |

Every event works through both `on…` properties and `addEventListener` / `removeEventListener`.

### Getting back to the native object

| Wrapper | Native object |
| --- | --- |
| `RTCPeerConnection` | `pc.nativePeerConnection` |
| `RTCDataChannel` | `channel.nativeChannel` |
| `MediaStreamTrack` | `track.nativeTrack` |
| `RTCRtpSender` / `RTCRtpReceiver` | `sender.nativeSender` / `receiver.nativeReceiver` |
| `RTCRtpTransceiver` | `transceiver.nativeTransceiver` |

Use these to render with [`<RTCVideoView />`](https://www.npmjs.com/package/nitro-ui-webrtc-view), apply filters, or attach end-to-end encryption. You can also wrap a native connection you already have: `new RTCPeerConnection(undefined, nativePeerConnection)`.

## Differences from a browser

**Rendering and capture**

- There is no `<video>` element and no `srcObject`. Render with `<RTCVideoView track={track.nativeTrack} />`.
- `getUserMedia()` does not show the permission prompt. Call `MediaDevices.requestPermissions()` from `nitro-ui-webrtc` first.
- There is no `getDisplayMedia()`. Use [`nitro-ui-webrtc-screen`](https://www.npmjs.com/package/nitro-ui-webrtc-screen).
- `enumerateDevices()` returns `deviceId`, `kind`, `label` and `facing`. There is no `groupId`, and `devicechange` is never fired.
- `MediaStreamTrack.clone()` returns a new wrapper around the same native track, so stopping one stops both.
- `MediaStreamTrack.getCapabilities()` returns fixed ranges, `contentHint` is stored but has no effect, and audio `getSettings()` reports the constraints you asked for.

**Peer connection**

- The configuration supports `iceServers`, `iceTransportPolicy`, `bundlePolicy`, `rtcpMuxPolicy` and `iceCandidatePoolSize`. Other fields are ignored.
- `getStats()` resolves with a `Map` of plain objects keyed by stat id, each with `id`, `type` and `timestamp`.
- `onicecandidateerror` exists but is never fired.
- `addIceCandidate()` with `null`, `undefined` or an empty candidate does nothing.
- `RTCRtpSender.getParameters()` returns real encodings, with `codecs` and `headerExtensions` empty and a generated `transactionId`.
- Not provided: DTMF, `sender.transport`, `pc.sctp`, insertable streams, `RTCRtpScriptTransform`, `RTCPeerConnection.generateCertificate`.

**DataChannel**

- `binaryType` is always `'arraybuffer'`. There is no `Blob`.
- `send()` throws `InvalidStateError` when the channel is not open.

## Platform notes

- Works the same on iOS and Android, because all native behavior comes from `nitro-ui-webrtc`.
- Web SDKs usually also need `fetch` and `WebSocket`. Those come from your NitroUI networking setup, not from this package. See the [integrations guide](https://github.com/qusaieilouti99/nitro-ui-webrtc/blob/main/docs/INTEGRATIONS.md).
- For end-to-end encryption, attach cryptors to `sender.nativeSender` and `receiver.nativeReceiver`.

## Learn more

- [Integrations](https://github.com/qusaieilouti99/nitro-ui-webrtc/blob/main/docs/INTEGRATIONS.md): OpenAI Realtime, LiveKit, mediasoup and other web-first SDKs
- [Signaling and TURN](https://github.com/qusaieilouti99/nitro-ui-webrtc/blob/main/docs/SIGNALING_AND_TURN.md)
- [Troubleshooting](https://github.com/qusaieilouti99/nitro-ui-webrtc/blob/main/docs/TROUBLESHOOTING.md)
- [Changelog](https://github.com/qusaieilouti99/nitro-ui-webrtc/blob/main/packages/nitro-ui-webrtc-web-compat/CHANGELOG.md)

## License

MIT
