<div align="center">

# `nitro-ui-webrtc`

**High-performance, upstream Chromium-synced WebRTC for [NitroUI](https://nitro-ui.com), built ground-up on Nitro v1.**

[![CI](https://github.com/qusaieilouti99/nitro-ui-webrtc/actions/workflows/ci.yml/badge.svg)](https://github.com/qusaieilouti99/nitro-ui-webrtc/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](./LICENSE)
[![NitroUI](https://img.shields.io/badge/NitroUI-0.3.x-7c3aed.svg)](https://nitro-ui.com)
[![Chromium iOS](https://img.shields.io/badge/Chromium%20iOS-M158-2563eb.svg)](./engine/README.md)
[![Chromium Android](https://img.shields.io/badge/Chromium%20Android-M150-16a34a.svg)](./engine/README.md)

*Real Nitro v1 `HybridObject`s · Zero-Copy `ArrayBuffer` DataChannels · Hardware `<RTCVideoView />` + Native PiP · Shared C++20 SFrame E2EE · Pre-Encode Metal/YUV Video Filters · W3C `web-compat` Shim*

</div>

---

## Why `nitro-ui-webrtc`?

Legacy React Native WebRTC wrappers carry years of bridge-era debt: global string UUID registries (`stream.toURL()`), Base64-encoded DataChannels, multi-context Android EGL crashes, unmaintained vendor forks, and broken mobile audio routing.

`nitro-ui-webrtc` was designed from scratch for **NitroUI's synchronous main-thread React 19 + Static Hermes + Nitro v1 architecture**, backed strictly by **pure upstream Chromium WebRTC** (zero third-party vendor forks).

| Capability | Legacy RN WebRTC | `nitro-ui-webrtc` |
|---|---|---|
| **Object Model** | Global string maps (`stream.toURL()`) | Real Nitro v1 `HybridObject` references (`PeerConnection`, `VideoTrack`, `DataChannel`, `RtpSender`) with deterministic ref-counting |
| **Video Rendering (iOS)** | `RTCMTLVideoView` wrapper | Native NitroUI `View` subclass backed by **`AVSampleBufferDisplayLayer`** (direct hardware scanout, Metal upright rotation normalization, native **Picture-in-Picture**, PNG frame snapshots) |
| **Video Rendering (Android)** | Per-view EGL contexts (OOM risk in grids) | **Single shared `EglBase`** + selectable `TextureView` (rounded corners / scroll grids / spring animations) or `SurfaceView` (lowest latency) |
| **Binary DataChannels** | Base64 string encoding over bridge | **Zero-copy `ArrayBuffer`** directly into Chromium SCTP + separate text/binary listeners + pre-listener buffering |
| **Audio Routing** | Requires 3rd-party `InCallManager` | First-class **`AudioSession`** (Speaker / Earpiece / Bluetooth / Wired, Voice AI & Video presets, `manualAudioSession` for CallKit/Telecom, native audio-level metering) |
| **End-to-End Encryption** | DIY or locked to a vendor SDK | **`nitro-ui-webrtc-e2ee`**: Zero-dependency **C++20 SFrame + NIST AES-256-GCM + RFC 5869 HKDF-SHA256** compiled once for both iOS & Android |
| **Real-Time Video Filters** | Not supported / JS canvas hacks | **`nitro-ui-webrtc-processors`**: Pre-encode **Metal CoreImage** (iOS) & **I420 YUV** (Android) pipeline running off the JS thread |
| **Web SDK Compatibility** | Partial polyfills | **`nitro-ui-webrtc/web-compat`** (`registerWebRTCGlobals()`) for OpenAI Realtime, Gemini Live, `mediasoup-client`, Cloudflare Calls, LiveKit JS |
| **Upstream Engine** | Infrequent manual drops or vendor forks | **Pure upstream Chromium WebRTC** (iOS M158 / Android M150) + automated milestone builder in [`engine/`](./engine/README.md) |

---

## Ecosystem Packages

Every package is modular, tree-shakeable, and autolinked automatically by `nitro-ui prepare`:

| Package | Purpose | Native Implementation |
|---|---|---|
| [`nitro-ui-webrtc`](./packages/nitro-ui-webrtc) | Headless core engine (`PeerConnection`, `MediaDevices`, `AudioSession`, `VideoTrack`, `AudioTrack`, `DataChannel`, `RtpSender/Receiver/Transceiver`, `WebRTCDebug`), React 19 hooks, and `web-compat` shim. Re-exports `<RTCVideoView />`. | Swift (iOS M158) + Kotlin (Android M150) |
| [`nitro-ui-webrtc-view`](./packages/nitro-ui-webrtc-view) | Native NitroUI `<RTCVideoView />` extending `nitro-ui-renderer`'s `View` (`AVSampleBufferDisplayLayer` + Metal rotation + PiP on iOS; shared `EglBase` `TextureView`/`SurfaceView` on Android). | Swift + Kotlin |
| [`nitro-ui-webrtc-e2ee`](./packages/nitro-ui-webrtc-e2ee) | Shared C++20 SFrame + NIST AES-256-GCM + RFC 5869 HKDF-SHA256 key ratcheting (`KeyProvider`, `FrameCryptor`) + live-toggleable `EncryptedDataChannel`. | **Shared C++20** (single codebase for iOS & Android) |
| [`nitro-ui-webrtc-processors`](./packages/nitro-ui-webrtc-processors) | Pre-encode real-time video filter pipeline (`blur`, `noir`, `sepia`, `pixelate`, `vivid`, `invert`) applied before Chromium encodes so remote peers receive the filtered feed at full frame rate. | Metal CoreImage + NV12 `CVPixelBufferPool` (iOS) / Direct I420 YUV (Android) |
| [`nitro-ui-webrtc-screen`](./packages/nitro-ui-webrtc-screen) | Native screen sharing capture (`ScreenCapture`): zero-setup in-app ReplayKit + system-wide Broadcast Extension trigger on iOS; `MediaProjection` + `ScreenCapturerAndroid` on Android. | Swift (ReplayKit) + Kotlin (`MediaProjection`) |

---

## Architecture

```mermaid
flowchart TB
    JS["React 19 + Static Hermes (NitroUI Main Thread)"]
    API["Primary Native-First API + Hooks"]
    COMPAT["W3C web-compat Shim (OpenAI Realtime / Gemini Live / mediasoup)"]
    NITRO["Nitro v1 C++ / Swift / Kotlin JSI Bindings (Zero-Copy ArrayBuffer, Sync O(1) Getters, Async Queues)"]
    CORE["nitro-ui-webrtc\nPeerConnection · MediaDevices · AudioSession · Tracks · DataChannel"]
    VIEW["nitro-ui-webrtc-view\niOS AVSampleBufferDisplayLayer + PiP\nAndroid Shared EglBase Texture/Surface"]
    E2EE["nitro-ui-webrtc-e2ee\nShared C++20 SFrame\nAES-256-GCM + HKDF-SHA256"]
    PROC["nitro-ui-webrtc-processors\nPre-Encode Metal CoreImage (iOS)\nDirect I420 YUV (Android)"]
    SCR["nitro-ui-webrtc-screen\niOS ReplayKit · Android MediaProjection"]
    CHROMIUM["Pure Upstream Chromium libwebrtc (iOS M158 XCFramework · Android M150 AAR)"]

    JS --> API
    JS --> COMPAT
    API --> NITRO
    COMPAT --> API
    NITRO --> CORE
    NITRO --> VIEW
    NITRO --> E2EE
    NITRO --> PROC
    NITRO --> SCR
    CORE --> CHROMIUM
    VIEW --> CHROMIUM
    PROC --> CORE
    SCR --> CHROMIUM
```

See [`ARCHITECTURE.md`](./ARCHITECTURE.md) for the full threading contract, memory ownership model, and C++20 crypto design.

---

## Installation & Setup

### 1. Install packages

```bash
# Core + <RTCVideoView />
bun add nitro-ui-webrtc nitro-ui-webrtc-view

# Optional add-ons
bun add nitro-ui-webrtc-e2ee nitro-ui-webrtc-processors nitro-ui-webrtc-screen

# Autolink native SwiftPM & Gradle modules
bun run nitro-ui prepare
```

`nitro-ui-cli` automatically discovers every `nitro-ui-webrtc*` module, wires SwiftPM dependencies on iOS, links CMake C++20 targets, and registers `WebRTCInitializer` (`NitroActivityInitializer`) on Android.

### 2. Platform Permissions

**iOS (`Info.plist`):**
```xml
<key>NSCameraUsageDescription</key>
<string>Camera access is required for live WebRTC video calls.</string>
<key>NSMicrophoneUsageDescription</key>
<string>Microphone access is required for live WebRTC audio calls.</string>
<key>UIBackgroundModes</key>
<array>
  <string>audio</string>
  <string>voip</string>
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

---

## Usage Guides

### 1. Video Call + Native `<RTCVideoView />` + React 19 Hooks

Pass live `VideoTrack` HybridObjects directly to `<RTCVideoView />`. No stream URL strings, no bridge serialization, full participation in NitroUI layout, corner radius, and animations:

```tsx
import { useEffect, useRef, useState } from 'react'
import { View } from 'nitro-ui-renderer'
import {
  AudioSession,
  PeerConnection,
  RTCVideoView,
  useAudioLevel,
  useConnectionStats,
  usePeerConnectionState,
  useUserMedia,
  type NativeRTCVideoView,
  type VideoTrack,
} from 'nitro-ui-webrtc'

export function CallScreen() {
  const remoteViewRef = useRef<NativeRTCVideoView | null>(null)
  const { videoTrack, audioTrack, switchCamera, toggleAudio } = useUserMedia({
    constraints: {
      enableVideo: true,
      enableAudio: true,
      video: { facing: 'front', width: 1280, height: 720, fps: 30 },
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
    },
  })

  const [pc, setPc] = useState<PeerConnection | undefined>(undefined)
  const [remoteTrack, setRemoteTrack] = useState<VideoTrack | undefined>(undefined)

  const state = usePeerConnectionState(pc)
  const stats = useConnectionStats(pc, 1000)
  const { level: micLevel, voiceDetected } = useAudioLevel(audioTrack) // Native throttled VAD + VU meter

  useEffect(() => {
    AudioSession.configure({ mode: 'video-chat', defaultToSpeaker: true, allowBluetooth: true })
    AudioSession.setActive(true)

    const connection = new PeerConnection({
      iceServers: [{ urls: ['stun:stun.l.google.com:19302'] }],
    })
    setPc(connection)

    const trackSub = connection.addOnTrackListener((event) => {
      if (event.track.kind === 'video') {
        setRemoteTrack(event.track as VideoTrack)
      }
    })

    return () => {
      trackSub.remove()
      connection.close()
    }
  }, [])

  return (
    <View layout={{ flex: 1 }}>
      <RTCVideoView
        ref={remoteViewRef}
        track={remoteTrack}
        objectFit="cover"
        androidRenderMode="texture"
        enablePiP
        onFirstFrameRendered={() => console.log('First video frame rendered!')}
        onVideoSizeChanged={({ width, height }) => console.log(`Remote: ${width}x${height}`)}
        layout={{ flex: 1 }}
      />
      {/* Floating rounded local PiP */}
      <RTCVideoView
        track={videoTrack}
        mirror
        objectFit="cover"
        style={{ cornerRadius: 16 }}
        layout={{ position: 'absolute', right: 16, bottom: 32, width: 112, height: 156 }}
      />
    </View>
  )
}
```

Native imperative view actions on `remoteViewRef.current`:
```ts
await remoteViewRef.current?.startPiP()
await remoteViewRef.current?.stopPiP()
const pngPath = await remoteViewRef.current?.captureFrameToFile()
```

Hardware camera controls directly on `VideoTrack`:
```ts
await videoTrack.switchCamera()
await videoTrack.setZoom(2.0)
await videoTrack.setTorch(true)
```

---

### 2. Zero-Copy Binary DataChannels

Binary SCTP payloads transfer directly between JavaScript `ArrayBuffer` and Chromium without Base64 encoding, with automatic pre-listener buffering to eliminate React `useEffect` race conditions:

```ts
const channel = pc.createDataChannel('telemetry', { ordered: true })

channel.addOnStateChangeListener((state) => {
  if (state === 'open') {
    channel.sendText('ready')
    const payload = new Uint8Array([1, 2, 3, 4]).buffer
    channel.sendBinary(payload)
  }
})

channel.addOnBinaryMessageListener((buffer: ArrayBuffer) => {
  const bytes = new Uint8Array(buffer)
  console.log('Received zero-copy binary packet:', bytes.byteLength)
})
```

---

### 3. Shared C++20 End-to-End Encryption (`nitro-ui-webrtc-e2ee`)

A single zero-dependency C++20 implementation of **SFrame framing + NIST AES-256-GCM (16-byte authentication tag) + RFC 5869 HKDF-SHA256 key ratcheting** compiles natively for both iOS and Android:

```ts
import { EncryptedDataChannel, FrameCryptor, KeyProvider } from 'nitro-ui-webrtc-e2ee'

const keyProvider = new KeyProvider({
  sharedKeyMode: true,
  ratchetWindowSize: 16,
  ratchetSalt: 'my-room-domain-salt',
})
keyProvider.setSharedKey(roomKey32Bytes, 0)

const cryptor = new FrameCryptor('room-1', keyProvider)

// Option A: Wrap any DataChannel with live mid-call toggleable E2EE
const secureDc = new EncryptedDataChannel(dataChannel, cryptor, true)
secureDc.sendText('Top secret message')
secureDc.enabled = false // Toggle live to plaintext mid-call
keyProvider.ratchetSharedKey(0) // Forward-secret HKDF ratchet (peer auto-ratchets!)

// Option B: Direct C++20 frame encryption/decryption
const ciphertext = cryptor.encryptFrame(rawFrameBuffer, frameCounter)
const plaintext = cryptor.decryptFrame(ciphertext) // Throws on 1-bit tamper or wrong key

// Option C: Attach native C++ pointer handles to Chromium RTP senders/receivers
rtpSender.setNativeFrameEncryptor(cryptor.getNativeEncryptorHandle())
rtpReceiver.setNativeFrameDecryptor(cryptor.getNativeDecryptorHandle())
```

---

### 4. Pre-Encode Real-Time Video Processors (`nitro-ui-webrtc-processors`)

Apply hardware-accelerated filters **before Chromium encodes** the camera stream. Both your local preview and remote WebRTC peers receive the filtered stream at full frame rate without touching the JS thread:

```ts
import { VideoProcessor } from 'nitro-ui-webrtc-processors'

// Filters: 'none' | 'blur' | 'noir' | 'sepia' | 'pixelate' | 'vivid' | 'invert'
VideoProcessor.setFilter(videoTrack.id, 'noir', 0.85)

// Remove filter
VideoProcessor.clearFilter(videoTrack.id)
```

---

### 5. Native Screen Sharing (`nitro-ui-webrtc-screen`)

```ts
import { ScreenCapture } from 'nitro-ui-webrtc-screen'

const status = await ScreenCapture.startCapture({ width: 1280, height: 720, fps: 30 })
console.log(status.state, status.activeTrackId)

// Stop capture
await ScreenCapture.stopCapture()
```

---

### 6. W3C `web-compat` Shim (OpenAI Realtime, Gemini Live, `mediasoup`, Cloudflare Calls)

Use standard browser WebRTC SDKs without modifying their source code:

```ts
import { registerWebRTCGlobals } from 'nitro-ui-webrtc/web-compat'

// Installs globalThis.RTCPeerConnection, RTCSessionDescription, RTCIceCandidate,
// MediaStream, RTCDataChannel, and navigator.mediaDevices.getUserMedia
registerWebRTCGlobals()
```

---

### 7. Mobile Audio Session & CallKit / Telecom Integration

```ts
import { AudioSession } from 'nitro-ui-webrtc'

// Preset for Voice AI agents (OpenAI Realtime / Gemini Live) or Video Calls
await AudioSession.configure({
  mode: 'voice-chat',       // 'voice-chat' | 'video-chat' | 'ambient'
  defaultToSpeaker: true,
  allowBluetooth: true,
  manualAudioSession: false, // Set true when managing AVAudioSession via CallKit
})
await AudioSession.setActive(true)

// Dynamic route switching
const routes = AudioSession.getAvailableRoutes()
await AudioSession.selectRoute('speaker') // 'speaker' | 'earpiece' | 'bluetooth' | 'wired'
```

---

## Verified Benchmarks & Device Matrix

Verified on real hardware and simulators:

| Verification | Target | Result |
|---|---|---|
| **Live 2-Phone Cross-Platform Video + Audio + E2EE Call** | Physical **iPhone 15** (iOS, Chromium M158) ↔ Physical **Samsung Galaxy S24 Ultra** (Android 17, Chromium M150) | **PASS** — `37 ms` RTT, `578 ms` first-frame, `0` packet loss, upright rotation, live AES-256-GCM verified DataChannel packets & HKDF ratcheting, live pre-encode filters |
| **Zero-Copy 1 MB Binary SCTP DataChannel Benchmark** | iOS 27.1 Simulator | **PASS** — `373.7 ms` end-to-end incl. DTLS/ICE handshake (`86.9 ms` enqueue), 100% byte checksum pass |
| **Shared C++20 SFrame AES-256-GCM Crypto Suite** | Physical **Samsung Galaxy S24 Ultra** & iOS 27.1 Simulator | **PASS** — 100×4 KB round-trip (`175.2 ms` debug build on S24 Ultra), 1-bit tamper rejection, RFC 5869 HKDF +2 auto-ratchet recovery |
| **W3C `web-compat` Self-Test** | iOS 27.1 Simulator + Physical Android/iOS | **PASS** — `globalThis.RTCPeerConnection` SDP/ICE + DataChannel echo |
| **Workspace Typecheck & Unit Tests** | Bun 1.4 + TypeScript 7 | **PASS** — 5/5 packages + example app typecheck clean, 6/6 Bun unit tests pass |

> **Demo Recordings:** Side-by-side iPhone 15 ↔ Galaxy S24 Ultra screen recordings showcasing live WebRTC video, GPU filters, and mid-call E2EE toggle/ratcheting will be embedded here shortly.

---

## Running the Example App & 2-Phone Live Room

The monorepo includes a 5-tab NitroUI showcase app in [`apps/example`](./apps/example):
1. **Live Room** — Real 2-phone WebRTC video + audio + swappable PiP + zoom/torch/PiP/snapshot + pre-encode GPU filters + live E2EE chat (toggle ON/OFF, HKDF key ratcheting, wrong-key tamper test, live wire hex viewer).
2. **Loopback** — Single-device full encode → SRTP → decode loopback with live filters and mic VU meter.
3. **DataChannel** — Multi-size (`256 KB` / `1 MB` / `4 MB`) zero-copy SCTP `ArrayBuffer` throughput benchmark.
4. **E2EE** — Shared C++20 SFrame AES-256-GCM crypto assertion suite + Native Screen Capture lab.
5. **Diagnostics** — Live HybridObject resource leak inspector, audio route switcher, W3C `web-compat` self-test, and hardware device enumerator.

```bash
# 1. Install dependencies & autolink native projects
bun install
bun run prepare:example

# 2. Verify TypeScript & unit tests
bun run typecheck
bun run test

# 3. Start the NitroUI bundler (:8081) and LAN WebSocket signaling server (:9090)
bun run example:start
bun run example:signaling

# 4. Build & launch on iOS or Android
bun run example:ios
bun run example:android
```

---

## Pure Upstream Chromium Engine Builder

`nitro-ui-webrtc` ships pre-configured against pure upstream Chromium WebRTC binaries (`stasel/WebRTC` M158 on iOS and `io.github.webrtc-sdk:android` M150 on Android) and includes our own reproducible upstream Chromium milestone builder:

- [`engine/README.md`](./engine/README.md) — Pinning & upgrading Chromium milestones
- [`engine/scripts/build-ios.sh`](./engine/scripts/build-ios.sh) & [`engine/scripts/build-android.sh`](./engine/scripts/build-android.sh) — Build `WebRTC.xcframework` and `libwebrtc.aar` directly from `webrtc.googlesource.com/src`
- [`engine/patches/ios-frame-cryptor-hooks.md`](./engine/patches/ios-frame-cryptor-hooks.md) — Minimal `sdk/objc` patch for attaching C++ `webrtc::FrameEncryptorInterface` / `FrameDecryptorInterface` directly to iOS RTP media frames
- [`.github/workflows/build-chromium-webrtc.yml`](./.github/workflows/build-chromium-webrtc.yml) — Automated GitHub Releases builder

---

## Roadmap

- [x] Headless core (`nitro-ui-webrtc`) with 11 Nitro v1 specs, zero-copy DataChannels, `AudioSession`, React 19 hooks, and `web-compat` shim
- [x] Native `<RTCVideoView />` (`nitro-ui-webrtc-view`) with iOS `AVSampleBufferDisplayLayer` + Metal rotation + PiP & Android shared `EglBase`
- [x] Shared C++20 SFrame AES-256-GCM + HKDF-SHA256 (`nitro-ui-webrtc-e2ee`) + `EncryptedDataChannel`
- [x] Pre-encode real-time GPU/YUV video filters (`nitro-ui-webrtc-processors`)
- [x] Native screen sharing (`nitro-ui-webrtc-screen`)
- [ ] Custom Chromium iOS XCFramework release with `sdk/objc` `FrameEncryptorInterface` / `FrameDecryptorInterface` hooks enabled for native media-packet (RTP video/audio) E2EE on iOS (Android already exposes `RtpSender.setFrameEncryptor` / `RtpReceiver.setFrameDecryptor`)
- [ ] iOS ReplayKit Broadcast Upload Extension sample target & Android `MediaProjection` foreground service helper for background system-wide screen sharing
- [ ] Audio DSP processor hooks (RNNoise / custom C++ audio frame transforms) & Android OpenGL shader path for `nitro-ui-webrtc-processors`
- [ ] npm package publishing pipeline (`dist`/build exports, semantic versioning, changelog) + demo video showcase

---

## License

MIT © [Qusai Eilouti](https://github.com/qusaieilouti99)
