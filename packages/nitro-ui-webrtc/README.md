# `nitro-ui-webrtc`

**Chromium M150 WebRTC core for [NitroUI](https://nitro-ui.com), built on Nitro v1.**

`nitro-ui-webrtc` runs capture, encoding/decoding, signaling, ICE/DTLS/SCTP, and stats polling off NitroUI's synchronous main UI thread.
- **iOS:** Links our prebuilt upstream Chromium **M150** `WebRTC.xcframework` (`150.7871.1`) via SwiftPM with `NitroFrameCryptorBridge` E2EE hooks.
- **Android:** Currently links `io.github.webrtc-sdk:android:150.7871.09` via Maven (`engine/` contains our upstream M150 E2EE AAR builder).

For convenience, `nitro-ui-webrtc` depends on [`nitro-ui-webrtc-view`](../nitro-ui-webrtc-view/README.md) and re-exports `RTCVideoView`. You do not need to mount any views to run audio-only or DataChannel sessions.

---

## Installation

```bash
bun add nitro-ui-webrtc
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
  RTCVideoView,
  RtpTransceiver,
  createSimulcastEncodings,
  prioritizeCodecs,
  type AudioTrack,
  type DataChannel,
  type IceCandidate,
  type SessionDescription,
  type VideoTrack,
} from 'nitro-ui-webrtc'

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
        // Note: on Android first launch, requestPermissions resolves while the system dialog is
        // still open; retry start() once the user grants camera/microphone permissions.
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
        // Note: if you also use native RTP media E2EE without requireFrameEncryption, prefer video/H264.
        tx.setCodecPreferences(prioritizeCodecs(caps, ['video/H264', 'video/AV1']))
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

### Android Permission Caveat

On Android, `MediaDevices.requestPermissions(camera, microphone)` launches the system dialog via `ActivityCompat.requestPermissions(...)` and resolves immediately with the *current* status (and `checkPermissions()` reports `'not-determined'` rather than `'denied'`). If permissions are not yet `'granted'`, call `getUserMedia` only after the user approves the dialog and you retry.

---

## API Reference

| Export | Summary |
|---|---|
| `PeerConnection` | Unified Plan `RTCPeerConnection`: `addTrack`, `removeTrack`, `addTransceiver`, `getSenders`, `getReceivers`, `getTransceivers`, `createDataChannel`, `createOffer`, `createAnswer`, `setLocalDescription`, `setRemoteDescription`, `addIceCandidate`, `restartIce`, `getStats`, `close`, plus `addOn*Listener` subscriptions. |
| `MediaDevices` | `checkPermissions()`, `requestPermissions(camera, microphone)`, `enumerateDevices()`, `getUserMedia(constraints)`. |
| `VideoTrack` | `id`, `enabled`, `readyState`, `isLocal`, `getSettings()`, `switchCamera()`, `setZoom(zoom)`, `setTorch(enabled)`, `applyConstraints(constraints)`, `stop()`. |
| `AudioTrack` | `id`, `enabled`, `readyState`, `volume`, `stop()`, plus `addOnAudioLevelListener(intervalMs, cb)` *(placeholder stub today: emits gain/volume rather than real mic RMS/VAD)*. |
| `DataChannel` | Binary `ArrayBuffer` (no Base64) + UTF-8 text SCTP channel: `id`, `label`, `ordered`, `readyState`, `bufferedAmount`, `bufferedAmountLowThreshold`, `sendText`, `sendBinary`, `addOnTextMessageListener`, `addOnBinaryMessageListener`, `addOnStateChangeListener`, `addOnBufferedAmountLowListener`, `close()`. |
| `RtpSender` | `id`, `track`, `supportsNativeFrameEncryption`, `replaceTrack`, `getParameters`, `setParameters`, `getStats`, `setNativeFrameEncryptor(ptr)`. |
| `RtpReceiver` | `id`, `track`, `supportsNativeFrameDecryption`, `getStats`, `setNativeFrameDecryptor(ptr)`. |
| `RtpTransceiver` | `mid`, `mediaType`, `direction`, `currentDirection`, `sender`, `receiver`, `setCodecPreferences(codecs)`, `RtpTransceiver.getCapabilities(kind)`, `stop()`. |
| `AudioSession` | `configure(config)`, `setActive(active)`, `getAvailableRoutes()`, `selectRoute(kind)`, `addOnRouteChangeListener(cb)`. *(Android note: `allowBluetooth` in `configure()` is currently ignored and `AudioManager.requestAudioFocus` is not called.)* |
| `createSimulcastEncodings` / `prioritizeCodecs` | Helpers for simulcast/SVC encoding presets (`'low-bandwidth' \| 'hd' \| 'fhd' \| 'svc-l3t3'`) and reordering codec capabilities while keeping `RTX`/`RED`/`FEC`. |
| `WebRTCDebug` | `WebRTCDebug.getStats()` returns live native object counts for leak checks. |
| React 19 hooks (`nitro-ui-webrtc` or `nitro-ui-webrtc/hooks`) | `useUserMedia`, `usePeerConnectionState`, `useConnectionStats`, `useAudioRoute`, `useAudioLevel` *(placeholder stub)*. |
| W3C shim (`nitro-ui-webrtc/web-compat`) | Basic W3C subset (`registerWebRTCGlobals()`, `RTCPeerConnection`, `MediaStream`, `MediaStreamTrack`, `RTCDataChannel`, `RTCIceCandidate`, `RTCSessionDescription`, `mediaDevices`). `mediaDevices.getUserMedia` does not auto-request OS permissions, and `getSenders()` returns native `RtpSender` objects rather than full browser shims. |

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
- [`nitro-ui-webrtc-e2ee`](../nitro-ui-webrtc-e2ee/README.md): Shared C++20 AES-256-GCM + HKDF encryption for DataChannels and RTP media
- [`nitro-ui-webrtc-processors`](../nitro-ui-webrtc-processors/README.md): Pre-encode Metal & OpenGL ES 2.0 GPU video filters
- [`nitro-ui-webrtc-screen`](../nitro-ui-webrtc-screen/README.md): Native iOS ReplayKit & Android `MediaProjection` screen capture preview
- [Plugin Authoring Guide](../../docs/PLUGINS.md): Build your own replaceable native plugins

## License

MIT © [Qusai Eilouti](https://github.com/qusaieilouti99)
