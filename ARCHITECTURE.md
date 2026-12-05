# Architecture (`nitro-ui-webrtc`)

`nitro-ui-webrtc` is a WebRTC library built for **NitroUI** (`nitro-core` v1 + `nitro-ui-renderer`) and **Chromium WebRTC**.

---

## Core Design Principles

1. **Real HybridObject Ownership**
   - `PeerConnection`, `VideoTrack`, `AudioTrack`, `DataChannel`, `RtpSender`, `RtpReceiver`, `RtpTransceiver`, and `NativeRTCVideoView` are Nitro v1 `HybridObject`s with deterministic reference counting and explicit `memorySize` reporting.
   - `<RTCVideoView track={videoTrack} />` takes your `VideoTrack` directly (no `stream.toURL()` indirection). Internally across the core/view package boundary, `RTCVideoView` passes `track.id` to look up the native Chromium track in `NitroWebRTCTrackRegistry` (iOS) or `WebRTCEngine` (Android) so custom renderers stay decoupled from core's Swift/Kotlin wrapper classes.
   - `MediaDevices.getVideoTrack(trackId)` adopts natively registered tracks (such as live screen-capture tracks from `nitro-ui-webrtc-screen`) into first-class `VideoTrack` HybridObjects ready for `PeerConnection.addTrack()`, `RtpSender.replaceTrack()`, and `<RTCVideoView />`.

2. **NitroUI Main-Thread Safety & Static Hermes Compatibility**
   - NitroUI runs React 19 and JavaScript synchronously on the Main (UI) thread and compiles release builds with **Static Hermes**.
   - O(1) state getters (`connectionState`, `iceConnectionState`, `track.enabled`, `dataChannel.readyState`) read cached values synchronously (via atomics on Android and a lightweight `NSLock` on iOS).
   - Signaling, stats, camera capture, audio-session configuration, async E2EE (`encryptFrameAsync`/`decryptFrameAsync`), and frame snapshots run on dedicated off-main-thread queues/executors (`signaling`, `capture`, `audio`, `render`) and return Nitro `Promise<T>`s.
   - TypeScript layers (`hooks`, `web-compat`, `simulcast`) are strictly typed for Static Hermes AOT compilation.

3. **Pure Upstream Chromium WebRTC Engine (Layer 0)**
   - **iOS:** Built from upstream Chromium **M150** (`https://webrtc.googlesource.com/src`) via [`engine/`](./engine/README.md) with our `NitroFrameCryptorBridge` v2 adapter (`engine/patches/apply-ios-frame-cryptor-hooks.py`), linked as `WebRTC.xcframework` (`150.7871.1`) via SwiftPM.
   - **Android:** Built from upstream Chromium **M150** (`branch-heads/7871`) via [`engine/`](./engine/README.md) with our `NitroFrameCryptorBridge` v2 JNI adapter (`engine/patches/apply-android-frame-cryptor-hooks.py`). `packages/nitro-ui-webrtc/android/build.gradle` downloads and SHA-256-verifies the AAR once into Gradle's cache under a cross-process `FileLock`, honors `--offline` builds, ships `consumer-rules.pro` for R8 release minification, and supports `-PnitroWebRtcMavenCoord=<group:artifact:version>` for enterprise/air-gapped Maven mirrors.

