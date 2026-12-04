# ⚡ `nitro-ui-webrtc`

**High-performance, upstream Chromium WebRTC core for [NitroUI](https://nitro-ui.com), built on Nitro v1.**

`nitro-ui-webrtc` is a lean, zero-UI headless WebRTC engine designed for NitroUI's synchronous main-thread React 19 + Static Hermes runtime. Heavy media, signaling, camera capture, and SCTP transport run strictly off the UI thread on precompiled upstream Chromium binaries (iOS M158 via SwiftPM, Android M150 via Maven).

---

## ✨ Highlights

- **Real Nitro v1 `HybridObject`s:** Direct native object handles (`PeerConnection`, `VideoTrack`, `AudioTrack`, `DataChannel`, `RtpSender`, `RtpReceiver`, `RtpTransceiver`, `MediaDevices`, `AudioSession`, `WebRTCDebug`). Zero string UUID registries.
- **Zero-Copy Binary DataChannels:** Native `ArrayBuffer` transport directly over Chromium SCTP with separate text/binary listeners and pre-listener buffering.
- **Simulcast, SVC & Codec Control:** `RtpTransceiver.getCapabilities()`, `setCodecPreferences()`, `createSimulcastEncodings()`, and `prioritizeCodecs()`.
- **First-Class Mobile Audio:** Built-in `AudioSession` for speaker/earpiece/Bluetooth/wired routing, Voice AI & Video Call presets, native audio level metering (`useAudioLevel`), and `manualAudioSession: true` for clean CallKit & Android Telecom handoff.
- **W3C `web-compat` Shim:** Import `nitro-ui-webrtc/web-compat` and call `registerWebRTCGlobals()` to run OpenAI Realtime, Gemini Live, `mediasoup-client`, Cloudflare Calls, and LiveKit JS directly on NitroUI.
- **Pluggable by Design:** Clean native extension points for custom video views, E2EE cryptors, GPU video filters, and Audio DSP processors.

---

## 📦 Installation

```bash
bun add nitro-ui-webrtc nitro-ui-webrtc-view
bun run nitro-ui prepare
```

---

## 🚀 Quick Example

```tsx
import { useEffect, useState } from 'react'
import {
  AudioSession,
  PeerConnection,
  RTCVideoView,
  RtpTransceiver,
  createSimulcastEncodings,
  prioritizeCodecs,
  useUserMedia,
  type VideoTrack,
} from 'nitro-ui-webrtc'

export function CallPreview() {
  const { videoTrack, audioTrack } = useUserMedia({
    constraints: {
      enableVideo: true,
      enableAudio: true,
      video: { facing: 'front', width: 1280, height: 720, fps: 30 },
    },
  })
  const [remoteTrack, setRemoteTrack] = useState<VideoTrack | undefined>(undefined)

  useEffect(() => {
    AudioSession.configure({ mode: 'video-chat', defaultToSpeaker: true })
    AudioSession.setActive(true)

    const pc = new PeerConnection({
      iceServers: [{ urls: ['stun:stun.l.google.com:19302'] }],
    })

    if (videoTrack) {
      const tx = pc.addTransceiver(videoTrack, {
        direction: 'sendrecv',
        sendEncodings: createSimulcastEncodings('hd'),
      })
      const caps = RtpTransceiver.getCapabilities('video')
      tx.setCodecPreferences(prioritizeCodecs(caps, ['video/AV1', 'video/H264']))
    }
    if (audioTrack) pc.addTrack(audioTrack, ['stream-1'])

    const sub = pc.addOnTrackListener((ev) => {
      if (ev.track.kind === 'video') setRemoteTrack(ev.track as VideoTrack)
    })

    return () => {
      sub.remove()
      pc.close()
    }
  }, [videoTrack, audioTrack])

  return <RTCVideoView track={remoteTrack ?? videoTrack} objectFit="cover" layout={{ flex: 1 }} />
}
```

---

## 🧩 Companion Plugins

- [`nitro-ui-webrtc-view`](../nitro-ui-webrtc-view/README.md): Native `<RTCVideoView />` (`AVSampleBufferDisplayLayer` + PiP on iOS, shared `EglBase` on Android)
- [`nitro-ui-webrtc-e2ee`](../nitro-ui-webrtc-e2ee/README.md): Shared C++20 SFrame AES-256-GCM + HKDF key ratcheting
- [`nitro-ui-webrtc-processors`](../nitro-ui-webrtc-processors/README.md): Pre-encode Metal & OpenGL ES 2.0 GPU video filters + Audio DSP
- [`nitro-ui-webrtc-screen`](../nitro-ui-webrtc-screen/README.md): Native ReplayKit & Android 14+ `MediaProjection` screen sharing
- [Plugin Authoring Guide](../../docs/PLUGINS.md): Build your own replaceable native plugins

---

## 📄 License

MIT © [Qusai Eilouti](https://github.com/qusaieilouti99)
