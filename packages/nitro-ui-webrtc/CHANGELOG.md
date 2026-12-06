# nitro-ui-webrtc

## 0.1.1

- Published via tokenless GitHub Actions OIDC Trusted Publishing with SLSA v1 provenance (no runtime or API changes from `0.1.0`).

## 0.1.0

First public release. Chromium's WebRTC (M159) as Nitro modules for NitroUI, with signaling, capture, audio and rendering work kept off the UI thread.

### Highlights

- **Peer connections.** `PeerConnection` with Unified Plan offer/answer, trickle ICE, `setConfiguration()`, `restartIce()`, transceivers, `getStats()`, and synchronous state getters that never block on the signaling thread.
- **Camera and microphone.** `MediaDevices.getUserMedia()` returns native `VideoTrack` and `AudioTrack` objects, with camera switching, zoom, torch, `applyConstraints()`, and explicit `checkPermissions()` / `requestPermissions()`.
- **DataChannels.** Text and binary messages, with binary delivered as `ArrayBuffer` (no Base64), backpressure through `bufferedAmount`, and messages buffered until your first listener attaches.
- **RTP control.** `RtpSender`, `RtpReceiver` and `RtpTransceiver` with send parameters, codec preferences and capabilities, plus `createSimulcastEncodings()` and `prioritizeCodecs()` helpers.
- **Audio session.** `AudioSession` for call modes, speaker/earpiece/Bluetooth/wired routing, route change events, and a `manualAudioSession` option for CallKit and Android Telecom apps.
- **React hooks.** `useUserMedia`, `usePeerConnectionState`, `useConnectionStats`, `useAudioLevel` and `useAudioRoute` from `nitro-ui-webrtc/hooks`. React is an optional peer dependency.
- **Diagnostics.** `WebRTCDebug.getStats()` reports the engine milestone and live native handle counts, so leaks show up as numbers.
- **Plugin SPI.** `NitroWebRTCSPI` (C ABI, SwiftPM product, Kotlin object) lets companion packages attach video sinks, frame processors, external video sources, frame cryptors and encoded frame transformers.

### Platform notes

- Runs on the prebuilt Chromium WebRTC `159.8154.1` engine: an XCFramework through SwiftPM on iOS, and a SHA-256 verified AAR on Android.
- `AudioTrack.addOnAudioLevelListener()` reports real levels for the local microphone on Android. Remote tracks report `0` on Android, and iOS does not emit levels yet.
- The iOS Simulator has no camera, so `getUserMedia()` returns a live video track that carries no frames there.
