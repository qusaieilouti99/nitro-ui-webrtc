<div align="center">

# `nitro-ui-webrtc`

### Chromium WebRTC for [NitroUI](https://nitro-ui.com)

[![CI](https://github.com/qusaieilouti99/nitro-ui-webrtc/actions/workflows/ci.yml/badge.svg)](https://github.com/qusaieilouti99/nitro-ui-webrtc/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](./LICENSE)
[![NitroUI](https://img.shields.io/badge/NitroUI-0.3.x-7c3aed.svg)](https://nitro-ui.com)
[![iOS Engine](https://img.shields.io/badge/iOS-Chromium%20M150%20E2EE-2563eb.svg)](./engine/README.md)
[![Android Engine](https://img.shields.io/badge/Android-Chromium%20M150%20E2EE-16a34a.svg)](./engine/README.md)

Precompiled Chromium M150 · Nitro v1 `HybridObject`s · Binary `ArrayBuffer` DataChannels (no Base64) · Optional C++20 SFrame E2EE · Pre-encode GPU filters · Screen Sharing · W3C `web-compat`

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

Because NitroUI runs React 19 and JavaScript synchronously on the **Main (UI) thread**, heavy media work (camera capture, video encoding/decoding, Metal and OpenGL ES 2.0 filters, native RTP frame encryption, async DataChannel E2EE, ICE/DTLS/SCTP, and stats polling) runs off the UI thread on dedicated native queues and Chromium worker threads.

No `stream.toURL()` string registries and no Base64 encoding on binary DataChannels.

---

## Current Status & Platform Support

| Feature | iOS | Android |
|---|---|---|
| **Chromium Engine** | Prebuilt upstream M150 (`webrtc-M150-v2-e2ee` via [`nitro-ui-webrtc-xcframework`](https://github.com/qusaieilouti99/nitro-ui-webrtc-xcframework) SwiftPM repo) | Prebuilt upstream M150 (`webrtc-M150-v2-e2ee` via SHA-256-verified Gradle cache, R8 `consumer-rules.pro`, optional `-PnitroWebRtcMavenCoord`) |
| **Calls, Simulcast & Codecs** | Ready (DTLS-SRTP by default; RTX/RED/ULPFEC + FMTP ranking) | Ready (DTLS-SRTP by default; RTX/RED/ULPFEC + FMTP ranking) |
| **Native `<RTCVideoView />`** | Ready (`AVSampleBufferDisplayLayer` hardware scanout, zero-copy `CALayer` rotation, PiP) | Ready (shared `EglBase`, non-blocking `TextureView` teardown, Activity PiP) |
| **Binary DataChannels** | Ready (`ArrayBuffer`, no Base64; DTLS-SCTP by default) | Ready (`ArrayBuffer`, no Base64; DTLS-SCTP by default) |
| **Optional DataChannel E2EE** (`nitro-ui-webrtc-e2ee`) | Opt-in (RFC 9605 `SFrame 1.0`, ARMv8 Crypto / constant-time C++20, replay protection, sync & async APIs) | Opt-in (RFC 9605 `SFrame 1.0`, ARMv8 Crypto / constant-time C++20, replay protection, sync & async APIs) |
| **Optional Native RTP Media E2EE** (`nitro-ui-webrtc-e2ee`) | Opt-in (prebuilt engine includes `NitroFrameCryptorBridge` v2 hooks; attach `FrameCryptor` to senders/receivers) | Opt-in (prebuilt engine includes `NitroFrameCryptorBridge` hooks; attach `FrameCryptor` to senders/receivers) |
| **GPU Video Filters** (`nitro-ui-webrtc-processors`) | Ready (shared Metal `CIContext` CoreImage) | Ready (OpenGL ES 3.0 `glFenceSync` / ES 2.0 fallback + CPU I420 fallback) |
| **Screen Sharing** (`nitro-ui-webrtc-screen`) | Ready (ReplayKit in-app + Broadcast Extension App Group receiver → `MediaDevices.getVideoTrack`) | Ready (`ActivityResultRegistry` consent, Android 14+ single-use token, synchronized Foreground Service → `MediaDevices.getVideoTrack`) |
| **W3C `web-compat` Shim** | Ready (shared `MediaStream`, wrapped `RTCRtpSender`/`Receiver`/`Transceiver`, `getCapabilities`, `getSettings`, W3C constraints) | Ready (same pure-TS layer) |
| **Audio Routing & CallKit/Telecom** | Ready (`manualAudioSession`, interruption & route handling) | Ready (`manualAudioSession`, `AudioFocusRequest`, Bluetooth/BLE Audio routing) |
| **Audio Levels (`useAudioLevel`)** | Placeholder stub | Ready (real PCM16 RMS metering) |
| **Audio DSP (`AudioProcessor`)** | Registry only (`isInPlaceAudioProcessingSupported === false` on stock ADM) | Registry only (`isInPlaceAudioProcessingSupported === false` on stock ADM) |

**Important things to know upfront:**
- **Encryption by default vs. optional SFrame E2EE:** Every WebRTC call already uses **DTLS-SRTP** (media) and **DTLS-SCTP** (DataChannels) transport encryption by default — in a direct 1:1 peer-to-peer call, media is already encrypted end-to-end without installing `nitro-ui-webrtc-e2ee`. Application-level **SFrame E2EE is opt-in and off by default**: you only need `nitro-ui-webrtc-e2ee` when routing through an SFU/media server that should not be able to decrypt frames, and your app must exchange keys and explicitly wire `KeyProvider` + `FrameCryptor` / `EncryptedDataChannel`. Our prebuilt Chromium binaries simply include the native bridge hooks so you can enable media E2EE without recompiling Chromium (H.264 + Opus work with standard RTP; non-H.264 video codecs require `requireFrameEncryption: true` on both peers). Always check `isNativeMediaEncryptionSupported()` if you swap in a different Chromium binary.
- **Audio DSP & iOS audio levels:** `AudioProcessor.isInPlaceAudioProcessingSupported` reports `false` on default upstream Chromium builds (in-place pre-Opus DSP requires a custom ADM `CustomProcessing` hook). On Android, `useAudioLevel` computes real PCM16 RMS metering from captured microphone buffers; iOS currently emits a placeholder stub on the default CoreAudio ADM.

---

## Packages

| Package | Role | Native |
|---|---|---|
| [`nitro-ui-webrtc`](./packages/nitro-ui-webrtc/README.md) | Headless core engine, `web-compat`, optional React 19 hooks (`nitro-ui-webrtc/hooks`) | Swift + Kotlin + C++ |
| [`nitro-ui-webrtc-view`](./packages/nitro-ui-webrtc-view/README.md) | Hardware-accelerated `<RTCVideoView />`, PiP, PNG snapshots | Swift + Kotlin |
| [`nitro-ui-webrtc-e2ee`](./packages/nitro-ui-webrtc-e2ee/README.md) | IETF RFC 9605 (`SFrame 1.0`) `AES_256_GCM_SHA512_128` / `AES_128_GCM_SHA256_128`, ARMv8 / constant-time C++20, replay protection, AAD binding, async DataChannel & RTP media E2EE | Shared C++20 |
| [`nitro-ui-webrtc-processors`](./packages/nitro-ui-webrtc-processors/README.md) | Pre-encode GPU video filters (`blur`, `noir`, `sepia`, `pixelate`, `vivid`, `invert`) & `AudioProcessor` registry | Metal / OpenGL ES 2.0 |
| [`nitro-ui-webrtc-screen`](./packages/nitro-ui-webrtc-screen/README.md) | End-to-end screen capture (iOS ReplayKit / Broadcast Extension App Group, Android `MediaProjection`) | Swift + Kotlin |

Every companion package connects to core through native extension hooks so you can replace any of them with your own renderer, CoreML/MediaPipe filter, or Signal/MLS cryptor. See [`docs/PLUGINS.md`](./docs/PLUGINS.md).

---

## Quick Start

### 1. Install

```bash
# Headless core engine (audio, DataChannels, signaling — zero UI/React required)
bun add nitro-ui-webrtc

# Add native <RTCVideoView /> when rendering video
bun add nitro-ui-webrtc-view

# Optional plugins (install only what you use)
bun add nitro-ui-webrtc-e2ee nitro-ui-webrtc-processors nitro-ui-webrtc-screen

# Autolink SwiftPM, CMake C++20, and Android NitroActivityInitializer
bun run nitro-ui prepare
```

> **Prebuilt Native Binaries:** On iOS, SwiftPM resolves Chromium M150 from the lightweight [`qusaieilouti99/nitro-ui-webrtc-xcframework`](https://github.com/qusaieilouti99/nitro-ui-webrtc-xcframework) manifest repo (`"150.7871.1"..<"150.7872.0"`), so apps don't clone this monorepo's demo media. On Android, `nitro-ui-webrtc` ships `consumer-rules.pro` for R8 release builds, downloads and SHA-256-verifies the Chromium AAR into Gradle's cache under a `FileLock` (with `--offline` support once cached), and supports overriding the download with a Maven repository coordinate via `-PnitroWebRtcMavenCoord=<group:artifact:version>` (publishing script in [`engine/maven/`](./engine/maven/publish-maven-central.sh)).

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

### End-to-End Screen Sharing (`nitro-ui-webrtc-screen`)

```ts
import { MediaDevices } from 'nitro-ui-webrtc'
import { ScreenCapture } from 'nitro-ui-webrtc-screen'

const status = await ScreenCapture.startCapture({ width: 1280, height: 720, fps: 30 })
if (status.activeTrackId) {
  const screenTrack = MediaDevices.getVideoTrack(status.activeTrackId)
  if (screenTrack) {
    pc.addTrack(screenTrack, ['screen']) // or sender.replaceTrack(screenTrack)
  }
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

### Optional C++20 SFrame E2EE (`nitro-ui-webrtc-e2ee`)

Standard WebRTC calls already use **DTLS-SRTP** on the wire. Install `nitro-ui-webrtc-e2ee` only when you want an **extra, opt-in application-level encryption layer** (for example, so an SFU cannot read media or chat payloads). It implements **IETF RFC 9605 (`SFrame 1.0`)** (`AES_256_GCM_SHA512_128` default and `AES_128_GCM_SHA256_128`) in C++20 with ARMv8 Crypto hardware acceleration (and a constant-time portable fallback), replay protection, opaque native handle tokens, and off-UI-thread async DataChannel helpers. Your app is responsible for exchanging keys and wiring `FrameCryptor` / `EncryptedDataChannel`:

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
  if (s === 'open') {
    outbox.sendTextAsync('Authenticated AES-256-GCM message').catch(console.error)
  }
})

// Native RTP media encryption (NitroFrameCryptorBridge v2; retain attachments until cleanup)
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
transceiver.setCodecPreferences(
  prioritizeCodecs(caps, ['video/AV1', 'video/H265', 'video/H264'], {
    preferredFmtpSubstrings: ['profile-level-id=42e01f'],
  })
)
```

---

## Verified Hardware Measurements

Measured on physical devices during development:

| Test | Devices | Result |
|---|---|---|
| **2-Phone Video + Audio + E2EE Chat** | iPhone 15 + Galaxy S24 Ultra | `720x1280` upright video, `5-10 ms` LAN RTT, 0 loss, GPU filters |
| **Native RTP Media E2EE** | Physical iPhone 15 & Galaxy S24 Ultra | Smooth H.264 from Frame #1 (`1,457+` iOS / `1,525+` Android frames sealed & opened, 0 refused) |
| **1 MB Binary DataChannel** | Samsung Galaxy S24 Ultra | `11.22 MB/s` (`89 ms` incl. ICE/DTLS), 100% checksum match |
| **C++20 AES-256-GCM Suite** | NIST SP 800-38D + RFC 5869 CI (ASan/UBSan) | ARMv8 Crypto hardware acceleration + constant-time fallback, 1-bit tamper & replay rejection, +2 ratchet recovery |
| **Hardware Video Codecs** | Samsung Galaxy S24 Ultra (M150) | `AV1`, `H265`, `H264`, `VP9`, `VP8` + `RTX`, `RED`, `ULPFEC` |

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
- [`docs/PLUGINS.md`](./docs/PLUGINS.md): Building custom video processors, renderers, or C/Rust/C++ Frame Cryptors (`NitroFrameCryptorBridge` v2)
- [`engine/README.md`](./engine/README.md): Reproducible upstream Chromium M150+ binary builder and E2EE bridge patches
- [`CONTRIBUTING.md`](./CONTRIBUTING.md) & [`CHANGELOG.md`](./CHANGELOG.md)

## License

MIT © [Qusai Eilouti](https://github.com/qusaieilouti99)
