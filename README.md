<div align="center">

# nitro-ui-webrtc

### Video calls for [NitroUI](https://nitro-ui.com).

Chromium's WebRTC as native modules, with the media kept off the UI thread.

[![CI](https://github.com/qusaieilouti99/nitro-ui-webrtc/actions/workflows/ci.yml/badge.svg)](https://github.com/qusaieilouti99/nitro-ui-webrtc/actions/workflows/ci.yml)
[![npm](https://img.shields.io/npm/v/nitro-ui-webrtc.svg)](https://www.npmjs.com/package/nitro-ui-webrtc)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](./LICENSE)
[![NitroUI](https://img.shields.io/badge/NitroUI-0.3.0-7c3aed.svg)](https://nitro-ui.com)
[![Engine](https://img.shields.io/badge/Chromium-M159-2563eb.svg)](./engine/README.md)

</div>

<div align="center">
  <a href="./docs/media/demo-live-call-studio.mp4">
    <img src="./docs/media/demo-live-call-studio.gif" width="280" alt="A live two-phone call cycling portrait blur, solid color and virtual background scenes before encoding" />
  </a><br />
  <b>Video Studio — live before encoding</b><br />
  <sub>Portrait blur, solid colors and virtual scenes on an iPhone 15 in a live call with a Galaxy S24 Ultra. <a href="./docs/media/demo-live-call-studio.mp4">Watch full MP4</a>.</sub>
</div>

## What it is

A set of seven packages that bring WebRTC to NitroUI apps on iOS and Android.

- **A current engine.** Chromium WebRTC M159, shipped as a prebuilt binary. Nothing to compile.
- **Media off the UI thread.** NitroUI runs your JavaScript on the main thread. Signaling, capture, audio, encoding and rendering each run on their own native thread, so a call never competes with your UI.
- **Native objects instead of strings.** A camera is a `VideoTrack` you hand to `<RTCVideoView />`. A binary message is an `ArrayBuffer`. No stream URLs, no Base64.
- **Take only what you need.** The core is headless. The view, filters, screen sharing, encryption, noise suppression and browser-style API are separate packages.

## Quick start

You need a NitroUI `0.3.0` app. On iOS that means iOS 16 or newer and a Swift 6.4 toolchain.

**1. Install**

```bash
bun add nitro-ui-webrtc nitro-ui-webrtc-view
bun run nitro-ui prepare
```

**2. Declare the camera and microphone**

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
<uses-permission android:name="android.permission.CAMERA" />
<uses-permission android:name="android.permission.RECORD_AUDIO" />
<uses-permission android:name="android.permission.MODIFY_AUDIO_SETTINGS" />
```

**3. Put your camera on screen**

```tsx
import { View } from 'nitro-ui-renderer'
import { useUserMedia } from 'nitro-ui-webrtc/hooks'
import { RTCVideoView } from 'nitro-ui-webrtc-view'

export function App() {
  const { videoTrack } = useUserMedia({
    constraints: { enableVideo: true, enableAudio: true },
  })

  return (
    <View layout={{ flex: 1 }}>
      <RTCVideoView track={videoTrack} mirror objectFit="cover" layout={{ flex: 1 }} />
    </View>
  )
}
```

Run it on a device. The iOS Simulator has no camera.

**4. Make it a call**

```ts
import { PeerConnection } from 'nitro-ui-webrtc'

const pc = new PeerConnection({ iceServers: [{ urls: ['stun:stun.l.google.com:19302'] }] })
if (videoTrack) pc.addTrack(videoTrack, ['call'])

const offer = await pc.createOffer()
await pc.setLocalDescription(offer)
// Send `offer` to the other device over your own signaling.
```

The full walkthrough, with the answer side, ICE candidates and cleanup, is in [Getting started](./docs/GETTING_STARTED.md).

## Packages

| Package | What it adds | Stability | Install it when |
| --- | --- | --- | --- |
| [`nitro-ui-webrtc`](./packages/nitro-ui-webrtc/README.md) | Peer connections, camera and microphone, DataChannels, audio routing, React hooks, and the plugin interface | **Beta** | Always. Everything else builds on it. |
| [`nitro-ui-webrtc-view`](./packages/nitro-ui-webrtc-view/README.md) | `<RTCVideoView />` and snapshots | **Beta** | You show video. |
| [`nitro-ui-webrtc-web-compat`](./packages/nitro-ui-webrtc-web-compat/README.md) | `RTCPeerConnection`, `MediaStream`, `navigator.mediaDevices` | Experimental | You use a web SDK or port browser code. |
| [`nitro-ui-webrtc-processors`](./packages/nitro-ui-webrtc-processors/README.md) | Background blur and replacement, low-light correction, touch-up and camera looks, applied before encoding | Experimental | You want background blur or camera looks. |
| [`nitro-ui-webrtc-screen`](./packages/nitro-ui-webrtc-screen/README.md) | The screen as a video track, with optional device audio | Experimental | You share the screen. |
| [`nitro-ui-webrtc-e2ee`](./packages/nitro-ui-webrtc-e2ee/README.md) | SFrame end-to-end encryption for media and messages | Experimental | Media passes through a server you do not want reading it. |
| [`nitro-ui-webrtc-noise-suppression`](./packages/nitro-ui-webrtc-noise-suppression/README.md) | Neural noise suppression on the microphone, after echo cancellation | Experimental | Keyboards, dogs and cafés should stay out of the call. |

**Beta** means the API is settled for the `0.x` line, and a breaking change would be called out in the changelog. **Experimental** means the API may change in any release.

Each package is published separately on npm.

## The example app

[`apps/example`](./apps/example) is a NitroUI app that exercises all seven packages live: core calls, Video Studio backgrounds and looks, DeepFilterNet3 neural noise suppression, screen sharing with device audio mixing, SFrame E2EE, and W3C web-compat diagnostics.

<div align="center">
<img src="./docs/media/screenshot-studio.png" width="200" alt="Video Studio virtual background during a live two-phone call" />
<img src="./docs/media/screenshot-denoise.png" width="200" alt="DeepFilterNet3 neural denoise running live during a call" />
<img src="./docs/media/screenshot-e2ee.png" width="200" alt="SFrame AES-256-GCM encryption panel during a live call" />
<img src="./docs/media/screenshot-telemetry.png" width="200" alt="Live call view controls and connection telemetry" />
</div>

| Screen | What it shows |
| --- | --- |
| **Call** | One live call with the full stack in it: Video Studio (portrait blur, colors, virtual scenes, lighting, touch-up, looks), DeepFilterNet3 neural denoise, SFrame encryption you can toggle mid-call, encrypted chat, snapshots and audio output routes. Runs as a loopback on one phone, or between two phones on the same network. |
| **Screen share** | The screen captured as a live video track with optional device audio mixed into the call. |
| **Encrypted messages** | One message, from what you typed to the bytes on the wire. |
| **Diagnostics** | Linked package readiness, live native handle counts, a DeepFilterNet3 benchmark, and native + W3C loopback checks. |

Run it from the repository root:

```bash
bun install
bun run prepare:example
bun run example:ios       # or: bun run example:android
```

For a call between two phones, start the local signaling server — `prepare:example` prefills your machine's LAN address and port automatically:

```bash
bun run example:signaling   # listens on port 9090
```

## Performance

Measured in **Release** builds on physical devices via [`apps/example/__tests__/perf.harness.tsx`](./apps/example/__tests__/perf.harness.tsx) with Chromium M159 (`159.8154.2`) and NitroUI `0.3.0`:

| Measurement | iPhone 15 (iOS 27.2.1) | Galaxy S24 Ultra (Android) |
| --- | --- | --- |
| `PeerConnection` construction (5× avg) | 1.07 ms | 1.27 ms |
| `createOffer()` UI-thread handoff | 0.87 ms | 0.46 ms |
| `DataChannel` 100× 1 KB binary loopback | 0.081 ms/msg (12.1 MB/s) | 0.272 ms/msg (3.6 MB/s) |
| SFrame AES-256-GCM encrypt (16 KB frames) | 781 MB/s | 439 MB/s |
| SFrame AES-256-GCM decrypt (16 KB frames) | 1,112 MB/s | 600 MB/s |
| SFrame encrypt + decrypt per 16 KB frame | 0.034 ms | 0.062 ms |
| DeepFilterNet3 neural denoise (10 ms 48 kHz frame) | 0.39 ms (25.6× real-time) | 0.58 ms (17.3× real-time) |
| 720p background blur (`fast` / ML Kit GPU) | 22.6 ms (13.9 ms mask, 30.0 fps, 0 dropped) | 12.9 ms (9.8 ms mask, 0 dropped) |
| 720p background blur (`balanced`, Apple Vision) | 28.7 ms (21.7 ms mask, 30.0 fps, 0 dropped) | — |

Numbers vary by device thermal state and camera lighting. Run the suite on your own device with:

```bash
bun run harness:ios       # or: bun run harness:android
```

## Guides

| Guide | Read it for |
| --- | --- |
| [Getting started](./docs/GETTING_STARTED.md) | From install to a first call |
| [Signaling and TURN](./docs/SIGNALING_AND_TURN.md) | Offer and answer, trickle ICE, glare, renegotiation, ICE restart |
| [Integrations](./docs/INTEGRATIONS.md) | OpenAI Realtime, LiveKit, mediasoup and other web-first SDKs |
| [E2EE threat model](./docs/E2EE_THREAT_MODEL.md) | What end-to-end encryption protects, and what it does not |
| [Troubleshooting](./docs/TROUBLESHOOTING.md) | Simulator limits, build errors, audio, screen sharing, video effects, noise suppression, leaks |
| [Plugin guide](./docs/PLUGINS.md) | Writing a native plugin against `NitroWebRTCSPI` |
| [Architecture](./ARCHITECTURE.md) | Packages, threads, object lifetimes and the engine bridge |
| [Engine](./engine/README.md) | Where the Chromium binary comes from and how it is pinned |
| [Contributing](./CONTRIBUTING.md) | Building, testing and releasing |
| [Changelog](./CHANGELOG.md) | What shipped in each version |

## Good to know

- **End-to-end encryption is not independently audited.** `nitro-ui-webrtc-e2ee` is tested against published RFC 9605 SFrame 1.0 vectors and under C++ sanitizers, and your app owns key exchange. See the [threat model](./docs/E2EE_THREAT_MODEL.md).
- **Package-specific platform notes live with each package.** Optional dependencies, binary sizes (such as ML Kit on Android or the embedded DeepFilterNet3 model), ReplayKit / Android `AudioPlaybackCapture` rules, and W3C API coverage are documented in each package's README above.
- **Test video on a physical device.** The iOS Simulator does not provide a camera.

## License

[MIT](./LICENSE)
