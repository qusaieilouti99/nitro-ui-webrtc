# `nitro-ui-webrtc`

High-performance, upstream Chromium-synced **WebRTC** for **[NitroUI](https://nitro-ui.com)** powered by **Nitro v1**.

- **Pure Upstream Chromium WebRTC** — iOS M158 (`WebRTC.xcframework` via SwiftPM) & Android M150 (`libwebrtc.aar` via Maven), plus a reproducible Chromium milestone builder in [`engine/`](./engine/README.md).
- **Real Nitro v1 `HybridObject`s** — Direct native object references (`PeerConnection`, `VideoTrack`, `AudioTrack`, `DataChannel`, `RtpSender`, `RtpReceiver`, `RtpTransceiver`). Zero string UUID registries, zero bridge JSON serialization.
- **Native NitroUI `<RTCVideoView />`** — Subclasses `nitro-ui-renderer`'s `View` for synchronous layout, rounded corners, spring animations, and shared element transitions:
  - **iOS:** `AVSampleBufferDisplayLayer` hardware compositor scanout with Metal `CIContext` upright frame-rotation normalization + native Picture-in-Picture (`startPiP` / `stopPiP`) + PNG frame snapshots.
  - **Android:** Shared singleton `EglBase` + selectable `TextureView` (rounded corners / scroll grids) or `SurfaceView` (minimum latency).
- **Zero-Copy Binary DataChannels** — Direct `ArrayBuffer` over SCTP with zero Base64 encoding and automatic pre-listener buffering.
- **First-Class Mobile Audio (`AudioSession`)** — Speaker / Earpiece / Bluetooth / Wired routing, Voice AI & Video Call presets, `manualAudioSession` for CallKit / Telecom, and native throttled audio-level metering.
- **Shared C++20 End-to-End Encryption (`nitro-ui-webrtc-e2ee`)** — Zero-dependency C++20 **SFrame + NIST AES-256-GCM + RFC 5869 HKDF-SHA256** key ratcheting compiled once for both iOS and Android via Nitro v1 C++ HybridObjects (`KeyProvider`, `FrameCryptor`, and live-toggleable `EncryptedDataChannel`).
- **Pre-Encode Real-Time Video Processors (`nitro-ui-webrtc-processors`)** — Native pre-encode video filter pipeline (`blur`, `noir`, `sepia`, `pixelate`, `vivid`, `invert`) running in Metal CoreImage (iOS) and direct I420 YUV (Android) so both local preview and remote WebRTC peers receive processed frames at full frame rate off the JS thread.
- **Native Screen Sharing (`nitro-ui-webrtc-screen`)** — iOS ReplayKit (zero-setup in-app capture + `RPSystemBroadcastPickerView` system-wide broadcast) and Android `MediaProjection` + `ScreenCapturerAndroid`.
- **W3C `web-compat` Shim (`nitro-ui-webrtc/web-compat`)** — Run **OpenAI Realtime**, **Gemini Live**, **`mediasoup-client`**, **Cloudflare Calls**, **LiveKit JS**, and standard web WebRTC SDKs directly on NitroUI.

---

## Monorepo Structure

```text
nitro-ui-webrtc/
├── packages/
│   ├── nitro-ui-webrtc/            # Core WebRTC engine (PeerConnection, MediaDevices, AudioSession, Tracks, Zero-Copy DataChannel, Hooks, web-compat)
│   ├── nitro-ui-webrtc-view/       # Native NitroUI <RTCVideoView /> (iOS AVSampleBufferDisplayLayer + PiP, Android shared EglBase TextureView/SurfaceView)
│   ├── nitro-ui-webrtc-e2ee/       # Shared C++20 SFrame AES-256-GCM + HKDF-SHA256 key ratcheting (KeyProvider, FrameCryptor, EncryptedDataChannel)
│   ├── nitro-ui-webrtc-processors/ # Pre-encode native video filters (iOS Metal CoreImage + Android YUV/I420)
│   └── nitro-ui-webrtc-screen/     # Native screen sharing (iOS ReplayKit + Android MediaProjection)
├── apps/
│   └── example/                    # Full NitroUI example app (Live 2-Phone Room, Loopback Lab, 1 MB Binary DataChannel Benchmark, E2EE & Screen Lab, Diagnostics)
├── engine/                     # Pure upstream Chromium WebRTC build scripts & E2EE sdk/objc patch blueprint
└── ARCHITECTURE.md             # Deep architectural specification & roadmap
```

---

## Quick Start (Library Usage)

### 1. Install
```bash
bun add nitro-ui-webrtc
bun run nitro-ui prepare
```
`nitro-ui-cli` automatically discovers `nitro-ui-webrtc`, generates Nitro v1 bindings, wires SwiftPM on iOS, and registers `WebRTCInitializer` (`NitroActivityInitializer`) on Android.

### 2. Native-First API + `<RTCVideoView />`
```tsx
import { useEffect, useState } from 'react'
import { View } from 'nitro-ui-renderer'
import {
  AudioSession,
  PeerConnection,
  RTCVideoView,
  useUserMedia,
  type VideoTrack,
} from 'nitro-ui-webrtc'

export function CallScreen() {
  const { videoTrack, audioTrack, switchCamera, toggleAudio } = useUserMedia({
    constraints: {
      enableVideo: true,
      enableAudio: true,
      video: { facing: 'front', width: 1280, height: 720, fps: 30 },
    },
  })
  const [remoteTrack, setRemoteTrack] = useState<VideoTrack | undefined>(undefined)

  useEffect(() => {
    AudioSession.configure({ mode: 'video-chat', defaultToSpeaker: true }).catch(console.error)
    const pc = new PeerConnection({
      iceServers: [{ urls: ['stun:stun.l.google.com:19302'] }],
    })
    const sub = pc.addOnTrackListener((event) => {
      if (event.track.kind === 'video') {
        setRemoteTrack(event.track as VideoTrack)
      }
    })
    return () => {
      sub.remove()
      pc.close()
    }
  }, [])

  return (
    <View layout={{ flex: 1 }}>
      <RTCVideoView
        track={remoteTrack}
        objectFit="cover"
        enablePiP
        onFirstFrameRendered={() => console.log('First video frame painted!')}
        layout={{ flex: 1 }}
      />
      <RTCVideoView
        track={videoTrack}
        mirror
        objectFit="cover"
        style={{ cornerRadius: 16 }}
        layout={{ position: 'absolute', right: 16, bottom: 32, width: 112, height: 168 }}
      />
    </View>
  )
}
```

### 3. W3C `web-compat` Shim (OpenAI Realtime / Gemini Live / `mediasoup` / Cloudflare Calls)
```ts
import { registerWebRTCGlobals } from 'nitro-ui-webrtc/web-compat'

registerWebRTCGlobals()
// globalThis.RTCPeerConnection, MediaStream, navigator.mediaDevices are now live!
```

---

## Running the Example App

```bash
bun install
bun run prepare:example
bun run typecheck
bun run test

# Run on iOS or Android
bun run example:ios
bun run example:android

# Run a real 2-phone WebRTC call on your local Wi-Fi (Live Room tab)
bun run example:start
bun run example:signaling
```

---

## License

MIT © Qusai Eilouti
