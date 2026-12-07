# Changelog

Notable changes to `nitro-ui-webrtc` and its companion packages.

Each package also keeps its own changelog, which is what the GitHub Release for a version is built from:

- [`nitro-ui-webrtc`](./packages/nitro-ui-webrtc/CHANGELOG.md)
- [`nitro-ui-webrtc-view`](./packages/nitro-ui-webrtc-view/CHANGELOG.md)
- [`nitro-ui-webrtc-web-compat`](./packages/nitro-ui-webrtc-web-compat/CHANGELOG.md)
- [`nitro-ui-webrtc-processors`](./packages/nitro-ui-webrtc-processors/CHANGELOG.md)
- [`nitro-ui-webrtc-screen`](./packages/nitro-ui-webrtc-screen/CHANGELOG.md)
- [`nitro-ui-webrtc-e2ee`](./packages/nitro-ui-webrtc-e2ee/CHANGELOG.md)
- [`nitro-ui-webrtc-noise-suppression`](./packages/nitro-ui-webrtc-noise-suppression/CHANGELOG.md)

## Unreleased

- **New package: `nitro-ui-webrtc-noise-suppression`** (Experimental). DeepFilterNet3 neural noise suppression on the microphone, after echo cancellation, with prebuilt `deepfilternet-0.5.7-dfn3.1` binaries downloaded and SHA-256 verified automatically on iOS and Android.
- **`nitro-ui-webrtc-processors` becomes a composable pipeline.** Background blur, virtual backgrounds and solid backdrops behind a segmented person, automatic low-light lift with manual grading, and touch-up, all combinable with the existing looks and applied before the encoder. iOS uses Apple Vision and adds no binary size. Android bundles ML Kit Selfie Segmentation `16.0.0-beta6`, about 10 MB of native code per ABI. `getVideoProcessorStats()` reports the per-frame cost. It builds on both platforms and has not been benchmarked on physical devices yet.
- **Engine bumped to `159.8154.2`.** Adds the `NitroAudioBridge` (`NWA1`) audio processing hooks on both iOS and Android.
- **Audio levels on both platforms.** Local and remote tracks report real levels on iOS and Android once they are part of a connection.
- **Screen sharing can carry audio.** `ScreenCapture.startCapture({ captureAudio: true })` in `nitro-ui-webrtc-screen` captures what the device is playing, through ReplayKit on iOS and `AudioPlaybackCapture` on Android, and mixes it into the call's outgoing audio after echo cancellation and noise suppression. It is mixed onto the microphone stream in mono, not sent as its own track, so it needs a local audio track that is being sent, and disabling that track silences it. Android needs API 29 or newer and `RECORD_AUDIO`, and gets silence from apps that opt out with `android:allowAudioPlaybackCapture="false"`. iOS system-wide capture needs the updated Broadcast Upload Extension template. It builds on both platforms and has not been tested end-to-end on physical devices yet.
- **Audio plugins run as an ordered chain.** `NitroWebRTCSPI.attachAudioStage` attaches several `NitroAudioBridge` plugins at once, each at a `NitroAudioStage`, so noise suppression and screen audio run in the same call. `AudioSession.setNativeAudioBridge()` keeps working and now fills one stage of that chain.
- **`NitroWebRTCSPI` grows two extension points:** an audio processing bridge, and native access to live tracks, connections and the audio session for CallKit, Telecom and Picture-in-Picture plugins.
- **Breaking: Picture-in-Picture is removed from `nitro-ui-webrtc-view`.** `enablePiP`, `startPiP()` and `stopPiP()` are gone. The view draws a track and saves snapshots.

## 0.1.1

Release-pipeline and supply-chain hardening patch across all 6 packages. No runtime or API changes from `0.1.0`.

- Migrated npm publishing to tokenless GitHub Actions OIDC Trusted Publishing with SLSA v1 provenance and disallowed bypass-2FA tokens on every package.
- Upgraded CI and release workflows to Node 24-native actions with Gradle & SwiftPM caching (~3–4× faster native builds).

## 0.1.0

First public release. Six packages that bring Chromium's WebRTC to NitroUI apps on iOS and Android, with the media kept off the UI thread.

### Compatibility

| | |
| --- | --- |
| Engine | Chromium WebRTC M159 (`159.8154.1`), prebuilt |
| NitroUI | `0.3.0` |
| iOS | 16.0 or newer, Swift 6.4 toolchain |
| Android | Built and tested with `minSdk 26`, `compileSdk 36` |

### Packages

| Package | Stability | What it is |
| --- | --- | --- |
| `nitro-ui-webrtc` | Beta | Peer connections, camera and microphone, DataChannels, audio routing, React hooks, and the plugin SPI |
| `nitro-ui-webrtc-view` | Beta | `<RTCVideoView />`, Picture-in-Picture and snapshots |
| `nitro-ui-webrtc-web-compat` | Experimental | Browser-style `RTCPeerConnection`, `MediaStream` and `navigator.mediaDevices` |
| `nitro-ui-webrtc-processors` | Experimental | GPU camera filters applied before encoding |
| `nitro-ui-webrtc-screen` | Experimental | Screen sharing as a video track |
| `nitro-ui-webrtc-e2ee` | Experimental | SFrame end-to-end encryption for media and DataChannels |

### Highlights

- **Calls that stay off the UI thread.** Signaling, capture, audio and rendering run on native threads. State such as `connectionState` is a cached synchronous read, and negotiation calls return promises that resolve from the signaling thread.
- **Native objects, not strings.** A `VideoTrack` goes straight into `<RTCVideoView />`. Binary DataChannel messages are `ArrayBuffer`s. Each native object has one JavaScript wrapper, so identity comparisons work.
- **A current engine with nothing to compile.** Chromium WebRTC M159 arrives as an XCFramework through SwiftPM and as a SHA-256 verified AAR on Android.
- **Extensible by design.** `NitroWebRTCSPI` lets a separate package add video sinks, frame processors, video sources and encoded frame transforms without linking the engine. The four companion native packages are built on it.
- **Encryption that fails closed.** SFrame (RFC 9605) with AES-GCM on platform crypto, replay protection, key ratcheting, and frames dropped instead of sent in the clear.
- **Leaks you can count.** `WebRTCDebug.getStats()` reports live native peer connections, tracks, DataChannels and video views.
- **An example app and an on-device test suite** that exercise every package against the real engine.

### Known limits

- Audio levels are reported for the local microphone on Android only. Remote tracks report `0` on Android, and iOS does not emit levels yet.
- Picture-in-Picture on Android floats the whole Activity.
- Screen sharing captures video only.
- The browser-style API is partial. The differences are listed in [Integrations](./docs/INTEGRATIONS.md#differences-from-browser-webrtc).
- End-to-end encryption has not been independently audited, and key exchange is the app's responsibility. See the [threat model](./docs/E2EE_THREAT_MODEL.md).
- The iOS Simulator has no camera.
