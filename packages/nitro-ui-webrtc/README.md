# nitro-ui-webrtc

Chromium's WebRTC for [NitroUI](https://nitro-ui.com): peer connections, camera and microphone capture, DataChannels and audio routing as native modules, with the media kept off the UI thread.

[![npm](https://img.shields.io/npm/v/nitro-ui-webrtc.svg)](https://www.npmjs.com/package/nitro-ui-webrtc)
![stability: beta](https://img.shields.io/badge/stability-beta-2563eb.svg)
![engine: Chromium M159](https://img.shields.io/badge/engine-Chromium%20M159-2563eb.svg)
[![license: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](https://github.com/qusaieilouti99/nitro-ui-webrtc/blob/main/LICENSE)

> **Stability: Beta.** The API is settled for the `0.x` line. Breaking changes are still possible in a minor release and will be called out in the changelog.

This is the headless core. It has no UI and does not need React. Add [`nitro-ui-webrtc-view`](https://www.npmjs.com/package/nitro-ui-webrtc-view) when you want to draw video.

## Why

- **Your UI thread stays free.** NitroUI runs JavaScript on the main thread. Signaling, capture, audio and rendering each run on their own native thread, and state such as `pc.connectionState` is a cached read that never waits on them.
- **Native objects, not strings.** A camera is a `VideoTrack` you pass to a view. Binary DataChannel messages are `ArrayBuffer`s. There are no stream URLs and no Base64.
- **A current engine.** It ships Chromium WebRTC M159 (`159.8154.2`) as a prebuilt binary, so there is nothing to compile.

## Installation

```bash
bun add nitro-ui-webrtc
bun run nitro-ui prepare
```

`nitro-ui prepare` links the native module into your iOS and Android projects. The engine binary is fetched and verified on the first native build.

| Requirement | Version |
| --- | --- |
| NitroUI | `0.3.0` or newer |
| `nitro-core` (peer dependency) | `>=1.0.0-alpha.0`, already present in a NitroUI app |
| `react` (optional peer dependency) | `>=19.0.0`, only for `nitro-ui-webrtc/hooks` |
| iOS | 16.0 or newer, built with a Swift 6.4 toolchain |
| Android | Tested with `minSdk 26` and `compileSdk 36` |

### Permissions

iOS, in `Info.plist`:

```xml
<key>NSCameraUsageDescription</key>
<string>The camera is used for video calls.</string>
<key>NSMicrophoneUsageDescription</key>
<string>The microphone is used for calls.</string>
```

Android, in `AndroidManifest.xml`:

```xml
<uses-permission android:name="android.permission.INTERNET" />
<uses-permission android:name="android.permission.ACCESS_NETWORK_STATE" />
<uses-permission android:name="android.permission.CAMERA" />
<uses-permission android:name="android.permission.RECORD_AUDIO" />
<uses-permission android:name="android.permission.MODIFY_AUDIO_SETTINGS" />
<uses-permission android:name="android.permission.BLUETOOTH_CONNECT" />
```

## Example

`signaling` below stands for your own transport, such as a WebSocket. WebRTC does not define one.

```ts
import { AudioSession, MediaDevices, PeerConnection, type VideoTrack } from 'nitro-ui-webrtc'

// Ask first. getUserMedia() never shows the permission prompt by itself.
await MediaDevices.requestPermissions(true, true)

const { audioTrack, videoTrack } = await MediaDevices.getUserMedia({
  enableAudio: true,
  enableVideo: true,
  video: { facing: 'front', width: 1280, height: 720, fps: 30 },
})

await AudioSession.configure({ mode: 'video-chat', defaultToSpeaker: true, allowBluetooth: true })
await AudioSession.setActive(true)

const pc = new PeerConnection({
  iceServers: [{ urls: ['stun:stun.l.google.com:19302'] }],
})

if (audioTrack) pc.addTrack(audioTrack, ['call'])
if (videoTrack) pc.addTrack(videoTrack, ['call'])

pc.addOnIceCandidateListener((candidate) => {
  // `undefined` means gathering has finished.
  if (candidate) signaling.send({ type: 'candidate', candidate })
})

pc.addOnTrackListener((event) => {
  if (event.track.kind === 'video') showRemoteVideo(event.track as VideoTrack)
})

const offer = await pc.createOffer()
await pc.setLocalDescription(offer)
signaling.send({ type: 'offer', description: offer })

// When the answer and the remote candidates arrive:
//   await pc.setRemoteDescription(answer)
//   await pc.addIceCandidate(candidate)
```

Clean up when the call ends. Native capture and connections live until you close them:

```ts
pc.close()
audioTrack?.stop()
videoTrack?.stop()
await AudioSession.setActive(false)
```

### DataChannels

```ts
const channel = pc.createDataChannel('chat', { ordered: true })

channel.addOnStateChangeListener((state) => {
  if (state === 'open') channel.sendText('hello')
})
channel.addOnTextMessageListener((text) => console.log(text))
channel.addOnBinaryMessageListener((data: ArrayBuffer) => console.log(data.byteLength))

channel.sendBinary(new Uint8Array([1, 2, 3]).buffer)
```

### React hooks

```tsx
import { useUserMedia, usePeerConnectionState } from 'nitro-ui-webrtc/hooks'

const media = useUserMedia({ constraints: { enableAudio: true, enableVideo: true } })
const { connectionState, remoteTracks } = usePeerConnectionState(pc)
```

`useUserMedia` requests permissions itself and stops its tracks when the component unmounts.

## API summary

| Export | What it is |
| --- | --- |
| `PeerConnection` | `createOffer`, `createAnswer`, `setLocalDescription`, `setRemoteDescription`, `addIceCandidate`, `setConfiguration`, `restartIce`, `getStats`, `addTrack`, `removeTrack`, `addTransceiver`, `getSenders`, `getReceivers`, `getTransceivers`, `createDataChannel`, `close`, and `addOn…Listener` methods for ICE candidates, tracks, data channels, negotiation, and each state. Unified Plan only. |
| `MediaDevices` | Static `enumerateDevices`, `checkPermissions`, `requestPermissions(camera, microphone)`, `getUserMedia(constraints)`, and `getVideoTrack(trackId)` for tracks created natively, such as a screen capture. |
| `VideoTrack` | `getSettings`, `switchCamera`, `setZoom`, `setTorch`, `applyConstraints`, `isLocal`, plus everything on `MediaStreamTrack`. |
| `AudioTrack` | `volume` and `addOnAudioLevelListener(intervalMs, listener)`, plus everything on `MediaStreamTrack`. |
| `MediaStreamTrack` | `id`, `kind`, `label`, `muted`, `readyState`, settable `enabled`, `stop`, `addOnEndedListener`, `addOnMuteChangeListener`. |
| `DataChannel` | `sendText`, `sendBinary`, `bufferedAmount`, `bufferedAmountLowThreshold`, `readyState`, `close`, and listeners for text, binary, state and buffered-amount-low. |
| `RtpSender` / `RtpReceiver` | `replaceTrack`, `getParameters`, `setParameters`, `getStats`, and the native frame encryption and frame transform hooks used by plugins. |
| `RtpTransceiver` | `mid`, `direction`, `currentDirection`, `setCodecPreferences`, `stop`, and static `getSenderCapabilities`, `getReceiverCapabilities`, `getCapabilities`. |
| `AudioSession` | Static `configure`, `setActive`, `getAvailableRoutes`, `selectRoute`, `selectRouteById`, `addOnRouteChangeListener`. For audio plugins, static `isNativeAudioProcessingSupported()` and `setNativeAudioBridge(handle)`. |
| `WebRTCDebug` | Static `getStats()`: engine milestone, which native hooks the engine has (`supportsNativeFrameEncryption`, `supportsNativeAudioProcessing`), and live counts of peer connections, tracks, data channels and video views. |
| `createSimulcastEncodings(preset)` | Send encodings for `'low-bandwidth'`, `'hd'` (default), `'fhd'` or `'svc-l3t3'`. |
| `prioritizeCodecs(capabilities, mimeTypes)` | Reorders codec capabilities for `setCodecPreferences`. |
| `nitro-ui-webrtc/hooks` | `useUserMedia`, `usePeerConnectionState`, `useConnectionStats`, `useAudioLevel`, `useAudioRoute`. |

Every `addOn…Listener` method returns a subscription with `remove()`.

### Configuration

```ts
const pc = new PeerConnection({
  iceServers: [
    { urls: ['stun:stun.example.com:3478'] },
    { urls: ['turn:turn.example.com:3478'], username: 'user', credential: 'secret' },
  ],
  iceTransportPolicy: 'all', // or 'relay' to force TURN
  bundlePolicy: 'max-bundle',
  continualGatheringPolicy: 'gather-continually',
})
```

`requireFrameEncryption: true` is for end-to-end encrypted calls with [`nitro-ui-webrtc-e2ee`](https://www.npmjs.com/package/nitro-ui-webrtc-e2ee). Set it on both peers and attach cryptors to every sender and receiver before media flows.

## Behavior worth knowing

- **Early events are kept.** ICE candidates, track events, incoming data channels and channel messages that arrive before you attach a listener are buffered and delivered, in order, to the first listener.
- **Promises resolve off the UI thread.** `createOffer`, `setLocalDescription` and the other negotiation calls run on the signaling thread and resolve when it is done.
- **One wrapper per native object.** While a native track, sender or channel is alive you get the same JavaScript object for it every time, so `===` comparisons work.
- **Senders keep capture alive.** A `PeerConnection` holds its active senders and their tracks, so sending continues even if your code drops its own references.
- **Errors say what happened.** `getUserMedia()` rejects with messages prefixed `PERMISSION_DENIED:` or `HARDWARE_UNAVAILABLE:`.

## Platform notes and limits

- **iOS Simulator.** There is no camera, so `getUserMedia()` returns a live video track that carries no frames. Use a device for video.
- **Audio levels.** `addOnAudioLevelListener` reports real levels for local and remote tracks on both platforms once the track is part of a `PeerConnection`. Before that, Android reports the local microphone and iOS reports `0`. Levels are read from the engine's statistics about twelve times a second, and only while a listener is registered.
- **Audio processing hooks.** `AudioSession.setNativeAudioBridge(handle)` attaches a native audio plugin, such as [`nitro-ui-webrtc-noise-suppression`](https://www.npmjs.com/package/nitro-ui-webrtc-noise-suppression), after echo cancellation. The pinned `159.8154.2` engine ships with these hooks enabled (`isNativeAudioProcessingSupported()` returns `true`). Passing `0n` detaches.
- **The camera keeps running in multitasking on iOS.** Where the system supports it, capture continues in Split View, Slide Over and Picture-in-Picture instead of being interrupted.
- **Android camera zoom and torch.** `setZoom()` above `1.0` is rejected on Android, and `setTorch()` fails while WebRTC's capture session holds the camera.
- **CallKit and Telecom.** Pass `manualAudioSession: true` to `AudioSession.configure()` when the system owns the audio session. A native CallKit plugin can then hand the activated session to the engine directly through `NitroWebRTCSPI`.
- **Background audio on iOS.** Add `audio` (and `voip` if you use it) to `UIBackgroundModes` to keep a call alive in the background.
- **Android R8.** Keep rules for the engine ship with the package and are merged automatically.

## Extending it

Native plugins attach to the core through `NitroWebRTCSPI`, a small C ABI with Swift and Kotlin facades: video sinks, pre-encode frame processors, external video sources, frame cryptors, encoded frame transformers and audio processing bridges. It also lets native code list and toggle live tracks, count open connections, and hand the system audio session to the engine, which is what a CallKit, Telecom or Picture-in-Picture plugin needs. See the [plugin guide](https://github.com/qusaieilouti99/nitro-ui-webrtc/blob/main/docs/PLUGINS.md).

## Related packages

| Package | What it adds |
| --- | --- |
| [`nitro-ui-webrtc-view`](https://www.npmjs.com/package/nitro-ui-webrtc-view) | `<RTCVideoView />` and snapshots |
| [`nitro-ui-webrtc-web-compat`](https://www.npmjs.com/package/nitro-ui-webrtc-web-compat) | Browser-shaped `RTCPeerConnection` API for web SDKs |
| [`nitro-ui-webrtc-processors`](https://www.npmjs.com/package/nitro-ui-webrtc-processors) | Background blur and replacement, low-light correction, touch-up and camera looks, applied before encoding |
| [`nitro-ui-webrtc-screen`](https://www.npmjs.com/package/nitro-ui-webrtc-screen) | Screen sharing as a video track |
| [`nitro-ui-webrtc-e2ee`](https://www.npmjs.com/package/nitro-ui-webrtc-e2ee) | SFrame end-to-end encryption |
| [`nitro-ui-webrtc-noise-suppression`](https://www.npmjs.com/package/nitro-ui-webrtc-noise-suppression) | Neural noise suppression on the microphone (experimental) |

## Learn more

- [Getting started](https://github.com/qusaieilouti99/nitro-ui-webrtc/blob/main/docs/GETTING_STARTED.md): from install to a first call
- [Signaling and TURN](https://github.com/qusaieilouti99/nitro-ui-webrtc/blob/main/docs/SIGNALING_AND_TURN.md)
- [Troubleshooting](https://github.com/qusaieilouti99/nitro-ui-webrtc/blob/main/docs/TROUBLESHOOTING.md)
- [Architecture](https://github.com/qusaieilouti99/nitro-ui-webrtc/blob/main/ARCHITECTURE.md)
- [Engine](https://github.com/qusaieilouti99/nitro-ui-webrtc/blob/main/engine/README.md): where the Chromium binary comes from
- [Example app](https://github.com/qusaieilouti99/nitro-ui-webrtc/tree/main/apps/example)
- [Changelog](https://github.com/qusaieilouti99/nitro-ui-webrtc/blob/main/packages/nitro-ui-webrtc/CHANGELOG.md)

## License

MIT
