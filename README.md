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
<table>
  <tr>
    <td align="center" width="33%">
      <a href="./docs/media/demo-live-call-filters.mp4">
        <img src="./docs/media/demo-live-call-filters.gif" width="240" alt="A live call with camera filters applied before encoding" />
      </a><br />
      <b>A live call</b><br />
      <sub>Camera looks, applied before the encoder</sub>
    </td>
    <td align="center" width="33%">
      <a href="./docs/media/demo-live-e2ee.mp4">
        <img src="./docs/media/demo-live-e2ee.gif" width="240" alt="End-to-end encryption toggled during a call, with a key rotation" />
      </a><br />
      <b>Encryption you can watch</b><br />
      <sub>SFrame on and off mid-call, with key rotation</sub>
    </td>
    <td align="center" width="33%">
      <a href="./docs/media/demo-encrypted-messages.mp4">
        <img src="./docs/media/demo-encrypted-messages.gif" width="240" alt="A message shown as typed text and as the bytes sent on the wire" />
      </a><br />
      <b>Encrypted messages</b><br />
      <sub>From what you typed to the bytes on the wire</sub>
    </td>
  </tr>
</table>
<sub>Recorded on an iPhone 15 running the example app in this repository.</sub>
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

[`apps/example`](./apps/example) is a NitroUI app that uses every package except noise suppression, which its Diagnostics screen only reports as available or not.

<div align="center">
<img src="./docs/media/screenshot-home.png" width="200" alt="Example app home screen" />
<img src="./docs/media/screenshot-live-call.png" width="200" alt="A live call in the example app" />
<img src="./docs/media/screenshot-live-messages.png" width="200" alt="Messages during a call" />
<img src="./docs/media/screenshot-live-e2ee.png" width="200" alt="The encryption panel during a call" />
</div>

| Screen | What it shows |
| --- | --- |
| **Call** | One live call with everything in it: camera looks, messages, encryption you can toggle, snapshots and audio output routes. It runs as a loopback on one phone, or between two phones on the same network. |
| **Encrypted messages** | One message, from what you typed to the bytes on the wire. |
| **Screen share** | The screen captured as a live video track, then sent like a camera. |
| **Diagnostics** | Live native handle counts, a one-tap loopback check, and what this device supports. |

Run it from the repository root:

```bash
bun install
bun run prepare:example
bun run example:ios       # or: bun run example:android
```

For a call between two phones, start the small signaling server and enter its address in the app:

```bash
bun run example:signaling   # listens on port 9090
```

## Performance

Measured by the on-device benchmark suite in [`apps/example/__tests__/perf.harness.tsx`](./apps/example/__tests__/perf.harness.tsx), on the iOS Simulator on Apple Silicon, with Chromium M159 and NitroUI `0.3.0`.

| Measurement | Result |
| --- | --- |
| Time `createOffer()` holds the UI thread before handing off to the signaling thread | 0.043 ms |
| SFrame AES-256-GCM encrypt, 16 KB frames | about 159.7 MB/s |
| SFrame AES-256-GCM decrypt, 16 KB frames | about 106.2 MB/s |
| Encrypt plus decrypt per 16 KB frame | about 0.25 ms |

These are one machine's numbers, not a guarantee. A simulator uses the host CPU, so a phone will differ. The suite asserts that the `createOffer()` handoff stays under 10 ms, and you can run it on your own device:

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

## Honest limits

- **Noise suppression is 48 kHz only and adds binary size.** `nitro-ui-webrtc-noise-suppression` downloads and links DeepFilterNet3 automatically on iOS and Android against engine `159.8154.2`, but capture at any sample rate other than 48 kHz (such as some Bluetooth headsets) passes through untouched, and the embedded neural model adds size to your app binary. See its [README](./packages/nitro-ui-webrtc-noise-suppression/README.md#limits).
- **Background effects are unmeasured on devices and add Android binary size.** `nitro-ui-webrtc-processors` builds on both platforms, but its frame rate and CPU cost on phones have not been benchmarked. Person segmentation runs on the capture thread, so read `getVideoProcessorStats()` on your slowest device. Android bundles ML Kit Selfie Segmentation, about 10 MB of native code per ABI, while iOS uses the built-in Apple Vision and adds nothing. `quality: 'fast' | 'balanced'` selects Vision's quality level on iOS and has no effect on Android, where ML Kit ships one 256×256 model. See its [README](./packages/nitro-ui-webrtc-processors/README.md#limits).
- **Audio levels need a connection on iOS.** `AudioTrack.addOnAudioLevelListener()` reports real levels for local and remote tracks on both platforms once the track is part of a `PeerConnection`. Before that, Android reports the local microphone and iOS reports `0`.
- **No Picture-in-Picture.** The view draws a track and saves snapshots. Picture-in-Picture belongs to the call, not to one view, and is left to a call-level plugin built on `NitroWebRTCSPI`. No such plugin ships yet.
- **Screen audio is mixed into the microphone track, and is untested on devices.** `nitro-ui-webrtc-screen` can capture what the device is playing and add it to the call's outgoing audio, after echo cancellation and noise suppression. It is not a separate track: it arrives in mono on the microphone stream, it needs a local audio track that is being sent before the engine pulls any of it, and disabling that track silences it. Android needs API 29 or newer and `RECORD_AUDIO`, and captures nothing from apps that opt out with `android:allowAudioPlaybackCapture="false"`. It builds on both platforms and its mixer is tested under sanitizers, but it has not been run end-to-end on physical devices yet. See its [README](./packages/nitro-ui-webrtc-screen/README.md#platform-notes-and-limits).
- **End-to-end encryption is not audited.** It is tested against published vectors, and your app owns key exchange. See the [threat model](./docs/E2EE_THREAT_MODEL.md).
- **The browser-style API is partial.** It covers what calling SDKs use most. The differences are listed in [Integrations](./docs/INTEGRATIONS.md).
- **Android camera zoom and torch.** `setZoom()` above `1.0` is rejected on Android, and `setTorch()` fails while the capture session holds the camera.
- **The iOS Simulator has no camera.** Use a device for video.

## License

[MIT](./LICENSE)
