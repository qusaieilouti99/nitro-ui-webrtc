<div align="center">

# `nitro-ui-webrtc`

### Chromium WebRTC for [NitroUI](https://nitro-ui.com)

[![CI](https://github.com/qusaieilouti99/nitro-ui-webrtc/actions/workflows/ci.yml/badge.svg)](https://github.com/qusaieilouti99/nitro-ui-webrtc/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](./LICENSE)
[![NitroUI](https://img.shields.io/badge/NitroUI-0.3.x-7c3aed.svg)](https://nitro-ui.com)
[![iOS Engine](https://img.shields.io/badge/iOS-Chromium%20M150%20E2EE-2563eb.svg)](./engine/README.md)
[![Android Engine](https://img.shields.io/badge/Android-M150%20(webrtc--sdk)-16a34a.svg)](./engine/README.md)

Precompiled Chromium M150 · Nitro v1 `HybridObject`s · Binary `ArrayBuffer` DataChannels (no Base64) · Shared C++20 E2EE · Pre-encode GPU filters · W3C `web-compat` subset

</div>

---

## Live Demo (Recorded on iPhone 15)

Captured on a physical **iPhone 15** running our precompiled Chromium M150 E2EE engine and NitroUI `0.3.0`:

<div align="center">
<table>
  <tr>
    <td align="center" width="33%">
      <a href="./docs/media/demo-live-call-filters.mp4">
        <img src="./docs/media/demo-live-call-filters.gif" width="240" alt="Live WebRTC call with pre-encode Metal GPU filters" />
      </a><br />
      <b>Live Call &amp; GPU Filters</b><br />
      <sub>Pre-encode Metal shaders · PiP preview</sub><br />
      <a href="./docs/media/demo-live-call-filters.mp4">Watch MP4</a>
    </td>
    <td align="center" width="33%">
      <a href="./docs/media/demo-live-e2ee.mp4">
        <img src="./docs/media/demo-live-e2ee.gif" width="240" alt="Live native RTP media E2EE with mid-call toggle and key rotation" />
      </a><br />
      <b>Native Media E2EE &amp; Chat</b><br />
      <sub>AES-256-GCM RTP frames · live toggle &amp; HKDF rotation</sub><br />
      <a href="./docs/media/demo-live-e2ee.mp4">Watch MP4</a>
    </td>
    <td align="center" width="33%">
      <a href="./docs/media/demo-encrypted-messages.mp4">
        <img src="./docs/media/demo-encrypted-messages.gif" width="240" alt="Encrypted DataChannel wire inspector showing plaintext vs ciphertext" />
      </a><br />
      <b>Encrypted DataChannel</b><br />
      <sub>Plaintext vs. SFrame wire ciphertext in C++20</sub><br />
      <a href="./docs/media/demo-encrypted-messages.mp4">Watch MP4</a>
    </td>
  </tr>
</table>
</div>

---

## What This Is

`nitro-ui-webrtc` is a modular WebRTC library built for **NitroUI + Nitro v1 + Static Hermes**.

Because NitroUI runs React 19 and JavaScript synchronously on the **Main (UI) thread**, heavy media work (camera capture, video encoding/decoding, Metal and OpenGL ES 2.0 filters, native RTP frame encryption, ICE/DTLS/SCTP, and stats polling) runs off the UI thread on dedicated native queues and Chromium worker threads. *(Note: `EncryptedDataChannel` and direct `FrameCryptor.encryptFrame` calls run synchronously in C++20 on the JS thread.)*

No `stream.toURL()` string registries and no Base64 encoding on binary DataChannels.

---

## Current Status & Platform Matrix

This table reflects what actually works today in code, including platform gaps and caveats:

| Capability | iOS | Android | Notes |
|---|---|---|---|
| **Chromium Engine** | **Upstream M150** (our prebuilt XCFramework with `NitroFrameCryptorBridge` E2EE hooks, via SwiftPM) | **M150** (`io.github.webrtc-sdk:android:150.7871.09` via Maven) | Android currently uses the community `webrtc-sdk/android` M150 AAR while our upstream M150 E2EE `libwebrtc.aar` build in [`engine/`](./engine/README.md) is finalized. |
| **Audio/Video Calls, Simulcast/SVC, Codecs** | Ready | Ready | Tested 2-phone cross-platform (iPhone 15 <-> Galaxy S24 Ultra). On Android first launch, `requestPermissions` returns before the dialog closes (see core README). |
| **Native `<RTCVideoView />`** | Ready (`AVSampleBufferDisplayLayer`, Metal rotation, PiP, PNG snapshot) | Ready (shared `EglBase`, `TextureView`/`SurfaceView`, API 26+ Activity PiP, PNG snapshot) | iOS Simulator has no camera (returns a blank track). |
| **Binary DataChannels (`ArrayBuffer`)** | Ready | Ready | Sends/receives binary `ArrayBuffer` directly (no Base64) with pre-listener buffering. |
| **DataChannel E2EE (`EncryptedDataChannel`)** | Ready | Ready | Shared C++20 AES-256-GCM + HKDF-SHA256. Use per-direction keys (see [`e2ee` README](./packages/nitro-ui-webrtc-e2ee/README.md)). |
| **Native RTP Media E2EE (`attachFrameCryptor`)** | **Ready out of the box** (H.264 + Opus verified live on iPhone 15; both peers must link E2EE hooks) | **Requires custom Android E2EE AAR** (current Maven AAR returns `false` for `isNativeMediaEncryptionSupported()`) | Throws a clear error instead of crashing when hooks are absent. Non-H.264 video codecs (AV1/VP8/VP9) require `requireFrameEncryption: true` on both peers. |
| **Pre-Encode GPU Video Filters** | Ready (Metal CoreImage) | Ready (OpenGL ES 2.0 + I420 fallback) | Runs before encoding so both local preview and remote peers see the filtered stream. |
| **Audio DSP (`AudioProcessor`)** | No-op today | No-op today | Core currently instantiates Chromium's default ADM with no injection API, so registered audio filters have no audible effect on outbound audio. |
| **Audio Level Metering (`useAudioLevel`)** | Placeholder stub | Placeholder stub | Currently emits a constant gain/volume value rather than real microphone RMS/VAD. |
| **Screen Capture (`ScreenCapture`)** | In-app ReplayKit ready; system-wide extension is template-only | Experimental (requires manual `Activity.onActivityResult` wiring; see caveats) | **Cannot be sent over `PeerConnection` from JS yet** (currently registers `activeTrackId` for `<RTCVideoView />` preview only). |
| **Audio Routing & CallKit/Telecom Handoff** | Ready (`manualAudioSession: true`) | Partial (`manualAudioSession: true` works; `allowBluetooth` option is ignored and audio focus is not requested) | OS call UI stays in standalone CallKit/Telecom libraries. |
| **W3C `web-compat` Shim** | Basic subset | Basic subset | Covers `RTCPeerConnection`, `MediaStream`, `RTCDataChannel`, `navigator.mediaDevices` (does not auto-request permissions; not a full drop-in for `mediasoup-client` or LiveKit JS). |

---

## Packages

| Package | What It Does | Native Layer |
|---|---|---|
| [`nitro-ui-webrtc`](./packages/nitro-ui-webrtc/README.md) | Core engine (`PeerConnection`, `MediaDevices`, `AudioSession`, tracks, `DataChannel`, `RtpSender`/`Receiver`/`Transceiver`, Simulcast/SVC helpers, `WebRTCDebug`, React 19 hooks, `web-compat`). Includes and re-exports `RTCVideoView` for convenience. | Swift + Kotlin |
| [`nitro-ui-webrtc-view`](./packages/nitro-ui-webrtc-view/README.md) | Hardware-accelerated `<RTCVideoView />` subclassing `nitro-ui-renderer`'s native `View`. | Swift + Kotlin |
| [`nitro-ui-webrtc-e2ee`](./packages/nitro-ui-webrtc-e2ee/README.md) | Shared C++20 SFrame-inspired AES-256-GCM + HKDF-SHA256 (`KeyProvider`, `FrameCryptor`, `EncryptedDataChannel`, `attachFrameCryptor`/`attachFrameDecryptor`). | Shared C++20 |
| [`nitro-ui-webrtc-processors`](./packages/nitro-ui-webrtc-processors/README.md) | Pre-encode GPU video filters (`blur`, `noir`, `sepia`, `pixelate`, `vivid`, `invert`) plus experimental `AudioProcessor` hook. | Metal (iOS) / OpenGL ES 2.0 (Android) |
| [`nitro-ui-webrtc-screen`](./packages/nitro-ui-webrtc-screen/README.md) | Screen capture preview via iOS ReplayKit and Android `MediaProjection`. | Swift + Kotlin |

Every companion package connects to core through native extension hooks so you can replace any of them with your own renderer, CoreML/MediaPipe filter, or Signal/MLS cryptor. See [`docs/PLUGINS.md`](./docs/PLUGINS.md).

---

## Quick Start

### 1. Install

```bash
# Core engine (includes RTCVideoView)
bun add nitro-ui-webrtc

# Optional plugins (install only what you use)
bun add nitro-ui-webrtc-e2ee nitro-ui-webrtc-processors nitro-ui-webrtc-screen

# Autolink SwiftPM, CMake C++20, and Android NitroActivityInitializer
bun run nitro-ui prepare
```

### 2. Platform Permissions

<details>
<summary><b>iOS (<code>Info.plist</code>) &amp; Android (<code>AndroidManifest.xml</code>)</b></summary>

**iOS (`Info.plist`):**
```xml
<key>NSCameraUsageDescription</key>
<string>Camera access is required for live WebRTC video calls.</string>
<key>NSMicrophoneUsageDescription</key>
<string>Microphone access is required for live WebRTC audio calls.</string>
<key>UIBackgroundModes</key>
<array>
  <string>audio</string>
  <!-- Add <string>voip</string> only if your app uses PushKit VoIP pushes -->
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

---

## Minimal Examples

### Capture, Connect & Render

See [`packages/nitro-ui-webrtc/README.md`](./packages/nitro-ui-webrtc/README.md) for a full two-peer React component with caller/callee roles, ICE candidate queuing, and CallKit/Telecom handoff.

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

### Binary DataChannels (No Base64)

```ts
const dc = pc.createDataChannel('telemetry', { ordered: true })
dc.addOnStateChangeListener((state) => {
  if (state === 'open') {
    dc.sendBinary(new Uint8Array([1, 2, 3, 4]).buffer)
  }
})
dc.addOnBinaryMessageListener((buffer: ArrayBuffer) => {
  console.log('Received bytes:', buffer.byteLength)
})
```

### Shared C++20 E2EE (`nitro-ui-webrtc-e2ee`)

Each direction uses its own key so two peers never reuse AES-GCM nonces, and native media attachments are retained until `detach()` is called before `pc.close()`:

```ts
import {
  EncryptedDataChannel,
  FrameCryptor,
  KeyProvider,
  attachFrameCryptor,
  attachFrameDecryptor,
  isNativeMediaEncryptionSupported,
  type MediaCryptorAttachment,
} from 'nitro-ui-webrtc-e2ee'

// Per-direction chat keys (Peer A's outboundKey === Peer B's inboundKey)
const chatKeys = new KeyProvider({ ratchetSalt: 'room-chat-v1', ratchetWindowSize: 16 })
chatKeys.setKey('local', outboundChatKey32Bytes, 0)
chatKeys.setKey('remote', inboundChatKey32Bytes, 0)

const outbox = new EncryptedDataChannel(dc, new FrameCryptor('local', chatKeys), true)
const inbox = new EncryptedDataChannel(dc, new FrameCryptor('remote', chatKeys), true)
inbox.addOnMessageListener((ev) => console.log(ev.verified, ev.text))
dc.addOnStateChangeListener((s) => {
  if (s === 'open') outbox.sendText('Authenticated AES-256-GCM message')
})

// Native RTP media encryption (iOS M150 E2EE out of the box; retain attachments until cleanup)
const mediaKeys = new KeyProvider({ ratchetSalt: 'room-media-v1', ratchetWindowSize: 16 })
mediaKeys.setKey('local', outboundMediaKey32Bytes, 0)
mediaKeys.setKey('remote', inboundMediaKey32Bytes, 0)

const attachments: MediaCryptorAttachment[] = []
const sender = pc.addTrack(videoTrack, ['local'])
if (isNativeMediaEncryptionSupported(sender)) {
  attachments.push(attachFrameCryptor(sender, new FrameCryptor('local', mediaKeys)))
}
pc.addOnTrackListener((ev) => {
  if (isNativeMediaEncryptionSupported(ev.receiver)) {
    attachments.push(attachFrameDecryptor(ev.receiver, new FrameCryptor('remote', mediaKeys)))
  }
})
// On teardown, call `attachments.forEach((a) => a.detach())` BEFORE `pc.close()`.
```

Full setup, H.264 framing details, coordinated mid-call toggling, and security scope are in [`packages/nitro-ui-webrtc-e2ee/README.md`](./packages/nitro-ui-webrtc-e2ee/README.md).

### Pre-Encode GPU Video Filters (`nitro-ui-webrtc-processors`)

```ts
import { applyVideoFilter, clearVideoFilter } from 'nitro-ui-webrtc-processors'

applyVideoFilter(videoTrack, 'noir', 0.85)
clearVideoFilter(videoTrack)
```

### Simulcast, SVC & Codec Preferences

```ts
import { RtpTransceiver, createSimulcastEncodings, prioritizeCodecs } from 'nitro-ui-webrtc'

const transceiver = pc.addTransceiver(videoTrack, {
  direction: 'sendonly',
  sendEncodings: createSimulcastEncodings('hd'),
})
const caps = RtpTransceiver.getCapabilities('video')
transceiver.setCodecPreferences(prioritizeCodecs(caps, ['video/AV1', 'video/H265', 'video/H264']))
```

---

## Verified Hardware Measurements

Measured on physical devices during development:

| Test | Hardware | Result |
|---|---|---|
| **2-Phone Cross-Platform Video + Audio + E2EE Chat** | iPhone 15 (iOS M150 E2EE) <-> Samsung Galaxy S24 Ultra (Android M150) | `720x1280` upright video, `5-10 ms` LAN RTT, `0` packet loss, live `EncryptedDataChannel` + HKDF ratcheting, Metal & OpenGL ES 2.0 GPU filters |
| **Native RTP Media E2EE (Video + Audio)** | Physical iPhone 15 (iOS M150 E2EE) | Smooth H.264 video from Frame #1 (`1,457+` AES-256-GCM frames sealed & opened), live coordinated ON/OFF toggle and key rotation |
| **1 MB Binary DataChannel** | Samsung Galaxy S24 Ultra | `11.22 MB/s` (`89 ms` end-to-end incl. ICE/DTLS handshake), 100% byte checksum match |
| **Shared C++20 SFrame AES-256-GCM** | Samsung Galaxy S24 Ultra (debug build) | `2.8 MB/s` on 100x4 KB round-trip, 1-bit tamper rejection, +2 HKDF auto-ratchet recovery |
| **Hardware Codecs** | Samsung Galaxy S24 Ultra (Android M150) | 5 negotiable video codecs (`AV1`, `H265`, `H264`, `VP9`, `VP8`) + `RTX`, `RED`, `ULPFEC` |

---

## Running the Example App

[`apps/example`](./apps/example) has three screens: **Call** (local loopback or two-phone LAN room with **Look** filters, **Messages**, and **Encryption**), **Encrypted messages**, and **Screen share**:

```bash
bun install
bun run prepare:example
bun run typecheck
bun run test

# Start the NitroUI bundler (:8081) and optional LAN signaling relay (:9090)
bun run example:start
bun run example:signaling

# Build and launch on iOS or Android
bun run example:ios
bun run example:android
```

---

## Further Reading

- [`ARCHITECTURE.md`](./ARCHITECTURE.md): Threading boundaries and native module layout
- [`docs/PLUGINS.md`](./docs/PLUGINS.md): Building custom video processors, renderers, or C/Rust/C++ Frame Cryptors
- [`engine/README.md`](./engine/README.md): Reproducible upstream Chromium M150+ binary builder and E2EE bridge patches
- [`CONTRIBUTING.md`](./CONTRIBUTING.md) & [`CHANGELOG.md`](./CHANGELOG.md)

## License

MIT © [Qusai Eilouti](https://github.com/qusaieilouti99)
