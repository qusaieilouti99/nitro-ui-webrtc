# nitro-ui-webrtc-web-compat

W3C WebRTC compatibility shim for `nitro-ui-webrtc`.

Provides `RTCPeerConnection`, `RTCDataChannel`, `RTCRtpSender`, `RTCRtpReceiver`, `RTCRtpTransceiver`, `RTCSessionDescription`, `RTCIceCandidate`, `MediaStream`, `MediaStreamTrack`, `mediaDevices`, and `registerWebRTCGlobals()` so browser/Node WebRTC SDKs can run natively on NitroUI.

## Installation

```bash
bun add nitro-ui-webrtc nitro-ui-webrtc-web-compat
```

## Usage

```ts
import { registerWebRTCGlobals } from 'nitro-ui-webrtc-web-compat'

registerWebRTCGlobals()
```
