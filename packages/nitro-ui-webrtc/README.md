# `nitro-ui-webrtc`

**High-performance, upstream Chromium WebRTC core for [NitroUI](https://nitro-ui.com), built on Nitro v1.**

`nitro-ui-webrtc` is a lean, zero-UI headless WebRTC engine designed for NitroUI's synchronous main-thread React 19 + Static Hermes runtime. Heavy media, signaling, camera capture, and SCTP transport run strictly off the UI thread on precompiled upstream Chromium binaries (iOS M158 via SwiftPM, Android M150 via Maven).

---

## Installation

```bash
bun add nitro-ui-webrtc nitro-ui-webrtc-view
bun run nitro-ui prepare
```

---

## Complete Call Example (Capture, Negotiate, Render, DataChannel)

```tsx
import { useEffect, useState } from 'react'
import {
  AudioSession,
  MediaDevices,
  PeerConnection,
  RTCVideoView,
  RtpTransceiver,
  createSimulcastEncodings,
  prioritizeCodecs,
  type DataChannel,
  type VideoTrack,
} from 'nitro-ui-webrtc'

export function CallScreen({
  sendSignal,
  onSignal,
}: {
  sendSignal: (msg: unknown) => void
  onSignal: (cb: (msg: any) => void) => () => void
}) {
  const [localVideo, setLocalVideo] = useState<VideoTrack | undefined>(undefined)
  const [remoteVideo, setRemoteVideo] = useState<VideoTrack | undefined>(undefined)

  useEffect(() => {
    let closed = false
    let pc: PeerConnection | undefined
    let channel: DataChannel | undefined

    async function start() {
      // 1. Configure mobile audio session (speakerphone, echo cancellation)
      AudioSession.configure({ mode: 'video-chat', defaultToSpeaker: true })
      AudioSession.setActive(true)

      // 2. Capture local camera + microphone off the UI thread
      const media = await MediaDevices.getUserMedia({
        enableVideo: true,
        enableAudio: true,
        video: { facing: 'front', width: 1280, height: 720, fps: 30 },
      })
      if (closed) {
        media.videoTrack?.stop()
        media.audioTrack?.stop()
        return
      }
      setLocalVideo(media.videoTrack)

      // 3. Create PeerConnection
      pc = new PeerConnection({
        iceServers: [{ urls: ['stun:stun.l.google.com:19302'] }],
      })

      // 4. Attach local tracks (with optional Simulcast + codec priority)
      if (media.videoTrack) {
        const tx = pc.addTransceiver(media.videoTrack, {
          direction: 'sendrecv',
          sendEncodings: createSimulcastEncodings('hd'),
        })
        const caps = RtpTransceiver.getCapabilities('video')
        tx.setCodecPreferences(prioritizeCodecs(caps, ['video/AV1', 'video/H264']))
      }
      if (media.audioTrack) {
        pc.addTrack(media.audioTrack, ['local-stream'])
      }

      // 5. Create a zero-copy DataChannel (ArrayBuffer + text, no Base64)
      channel = pc.createDataChannel('chat', { ordered: true })
      channel.addOnTextMessageListener((text) => console.log('Text:', text))
      channel.addOnBinaryMessageListener((buf) => console.log('Binary bytes:', buf.byteLength))

      // 6. Listen for remote tracks and ICE candidates
      pc.addOnTrackListener((ev) => {
        if (ev.track.kind === 'video') {
          setRemoteVideo(ev.track as VideoTrack)
        }
      })
      pc.addOnIceCandidateListener((candidate) => {
        sendSignal({ type: 'ice', candidate })
      })

      // 7. Create offer and send over your signaling transport (WebSocket, HTTP, etc.)
      const offer = await pc.createOffer()
      await pc.setLocalDescription(offer)
      sendSignal({ type: 'sdp', sdp: offer })
    }

    const unsubSignal = onSignal(async (msg) => {
      if (!pc) return
      if (msg.type === 'sdp') {
        await pc.setRemoteDescription(msg.sdp)
        if (msg.sdp.type === 'offer') {
          const answer = await pc.createAnswer()
          await pc.setLocalDescription(answer)
          sendSignal({ type: 'sdp', sdp: answer })
        }
      } else if (msg.type === 'ice') {
        await pc.addIceCandidate(msg.candidate)
      }
    })

    start().catch(console.error)

    return () => {
      closed = true
      unsubSignal()
      channel?.close()
      pc?.close()
      AudioSession.setActive(false)
    }
  }, [onSignal, sendSignal])

  return (
    <RTCVideoView
      track={remoteVideo ?? localVideo}
      mirror={remoteVideo === undefined}
      objectFit="cover"
      layout={{ flex: 1 }}
    />
  )
}
```

---

## Core API Reference

| Export | Purpose |
|---|---|
| `PeerConnection` | Native Chromium `RTCPeerConnection`: `addTrack`, `addTransceiver`, `createDataChannel`, `createOffer`, `createAnswer`, `setLocalDescription`, `setRemoteDescription`, `addIceCandidate`, `getStats`, `close` |
| `MediaDevices` | `getUserMedia(constraints)`, `enumerateDevices()` |
| `VideoTrack` | Local/remote video handle: `id`, `enabled`, `isLocal`, `switchCamera()`, `setZoom(factor)`, `setTorch(on)`, `stop()` |
| `AudioTrack` | Local/remote audio handle: `id`, `enabled`, `isLocal`, `stop()` |
| `DataChannel` | Zero-copy SCTP channel: `sendText`, `sendBinary(ArrayBuffer)`, `addOnTextMessageListener`, `addOnBinaryMessageListener`, `bufferedAmount`, `close` |
| `RtpSender` | Outbound track control: `replaceTrack`, `getParameters`, `setParameters`, `getStats`, `supportsNativeFrameEncryption`, `setNativeFrameEncryptor` |
| `RtpReceiver` | Inbound track control: `track`, `getStats`, `supportsNativeFrameDecryption`, `setNativeFrameDecryptor` |
| `RtpTransceiver` | Codec & direction control: `RtpTransceiver.getCapabilities(kind)`, `setCodecPreferences(codecs)`, `direction`, `sender`, `receiver` |
| `AudioSession` | Mobile routing & CallKit/Telecom handoff: `configure({ mode, defaultToSpeaker, manualAudioSession })`, `setActive`, `selectRoute`, `getAvailableRoutes`, `notifyCallKitDidActivate`, `notifyCallKitDidDeactivate` |
| `createSimulcastEncodings` / `prioritizeCodecs` | Helpers for calibrated 3-layer HD / SVC L3T3 simulcast and codec ordering while keeping RTX/RED/FEC intact |
| `WebRTCDebug` | Live native instance counters (`getStats()`) for leak detection |
| React 19 hooks | `useUserMedia`, `usePeerConnection`, `useWebRTCStats`, `useAudioRoute`, `useAudioLevel` |
| `nitro-ui-webrtc/web-compat` | W3C `RTCPeerConnection` shim (`registerWebRTCGlobals()`) for OpenAI Realtime, Gemini Live, `mediasoup-client`, Cloudflare Calls, LiveKit JS |

---

## CallKit & Android Telecom Handoff

Set `manualAudioSession: true` so `nitro-ui-webrtc` yields OS audio ownership to your CallKit / Telecom controller:

```ts
AudioSession.configure({ mode: 'voice-chat', manualAudioSession: true })

// Inside your CXProviderDelegate callbacks on iOS:
AudioSession.notifyCallKitDidActivate()
// When CallKit deactivates:
AudioSession.notifyCallKitDidDeactivate()
```

---

## Companion Plugins

- [`nitro-ui-webrtc-view`](../nitro-ui-webrtc-view/README.md): Hardware-accelerated `<RTCVideoView />` (iOS `AVSampleBufferDisplayLayer` + PiP, Android shared `EglBase`)
- [`nitro-ui-webrtc-e2ee`](../nitro-ui-webrtc-e2ee/README.md): Shared C++20 SFrame AES-256-GCM + HKDF key ratcheting for DataChannels and native RTP media
- [`nitro-ui-webrtc-processors`](../nitro-ui-webrtc-processors/README.md): Pre-encode Metal & OpenGL ES 2.0 GPU video filters + experimental Audio DSP hook
- [`nitro-ui-webrtc-screen`](../nitro-ui-webrtc-screen/README.md): Native iOS ReplayKit & Android 14+ `MediaProjection` screen capture
- [Plugin Authoring Guide](../../docs/PLUGINS.md): Build your own replaceable native plugins

---

## License

MIT © [Qusai Eilouti](https://github.com/qusaieilouti99)
