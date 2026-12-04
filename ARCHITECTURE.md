# Architecture (`nitro-ui-webrtc`)

`nitro-ui-webrtc` is a WebRTC library built for **NitroUI** (`nitro-core` v1 + `nitro-ui-renderer`) and **Chromium WebRTC**.

---

## Core Design Principles

1. **Real HybridObject Ownership**
   - `PeerConnection`, `VideoTrack`, `AudioTrack`, `DataChannel`, `RtpSender`, `RtpReceiver`, `RtpTransceiver`, and `NativeRTCVideoView` are Nitro v1 `HybridObject`s with deterministic reference counting and explicit `memorySize` reporting.
   - `<RTCVideoView track={videoTrack} />` takes your `VideoTrack` directly (no `stream.toURL()` indirection). Internally across the core/view package boundary, `RTCVideoView` passes `track.id` to look up the native Chromium track in `NitroWebRTCTrackRegistry` (iOS) or `WebRTCEngine` (Android) so custom renderers stay decoupled from core's Swift/Kotlin wrapper classes.

2. **NitroUI Main-Thread Safety & Static Hermes Compatibility**
   - NitroUI runs React 19 and JavaScript synchronously on the Main (UI) thread and compiles release builds with **Static Hermes**.
   - O(1) state getters (`connectionState`, `iceConnectionState`, `track.enabled`, `dataChannel.readyState`) read cached values synchronously (via atomics on Android and a lightweight `NSLock` on iOS).
   - Signaling, stats, camera capture, audio-session configuration, and frame snapshots run on dedicated off-main-thread queues/executors (`signaling`, `capture`, `audio`, `render`) and return Nitro `Promise<T>`s.
   - TypeScript layers (`hooks`, `web-compat`) are strictly typed for Static Hermes AOT compilation.

3. **Chromium WebRTC Engine (Layer 0)**
   - **iOS:** Built from upstream Chromium **M150** (`https://webrtc.googlesource.com/src`) via [`engine/`](./engine/README.md) with our small `NitroFrameCryptorBridge` adapter (`engine/patches/apply-ios-frame-cryptor-hooks.py`), linked as `WebRTC.xcframework` (`150.7871.1`) via SwiftPM.
   - **Android:** Currently links `io.github.webrtc-sdk:android:150.7871.09` (**M150** community build via Maven); our matching upstream Android E2EE patcher (`engine/patches/apply-android-frame-cryptor-hooks.py`) and GitHub Actions builder live in [`engine/`](./engine/README.md).

4. **Core + Native View Split (`nitro-ui-webrtc` + `nitro-ui-webrtc-view`)**
   - **`nitro-ui-webrtc`** owns the native WebRTC engine (`nitro-core` + Chromium `WebRTC` only at the native Swift/Kotlin target level, keeping `ArrayBuffer` DataChannels isolated from Swift 6.4's `NitroUIRenderer-Swift.h` C++ header). At the JS package level it depends on and re-exports `nitro-ui-webrtc-view` for single-import convenience, while still letting apps run audio/DataChannel calls without mounting any views.
   - **`nitro-ui-webrtc-view`** subclasses `nitro-ui-renderer`'s native `View` (`NativeRTCVideoView`) and registers via `registerView('RTCVideoView', ...)`. It participates in NitroUI layout, corner radius, clipping, overlays, gestures, and animations.
   - **iOS (`SampleBufferVideoView`):** Uses `AVSampleBufferDisplayLayer` for hardware compositor scanout of VideoToolbox NV12 `CVPixelBuffer`s, Metal upright rotation / I420->NV12 conversion, native `AVPictureInPictureController` PiP, and PNG frame snapshots.
   - **Android (`RTCVideoHostView`):** Uses a **single process-wide shared `EglBase`** (created lazily on first use by `WebRTCEngine`) with selectable `TextureView` (`androidRenderMode="texture"`, default for rounded corners/overlays/scroll views) or `SurfaceView` (`androidRenderMode="surface"`, lowest latency), API 26+ Activity PiP, and PNG frame snapshots.

5. **Binary `ArrayBuffer` DataChannels & Pre-Listener Event Buffering**
   - Binary SCTP payloads pass directly as `ArrayBuffer` (no Base64 encoding; platform buffers are copied across the native boundary).
   - Early ICE candidates, remote tracks, and incoming DataChannel messages are buffered natively until the first listener subscribes, preventing React `useEffect` timing races.

6. **Two-Tier TypeScript DX (`nitro-ui-webrtc` + `nitro-ui-webrtc/web-compat`)**
   - **Primary API (`nitro-ui-webrtc`):** Mobile-native TypeScript API + React 19 hooks (`useUserMedia`, `usePeerConnectionState`, `useAudioRoute`, `useAudioLevel`, `useConnectionStats`).
   - **W3C Compatibility Shim (`nitro-ui-webrtc/web-compat`):** Pure-TS subset exposing `RTCPeerConnection`, `MediaStream`, `RTCDataChannel`, `navigator.mediaDevices`, and `registerWebRTCGlobals()` for simple Web-first integrations.

7. **Pluggable Native Extension Points**
   - **Native RTP E2EE:** `RtpSender.setNativeFrameEncryptor(ptr)` and `RtpReceiver.setNativeFrameDecryptor(ptr)` accept an ABI-stable C `NitroFrameCryptorBridge*` pointer (`magic: 'NWC1'`), gated by `supportsNativeFrameEncryption` / `supportsNativeFrameDecryption` (active out of the box on iOS M150 E2EE; returns `false` on the current Android Maven AAR until our custom Android E2EE AAR is linked).
   - **Pre-Encode Video Filters:** `NitroWebRTCTrackRegistry.setFrameProcessorForTrackId:block:` (iOS) and `WebRTCEngine.setFrameProcessor(trackId, ...)` (Android) transform camera frames off the UI thread before encoding so both local preview and remote peers see the result.
   - **Companion Packages:**
     - `nitro-ui-webrtc-e2ee`: Shared C++20 SFrame-inspired AES-256-GCM + HKDF-SHA256 (`KeyProvider`, `FrameCryptor`, `EncryptedDataChannel`, H.264 Annex-B RTP framing).
     - `nitro-ui-webrtc-processors`: Pre-encode Metal CoreImage (iOS) and OpenGL ES 2.0 + I420 fallback (Android) video filters, plus `AudioProcessor` registry (no-op on outbound audio today).
     - `nitro-ui-webrtc-screen`: iOS ReplayKit (in-app capture + Broadcast Extension template) and Android `MediaProjection` (`ScreenCapturerAndroid`, preview-only from JS today).