4. **Core + Native View Split (`nitro-ui-webrtc` + `nitro-ui-webrtc-view`)**
   - **`nitro-ui-webrtc`** owns the native WebRTC engine (`nitro-core` + Chromium `WebRTC` only at the native Swift/Kotlin target level, keeping `ArrayBuffer` DataChannels isolated from Swift 6.4's `NitroUIRenderer-Swift.h` C++ header). At the JS package level it depends on and re-exports `nitro-ui-webrtc-view` for single-import convenience, while still letting apps run audio/DataChannel calls without mounting any views.
   - **`nitro-ui-webrtc-view`** subclasses `nitro-ui-renderer`'s native `View` (`NativeRTCVideoView`) and registers via `registerView('RTCVideoView', ...)`. It participates in NitroUI layout, corner radius, clipping, overlays, gestures, and animations.
   - **iOS (`SampleBufferVideoView`):** Enqueues `CMSampleBuffer`s to `AVSampleBufferDisplayLayer` off the main thread for hardware compositor scanout of VideoToolbox NV12 `CVPixelBuffer`s, applies zero-copy `CALayer` rotation transforms instead of rotating pixels on CPU/GPU, shares a single reusable `CIContext`, and supports native `AVPictureInPictureController` PiP and PNG snapshots.
   - **Android (`RTCVideoHostView`):** Uses a **single process-wide shared `EglBase`** (created lazily on first use by `WebRTCEngine`) with selectable `TextureView` (`androidRenderMode="texture"`, default for rounded corners/overlays/scroll views with zero-stall teardown) or `SurfaceView` (`androidRenderMode="surface"`, lowest latency), API 26+ Activity PiP, and PNG frame snapshots.

5. **Binary `ArrayBuffer` DataChannels & Pre-Listener Event Buffering**
   - Binary SCTP payloads pass directly as `ArrayBuffer` (no Base64 encoding; platform buffers are copied across the native boundary).
   - Early ICE candidates, remote tracks, and incoming DataChannel messages are buffered natively until the first listener subscribes, preventing React `useEffect` timing races.

6. **Two-Tier TypeScript DX (`nitro-ui-webrtc` + `nitro-ui-webrtc/web-compat`)**
   - **Primary API (`nitro-ui-webrtc`):** Mobile-native TypeScript API, simulcast/codec helpers (`createSimulcastEncodings`, `prioritizeCodecs` keeping `RTX`/`RED`/`ULPFEC` paired after preferred codecs + FMTP ranking), and React 19 hooks (`useUserMedia` with monotonic request-ID race protection, `usePeerConnectionState` with receiver seeding and ended-track cleanup, `useConnectionStats` with in-flight guard, nominated-pair RTT, and bitrate deltas, `useAudioRoute`, `useAudioLevel`).
   - **W3C Compatibility Shim (`nitro-ui-webrtc/web-compat`):** Pure-TS W3C layer exposing `RTCPeerConnection` (shared `MediaStream` per `streamId`, end-of-candidates handling, current/pending SDP descriptions, `canTrickleIceCandidates`), wrapped `RTCRtpSender` / `RTCRtpReceiver` / `RTCRtpTransceiver` (`maxBitrate` <-> `maxBitrateBps`, `getCapabilities`, `streams` <-> `streamIds`), `MediaStream` (`EventTarget` + `clone()`), `MediaStreamTrack` (`getSettings`, `applyConstraints`, `getCapabilities`, `clone`, `contentHint`), `RTCDataChannel`, W3C constraint normalization in `navigator.mediaDevices`, and `registerWebRTCGlobals()`.

7. **Pluggable Native Extension Points**
   - **Native RTP E2EE (`NitroFrameCryptorBridge` v2):** `RtpSender.setNativeFrameEncryptor(ptr)` and `RtpReceiver.setNativeFrameDecryptor(ptr)` accept an ABI-stable C `NitroFrameCryptorBridge*` pointer (`magic: 'NWC1'`, v2 extending v1 with `retain`/`release` refcounting plus `encryptV2`/`decryptV2` forwarding Chromium's `additional_data` and `csrcs`), gated by `supportsNativeFrameEncryption` / `supportsNativeFrameDecryption`.
   - **Pre-Encode Video Filters:** `NitroWebRTCTrackRegistry.setFrameProcessorForTrackId:block:` (iOS) and `WebRTCEngine.setFrameProcessor(trackId, ...)` (Android) transform camera frames off the UI thread before encoding so both local preview and remote peers see the result.
   - **Companion Packages:**
     - `nitro-ui-webrtc-e2ee`: Hardware-accelerated (ARMv8 AES/PMULL) / constant-time C++20 SFrame AES-256-GCM + HKDF-SHA256 (`KeyProvider`, `FrameCryptor` with sync & async off-UI-thread methods, replay protection, AAD binding, `EncryptedDataChannel`, H.264 Annex-B RTP framing).
     - `nitro-ui-webrtc-processors`: Pre-encode Metal CoreImage with shared `CIContext` (iOS) and OpenGL ES 2.0 with `glFenceSync` + I420 fallback (Android) video filters, plus `AudioProcessor` registry exposing `AudioProcessor.isInPlaceAudioProcessingSupported`.
     - `nitro-ui-webrtc-screen`: End-to-end screen capture (`ScreenCapture` → `MediaDevices.getVideoTrack(status.activeTrackId)` → `pc.addTrack(track)`): iOS ReplayKit in-app capture + Broadcast Extension App Group receiver, and Android zero-boilerplate `activityResultRegistry` + Android 14+ single-use token + synchronized Foreground Service.
