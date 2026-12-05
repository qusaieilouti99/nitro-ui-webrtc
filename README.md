<div align="center">

# `nitro-ui-webrtc`

### Chromium WebRTC for [NitroUI](https://nitro-ui.com)

[![CI](https://github.com/qusaieilouti99/nitro-ui-webrtc/actions/workflows/ci.yml/badge.svg)](https://github.com/qusaieilouti99/nitro-ui-webrtc/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](./LICENSE)
[![NitroUI](https://img.shields.io/badge/NitroUI-0.3.x-7c3aed.svg)](https://nitro-ui.com)
[![Engine](https://img.shields.io/badge/Chromium-M150-2563eb.svg)](./engine/README.md)

</div>

---

## Live Demo

Recorded on a physical **iPhone 15** running NitroUI `0.3.0`:

<div align="center">
<table>
  <tr>
    <td align="center" width="33%">
      <a href="./docs/media/demo-live-call-filters.mp4">
        <img src="./docs/media/demo-live-call-filters.gif" width="240" alt="Live WebRTC call with pre-encode GPU filters" />
      </a><br />
      <b>Live Call &amp; GPU Filters</b><br />
      <sub>Pre-encode filters · PiP preview</sub><br />
      <a href="./docs/media/demo-live-call-filters.mp4">Watch MP4</a>
    </td>
    <td align="center" width="33%">
      <a href="./docs/media/demo-live-e2ee.mp4">
        <img src="./docs/media/demo-live-e2ee.gif" width="240" alt="Optional native RTP media E2EE with mid-call toggle and key rotation" />
      </a><br />
      <b>Optional Media E2EE &amp; Chat</b><br />
      <sub>SFrame AES-256-GCM · live toggle &amp; key rotation</sub><br />
      <a href="./docs/media/demo-live-e2ee.mp4">Watch MP4</a>
    </td>
    <td align="center" width="33%">
      <a href="./docs/media/demo-encrypted-messages.mp4">
        <img src="./docs/media/demo-encrypted-messages.gif" width="240" alt="Encrypted DataChannel wire inspector showing plaintext vs ciphertext" />
      </a><br />
      <b>Encrypted DataChannel</b><br />
      <sub>Plaintext vs. SFrame ciphertext on the wire</sub><br />
      <a href="./docs/media/demo-encrypted-messages.mp4">Watch MP4</a>
    </td>
  </tr>
</table>
</div>

---

## What This Is

A modular WebRTC library for **NitroUI + Nitro v1 + Static Hermes**, backed by prebuilt upstream Chromium M150 binaries for iOS and Android (see [`engine/README.md`](./engine/README.md) for binary versions and checksums).

Because NitroUI runs JavaScript synchronously on the main UI thread, media capture, encoding/decoding, GPU filters, ICE/DTLS/SCTP, and optional frame encryption all run on native background threads. Video tracks are passed directly to `<RTCVideoView track={videoTrack} />` (no `stream.toURL()` strings), and binary DataChannels pass `ArrayBuffer` directly (no Base64).

---

## Feature Status & Honest Limitations

| Feature | Package | iOS | Android |
|---|---|---|---|
| **Voice & video calls, simulcast, codec selection** | `nitro-ui-webrtc` | Ready | Ready |
| **Binary & text DataChannels (`ArrayBuffer`)** | `nitro-ui-webrtc` | Ready | Ready |
| **W3C `web-compat` shim (`RTCPeerConnection`, `MediaStream`, etc.)** | `nitro-ui-webrtc/web-compat` | Ready | Ready |
| **Audio routing, focus & CallKit / Telecom handoff** | `nitro-ui-webrtc` | Ready | Ready |
| **Native `<RTCVideoView />`, PiP, PNG snapshots** | `nitro-ui-webrtc-view` | Ready | Ready |
| **Pre-encode GPU video filters** | `nitro-ui-webrtc-processors` | Ready | Ready |
| **Screen sharing (in-app & system broadcast / `MediaProjection`)** | `nitro-ui-webrtc-screen` | Ready | Ready |
| **Optional SFrame E2EE (DataChannels & RTP media)** | `nitro-ui-webrtc-e2ee` | Opt-in | Opt-in |
| **Microphone audio level metering (`useAudioLevel`)** | `nitro-ui-webrtc` | Stub only | Ready |
| **In-place pre-Opus audio DSP (`AudioProcessor`)** | `nitro-ui-webrtc-processors` | Not supported on stock ADM | Not supported on stock ADM |

**Important notes:**
- **Standard encryption vs. optional E2EE:** Every WebRTC call is **already encrypted on the wire by default** using DTLS-SRTP (audio/video) and DTLS-SCTP (DataChannels). In a direct 1:1 peer-to-peer call, nobody on the network can read your call without installing `nitro-ui-webrtc-e2ee`. Only add `nitro-ui-webrtc-e2ee` if your calls go through an **SFU / media server** that you don't want decrypting media — it is **off by default** and requires your app to exchange keys and wire `KeyProvider` + `FrameCryptor` / `EncryptedDataChannel`. See [`packages/nitro-ui-webrtc-e2ee/README.md`](./packages/nitro-ui-webrtc-e2ee/README.md).
- **Audio DSP & iOS audio levels:** `AudioProcessor.isInPlaceAudioProcessingSupported` returns `false` on the default Chromium audio device module. `useAudioLevel` computes real PCM16 RMS levels on Android and currently emits a placeholder stub on iOS.

---

## Packages

Install only what your app uses — core has no dependency on `nitro-ui-webrtc-view` or React:

| Package | What it does |
|---|---|
| [`nitro-ui-webrtc`](./packages/nitro-ui-webrtc/README.md) | Headless WebRTC core, `web-compat` shim, optional React 19 hooks (`nitro-ui-webrtc/hooks`) |
| [`nitro-ui-webrtc-view`](./packages/nitro-ui-webrtc-view/README.md) | Native `<RTCVideoView />`, Picture-in-Picture, PNG snapshots |
| [`nitro-ui-webrtc-e2ee`](./packages/nitro-ui-webrtc-e2ee/README.md) | Optional C++20 IETF RFC 9605 (`SFrame 1.0`) E2EE for DataChannels and RTP media |
| [`nitro-ui-webrtc-processors`](./packages/nitro-ui-webrtc-processors/README.md) | Pre-encode GPU video filters (`blur`, `noir`, `sepia`, `pixelate`, `vivid`, `invert`) |
| [`nitro-ui-webrtc-screen`](./packages/nitro-ui-webrtc-screen/README.md) | iOS ReplayKit (in-app + Broadcast Extension) and Android `MediaProjection` screen sharing |

---

## Quick Start

```bash
# Headless core (audio, DataChannels, signaling — no UI/React required)
bun add nitro-ui-webrtc

# Add native video rendering when you need <RTCVideoView />
bun add nitro-ui-webrtc-view

# Optional plugins (install only what you use)
bun add nitro-ui-webrtc-e2ee nitro-ui-webrtc-processors nitro-ui-webrtc-screen

# Autolink native dependencies
bun run nitro-ui prepare
```

<details>
<summary><b>Required Permissions: iOS (<code>Info.plist</code>) &amp; Android (<code>AndroidManifest.xml</code>)</b></summary>

**iOS (`Info.plist`):**
```xml
<key>NSCameraUsageDescription</key>
<string>Camera access is required for live WebRTC video calls.</string>
<key>NSMicrophoneUsageDescription</key>
<string>Microphone access is required for live WebRTC audio calls.</string>
<key>UIBackgroundModes</key>
<array>
  <string>audio</string>
</array>
```

**Android (`AndroidManifest.xml`):**
```xml
<uses-permission android:name="android.permission.INTERNET" />
<uses-permission android:name="android.permission.ACCESS_NETWORK_STATE" />
<uses-permission android:name="android.permission.CAMERA" />
<uses-permission android:name="android.permission.RECORD_AUDIO" />
<uses-permission android:name="android.permission.MODIFY_AUDIO_SETTINGS" />
<uses-permission android:name="android.permission.BLUETOOTH_CONNECT" />
```

</details>

### Basic Camera & PeerConnection

```ts
import { AudioSession, MediaDevices, PeerConnection } from 'nitro-ui-webrtc'

await AudioSession.configure({ mode: 'video-chat', defaultToSpeaker: true })
await AudioSession.setActive(true)

const perms = await MediaDevices.requestPermissions(true, true)
if (perms.camera === 'granted' && perms.microphone === 'granted') {
  const media = await MediaDevices.getUserMedia({
    enableVideo: true,
    enableAudio: true,
    video: { facing: 'front', width: 1280, height: 720, fps: 30 },
  })

  const pc = new PeerConnection({
    iceServers: [{ urls: ['stun:stun.l.google.com:19302'] }],
  })
  if (media.videoTrack) pc.addTrack(media.videoTrack, ['local'])
  if (media.audioTrack) pc.addTrack(media.audioTrack, ['local'])
}
```

For full examples (two-peer signaling, `<RTCVideoView />`, E2EE, GPU filters, screen sharing, and `web-compat`), see each package's README above.

---

## Running the Example App & Tests

[`apps/example`](./apps/example) includes three screens: **Call** (local loopback or two-phone LAN room with GPU filters, chat, and optional E2EE), **Encrypted messages**, and **Screen share**. Tested on physical **iPhone 15** and **Samsung Galaxy S24 Ultra** (including cross-device calls).

```bash
bun install
bun run prepare:example
bun run typecheck
bun run test

# Start the NitroUI bundler (:8081) and optional LAN signaling server (:9090)
bun run example:start
bun run example:signaling

# Build and launch on iOS or Android
bun run example:ios
bun run example:android
```

---

## Further Reading

- [`ARCHITECTURE.md`](./ARCHITECTURE.md) — Threading model, native modules, and engine layout
- [`engine/README.md`](./engine/README.md) — Prebuilt Chromium M150 release URLs, SHA-256 checksums, and build scripts
- [`docs/PLUGINS.md`](./docs/PLUGINS.md) — Writing custom video processors, renderers, or C/C++/Rust E2EE plugins
- [`CONTRIBUTING.md`](./CONTRIBUTING.md) & [`CHANGELOG.md`](./CHANGELOG.md)

## License

MIT © [Qusai Eilouti](https://github.com/qusaieilouti99)
