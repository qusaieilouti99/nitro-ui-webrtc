# `nitro-ui-webrtc`

**Chromium M150 WebRTC core for [NitroUI](https://nitro-ui.com), built on Nitro v1.**

`nitro-ui-webrtc` runs capture, encoding/decoding, signaling, ICE/DTLS/SCTP, and stats polling off NitroUI's synchronous main UI thread. All media and DataChannels are encrypted in transit by default using standard WebRTC **DTLS-SRTP** / **DTLS-SCTP**; optional application-level SFrame E2EE (for untrusted SFUs) lives in [`nitro-ui-webrtc-e2ee`](../nitro-ui-webrtc-e2ee/README.md).
- **iOS:** Links our prebuilt upstream Chromium **M150** `WebRTC.xcframework` (`webrtc-M150-v2-e2ee`) via SwiftPM from [`qusaieilouti99/nitro-ui-webrtc-xcframework`](https://github.com/qusaieilouti99/nitro-ui-webrtc-xcframework) (`"150.7871.1"..<"150.7872.0"`), which includes optional `NitroFrameCryptorBridge` v2 hooks and an opaque handle registry.
- **Android:** Downloads and SHA-256-verifies our prebuilt upstream Chromium **M150** `libwebrtc.aar` (`webrtc-M150-v2-e2ee`, with `NitroFrameCryptorBridge` v2 hooks) into Gradle's cache under a `FileLock` with `--offline` support, ships `consumer-rules.pro` for R8 release builds, and lets you override the download with any Maven coordinate via `-PnitroWebRtcMavenCoord=<group:artifact:version>`.

`nitro-ui-webrtc` is a **pure headless core**: it has no dependency on [`nitro-ui-webrtc-view`](../nitro-ui-webrtc-view/README.md) and declares `react` (`>=19.0.0`) as an **optional `peerDependency`**. Audio-only, voice-AI, and DataChannel apps can install only `nitro-ui-webrtc`; video apps install `nitro-ui-webrtc-view` alongside it for `<RTCVideoView />`, and React apps import hooks from `nitro-ui-webrtc/hooks`.

---

## Installation

```bash
# Headless core (audio, DataChannels, signaling, web-compat)
bun add nitro-ui-webrtc

# Add native <RTCVideoView /> for video rendering
bun add nitro-ui-webrtc-view

bun run nitro-ui prepare
```

---

## Complete Two-Peer Call Example

This component avoids SDP glare (`isCaller` decides who sends the offer), queues signals and ICE candidates that arrive before `setRemoteDescription`, checks permission status, and cleans up both audio and video tracks:

```tsx
import { useEffect, useState } from 'react'
import {
  AudioSession,
  MediaDevices,
  PeerConnection,
  RtpTransceiver,
  createSimulcastEncodings,
  prioritizeCodecs,
  type AudioTrack,
  type DataChannel,
  type IceCandidate,
  type SessionDescription,
  type VideoTrack,
} from 'nitro-ui-webrtc'
import { RTCVideoView } from 'nitro-ui-webrtc-view'

type SignalMessage =
  | { type: 'sdp'; sdp: SessionDescription }
  | { type: 'ice'; candidate: IceCandidate }

export function CallScreen({
  isCaller,
  sendSignal,
  onSignal,
}: {
  isCaller: boolean
  sendSignal: (msg: SignalMessage) => void
  onSignal: (cb: (msg: SignalMessage) => void) => () => void
}) {
  const [localVideo, setLocalVideo] = useState<VideoTrack | undefined>(undefined)
  const [remoteVideo, setRemoteVideo] = useState<VideoTrack | undefined>(undefined)

  useEffect(() => {
    let closed = false
    let pc: PeerConnection | undefined
    let channel: DataChannel | undefined
    let capturedVideo: VideoTrack | undefined
    let capturedAudio: AudioTrack | undefined
    let remoteDescriptionReady = false
    const pendingSignals: SignalMessage[] = []
    const pendingIce: IceCandidate[] = []

    function wireDataChannel(dc: DataChannel) {
      channel = dc
      dc.addOnTextMessageListener((text) => console.log('Text:', text))
      dc.addOnBinaryMessageListener((buf) => console.log('Binary bytes:', buf.byteLength))
    }

    async function handleSignal(msg: SignalMessage) {
      if (!pc) {
        pendingSignals.push(msg)
        return
      }
      if (msg.type === 'sdp') {
        await pc.setRemoteDescription(msg.sdp)
        remoteDescriptionReady = true
        for (const c of pendingIce.splice(0)) {
          await pc.addIceCandidate(c)
        }
        if (msg.sdp.type === 'offer') {
          const answer = await pc.createAnswer()
          await pc.setLocalDescription(answer)
          sendSignal({ type: 'sdp', sdp: answer })
        }
      } else if (msg.type === 'ice') {
        if (!remoteDescriptionReady) {
          pendingIce.push(msg.candidate)
        } else {
          await pc.addIceCandidate(msg.candidate)
        }
      }
    }

    const unsubSignal = onSignal((msg) => {
      handleSignal(msg).catch(console.error)
    })

    async function start() {
      await AudioSession.configure({ mode: 'video-chat', defaultToSpeaker: true })
      await AudioSession.setActive(true)

      const perms = await MediaDevices.requestPermissions(true, true)
      if (perms.camera !== 'granted' || perms.microphone !== 'granted') {
        return
      }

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
      capturedVideo = media.videoTrack
      capturedAudio = media.audioTrack
      setLocalVideo(media.videoTrack)

      pc = new PeerConnection({
        iceServers: [{ urls: ['stun:stun.l.google.com:19302'] }],
      })

      if (media.videoTrack) {
        const tx = pc.addTransceiver(media.videoTrack, {
          direction: 'sendrecv',
          sendEncodings: createSimulcastEncodings('hd'),
        })
        const caps = RtpTransceiver.getCapabilities('video')
        // Keeps video/rtx, video/red, video/ulpfec paired right after preferred video codecs.
        // Note: if you also use native RTP media E2EE without requireFrameEncryption, prefer video/H264.
        tx.setCodecPreferences(
          prioritizeCodecs(caps, ['video/H264', 'video/AV1'], {
            preferredFmtpSubstrings: ['profile-level-id=42e01f'],
          })
        )
      }
      if (media.audioTrack) {
        pc.addTrack(media.audioTrack, ['local-stream'])
      }

      pc.addOnTrackListener((ev) => {
        if (ev.track.kind === 'video') setRemoteVideo(ev.track as VideoTrack)
      })
      pc.addOnIceCandidateListener((candidate) => {
        if (candidate) sendSignal({ type: 'ice', candidate })
      })

      if (isCaller) {
        wireDataChannel(pc.createDataChannel('chat', { ordered: true }))
        const offer = await pc.createOffer()
        await pc.setLocalDescription(offer)
        sendSignal({ type: 'sdp', sdp: offer })
      } else {
        pc.addOnDataChannelListener(wireDataChannel)
      }

      // Replay any signals that arrived while camera/PeerConnection were initializing
      for (const msg of pendingSignals.splice(0)) {
        await handleSignal(msg)
      }
    }

    start().catch(console.error)

    return () => {
      closed = true
      unsubSignal()
      capturedVideo?.stop()
      capturedAudio?.stop()
      channel?.close()
      pc?.close()
      AudioSession.setActive(false).catch(() => {})
    }
  }, [isCaller, onSignal, sendSignal])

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

## W3C Compatibility Layer (`nitro-ui-webrtc/web-compat`)

For browser/Node WebRTC SDKs (OpenAI Realtime, Gemini Live, `mediasoup-client`, LiveKit JS, Cloudflare Calls), call `registerWebRTCGlobals()` once at startup:

```ts
import { registerWebRTCGlobals } from 'nitro-ui-webrtc/web-compat'

registerWebRTCGlobals()
// Registers RTCPeerConnection, RTCSessionDescription, RTCIceCandidate, RTCDataChannel,
// RTCRtpSender, RTCRtpReceiver, RTCRtpTransceiver, MediaStream, MediaStreamTrack,
// and navigator.mediaDevices on globalThis.
```

Highlights:
- **Shared `MediaStream` per `streamId`:** Remote audio and video tracks sharing the same SDP `a=msid` automatically populate a single `MediaStream` instance (`onaddtrack`/`onremovetrack` + `clone()`).
- **Wrapped `RTCRtpSender` / `RTCRtpReceiver` / `RTCRtpTransceiver`:** Wraps `track` as W3C `MediaStreamTrack`, maps `maxBitrate` <-> `maxBitrateBps`, populates `transactionId`/`codecs`/`headerExtensions`/`rtcp`, accepts `streams` in `addTransceiver`, and exposes static `getCapabilities(kind)`.
- **`MediaStreamTrack` & `navigator.mediaDevices`:** Supports `getSettings()`, `getConstraints()`, `getCapabilities()`, `applyConstraints()`, `clone()`, `contentHint`, `getSupportedConstraints()`, and full `{ ideal, exact, min, max }` constraint normalization.
- **W3C signaling details:** Handles `addIceCandidate(undefined)`, `addIceCandidate(null)`, and `{ candidate: '' }` end-of-candidates cleanly, exposes `currentLocalDescription`/`pendingLocalDescription`/`currentRemoteDescription`/`pendingRemoteDescription`/`canTrickleIceCandidates`/`setConfiguration()`, and ensures `RTCDataChannel.close()` emits `onclose`/`'close'`.

---

## API Reference

| Export | Summary |
|---|---|
| `PeerConnection` | Unified Plan connection: tracks, transceivers, DataChannels, offer/answer, ICE, stats, and listeners. |
| `MediaDevices` | `checkPermissions`, `requestPermissions`, `enumerateDevices`, `getUserMedia`, `getVideoTrack(trackId)`. |
| `VideoTrack` | `id`, `enabled`, `readyState`, `isLocal`, `getSettings`, `switchCamera`, `setZoom`, `setTorch`, `applyConstraints`, `stop`. |
| `AudioTrack` | `id`, `enabled`, `readyState`, `volume`, `stop`, `addOnAudioLevelListener` *(real PCM16 RMS on Android; stub on iOS)*. |
| `DataChannel` | Binary `ArrayBuffer` (no Base64) and text SCTP transport with pre-listener buffering. |
| `RtpSender` | `id`, `track`, `supportsNativeFrameEncryption`, `replaceTrack`, `getParameters`, `setParameters`, `getStats`, `setNativeFrameEncryptor` *(accepts opaque handle tokens registered via `nitro_webrtc_register_frame_cryptor_bridge` or `0n` to detach)*. |
| `RtpReceiver` | `id`, `track`, `supportsNativeFrameDecryption`, `getStats`, `setNativeFrameDecryptor` *(accepts opaque handle tokens registered via `nitro_webrtc_register_frame_cryptor_bridge` or `0n` to detach)*. |
| `RtpTransceiver` | `direction`, `sender`, `receiver`, `setCodecPreferences`, `RtpTransceiver.getCapabilities(kind)`, `stop`. |
| `AudioSession` | `configure`, `setActive`, `getAvailableRoutes`, `selectRoute`, `addOnRouteChangeListener` *(CallKit/Telecom `manualAudioSession`, Android `AudioFocusRequest` + Bluetooth/BLE Audio)*. |
| `createSimulcastEncodings`, `prioritizeCodecs` | Presets: `'low-bandwidth'`, `'hd'`, `'fhd'`, `'svc-l3t3'`; codec ordering keeping `RTX`/`RED`/`ULPFEC` paired after preferred video codecs + optional `preferredFmtpSubstrings`. |
| `WebRTCDebug` | `WebRTCDebug.getStats()` returns active native instance counts. |
| React 19 hooks (`nitro-ui-webrtc/hooks`) | Optional subpath (`react >= 19.0.0` optional peerDependency): `useUserMedia` (race-safe request IDs + permission check), `usePeerConnectionState` (receiver seeding + ended-track cleanup), `useConnectionStats` (in-flight guard, nominated-pair RTT, bitrate deltas), `useAudioRoute`, `useAudioLevel` *(real RMS on Android)*. |
| W3C shim (`nitro-ui-webrtc/web-compat`) | `registerWebRTCGlobals()`, `RTCPeerConnection`, `RTCRtpSender`/`Receiver`/`Transceiver`, `MediaStream`, `MediaStreamTrack`, `RTCDataChannel`, `mediaDevices`. Does not auto-request permissions. |

---

## CallKit & Android Telecom Handoff

OS call screens and VoIP push managers stay in standalone CallKit/Telecom libraries. Set `manualAudioSession: true` so `nitro-ui-webrtc` yields OS audio activation to your CallKit or Telecom controller:

```ts
await AudioSession.configure({ mode: 'voice-chat', manualAudioSession: true })

// Inside your CallKit didActivate / Telecom active callback:
await AudioSession.setActive(true)

// Inside your CallKit didDeactivate / Telecom ended callback:
await AudioSession.setActive(false)
```

On iOS, `manualAudioSession: true` sets `RTCAudioSession.useManualAudio = true` and forwards `setActive(true/false)` to `audioSessionDidActivate` / `audioSessionDidDeactivate`. On Android, it prevents `AudioSession` from overriding `AudioManager` mode.

---

## Companion Plugins

- [`nitro-ui-webrtc-view`](../nitro-ui-webrtc-view/README.md): Hardware-accelerated `<RTCVideoView />`
- [`nitro-ui-webrtc-e2ee`](../nitro-ui-webrtc-e2ee/README.md): IETF RFC 9605 (`SFrame 1.0`: `AES_256_GCM_SHA512_128` / `AES_128_GCM_SHA256_128`) hardware-accelerated / constant-time C++20 encryption for DataChannels and RTP media
- [`nitro-ui-webrtc-processors`](../nitro-ui-webrtc-processors/README.md): Pre-encode Metal & OpenGL ES 2.0 GPU video filters + `AudioProcessor`
- [`nitro-ui-webrtc-screen`](../nitro-ui-webrtc-screen/README.md): End-to-end iOS ReplayKit (in-app + Broadcast Extension App Group) & Android `MediaProjection` screen sharing
- [Plugin Authoring Guide](../../docs/PLUGINS.md): Build your own replaceable native plugins

## License

MIT © [Qusai Eilouti](https://github.com/qusaieilouti99)
