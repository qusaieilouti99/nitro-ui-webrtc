# nitro-ui-webrtc-web-compat

## 0.1.1

- Published via tokenless GitHub Actions OIDC Trusted Publishing with SLSA v1 provenance (no runtime or API changes from `0.1.0`).

## 0.1.0

First public release. A browser-shaped WebRTC API on top of `nitro-ui-webrtc`, written in TypeScript with no native code of its own.

### Highlights

- **The classes web SDKs expect.** `RTCPeerConnection`, `RTCSessionDescription`, `RTCIceCandidate`, `RTCDataChannel`, `RTCRtpSender`, `RTCRtpReceiver`, `RTCRtpTransceiver`, `MediaStream` and `MediaStreamTrack`, with `on…` handlers and `addEventListener`.
- **`mediaDevices`.** `getUserMedia()` with W3C constraints (`facingMode`, `ideal` / `exact` / `min` / `max`) and `enumerateDevices()`.
- **Opt-in globals.** `registerWebRTCGlobals()` installs the classes on `globalThis` and `navigator.mediaDevices` for SDKs that reach for them. Nothing is registered until you call it.
- **Escape hatches.** Every wrapper exposes its native object (`nativePeerConnection`, `nativeChannel`, `nativeTrack`, `nativeSender`, `nativeReceiver`, `nativeTransceiver`), so you can drop down to the core API or render with `<RTCVideoView />`.
- **No lost events.** Native listeners attach on first use, so candidates, tracks, channels and messages that arrive early are still delivered in order.

### Platform notes

- Video is drawn with `<RTCVideoView track={track.nativeTrack} />`. There is no `<video srcObject>`.
- `RTCDataChannel.binaryType` is always `'arraybuffer'`, and `getUserMedia()` does not show the permission prompt. Call `MediaDevices.requestPermissions()` from `nitro-ui-webrtc` first.
- `getDisplayMedia`, DTMF, `RTCRtpScriptTransform` and `generateCertificate` are not provided.
