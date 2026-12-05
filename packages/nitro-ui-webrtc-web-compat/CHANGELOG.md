# nitro-ui-webrtc-web-compat

## 0.1.0

### Minor Changes

- Extracted W3C WebRTC compatibility layer (`RTCPeerConnection`, `RTCDataChannel`, `RTCRtpSender`, `RTCRtpReceiver`, `RTCRtpTransceiver`, `RTCSessionDescription`, `RTCIceCandidate`, `MediaStream`, `MediaStreamTrack`, `mediaDevices`, and `registerWebRTCGlobals`) into a standalone plugin package.
- Preserved native pre-listener buffering by attaching message, ICE candidate, track, and DataChannel native listeners lazily on first user handler registration.
- Fixed `RTCDataChannel.close()` to guarantee exact-once `onclose` / `'close'` event delivery on iOS and Android.
- Avoided unnecessary buffer copies in `RTCDataChannel.send()` for full-buffer `ArrayBufferView` inputs, delegated sender/receiver RTP capabilities when available, and forwarded `RTCPeerConnection.setConfiguration()` to native when supported.
