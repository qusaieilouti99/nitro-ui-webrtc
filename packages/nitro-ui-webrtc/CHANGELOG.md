# nitro-ui-webrtc

## Unreleased

### Added

- **Audio levels on both platforms.** `AudioTrack.addOnAudioLevelListener()` now reports real levels for local and remote tracks on iOS, and for remote tracks on Android, once the track is part of a `PeerConnection`. Levels are read from the engine's statistics, only while a listener is registered.
- **Audio processing bridge.** `AudioSession.isNativeAudioProcessingSupported()` and `AudioSession.setNativeAudioBridge(handle)` attach a native audio plugin to the engine's capture pipeline, after echo cancellation. `WebRTCDebug.getStats()` gains `supportsNativeAudioProcessing`. Enabled out of the box with engine release `159.8154.2`.
- **`NitroWebRTCSPI`: audio bridge registry.** `nitro_webrtc_register_audio_bridge()` and its companions in C, with Swift and Kotlin equivalents, using the `NitroAudioBridge` struct (`NWA1`).
- **`NitroWebRTCSPI`: an ordered chain of audio stages.** `attachAudioStage(id, stage, handle)` and `detachAudioStage(id)` in Swift and Kotlin, and `nitro_webrtc_attach_audio_stage()` and its companions in C, attach several `NitroAudioBridge` plugins at once. Each one has its own id and a `NitroAudioStage`: `PRE_PROCESS` (100), `DENOISE` (200), `MIX` (300), `POST_PROCESS` (400) or `TAP` (500). Stages run in that order on every 10 ms block, and a stage written for 16-bit samples is converted to and from the engine's float format for you. Up to 16 stages. This is what lets screen audio and noise suppression run in the same call.
- **`NitroWebRTCSPI`: tracks, connections and the audio session.** Native plugins can list live tracks, listen for tracks being added, updated and removed, count open connections, and enable or disable tracks. On iOS they can pass CallKit's audio session activation straight to the engine. On Android they can mute the engine's microphone and speaker.
- **Multitasking camera access on iOS.** Where the system supports it, the camera keeps running in Split View, Slide Over and Picture-in-Picture.

### Changed

- **Engine bumped to `159.8154.2`.** Updates both iOS (`Package.swift`) and Android (`android/build.gradle`) to Chromium M159 release `159.8154.2`, which adds the `NitroAudioBridge` (`NWA1`) audio processing hooks.
- **`setNativeAudioBridge` no longer owns the whole audio pipeline.** `AudioSession.setNativeAudioBridge(handle)` and the native `setNativeAudioBridge(token)` now attach to one stage of the chain, with the id `default` at `DENOISE`. Passing `0` removes that stage and leaves every other stage attached. Calls that worked before still work.
- The `NitroAudioBridge` struct in `NitroAudioBridge.h` has a new layout: `try_retain` and a planar `float` processing callback were added, and the taps now receive planar `float` samples. The earlier layout was never called by any engine, so nothing that worked before is affected.

### Platform notes

- Before a track is added to a connection, Android reports levels for the local microphone and iOS reports `0`.
- The audio stage chain checks atomic stage counters before touching its mutex, so callbacks with no attached processors or taps return immediately. When stages are attached, the audio threads snapshot the stage list with a non-blocking `trylock` and let a 10 ms block pass through unchanged if `attachAudioStage` or `detachAudioStage` holds the lock at that instant.
- `attachAudioStage` has no JavaScript API. JavaScript reaches the chain through `AudioSession.setNativeAudioBridge()`, which is always the `default` stage.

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
