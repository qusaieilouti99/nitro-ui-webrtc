# Architecture — `nitro-ui-webrtc`

`nitro-ui-webrtc` is a ground-up WebRTC library engineered specifically for **NitroUI** (`nitro-core` v1 + `nitro-ui-renderer`) and **upstream Chromium WebRTC**—avoiding every architectural bottleneck of legacy React Native WebRTC wrappers.

---

## Core Design Principles

1. **Zero String Registries, Real HybridObject Ownership**
   - `PeerConnection`, `VideoTrack`, `AudioTrack`, `DataChannel`, `RtpSender`, `RtpReceiver`, `RtpTransceiver`, and `NativeRTCVideoView` are real Nitro v1 `HybridObject`s with deterministic reference counting and explicit `memorySize` reporting.
   - `<RTCVideoView track={videoTrack} />` passes the live native `VideoTrack` object pointer directly—never `stream.toURL()`.

2. **NitroUI Main-Thread Safety & Static Hermes Compatibility**
   - NitroUI runs React and JavaScript synchronously on the Main (UI) thread and compiles release builds with **Static Hermes**.
   - All O(1) state getters (`connectionState`, `iceConnectionState`, `track.enabled`, `dataChannel.readyState`) read atomic/cached values synchronously without locks or IPC hops.
   - Every signaling, stats, camera, audio-session, and snapshot operation runs on dedicated off-main-thread queues/executors (`signaling`, `capture`, `audio`, `render`) and returns a Nitro `Promise<T>`.
   - All TypeScript layers (`hooks`, `web-compat`) are strictly typed and monomorphic for Static Hermes AOT compilation.

3. **Pure Upstream Chromium WebRTC Engine (Layer 0)**
   - Built directly from `https://webrtc.googlesource.com/src`—no vendor forks.
   - Decoupled from the Nitro binding layer via prebuilt SwiftPM `WebRTC.xcframework` (iOS, M158) and Maven `libwebrtc.aar` (Android, M150), plus our reproducible GitHub Actions builder (`engine/` + `.github/workflows/build-chromium-webrtc.yml`).

4. **Modular Core + View Split (`nitro-ui-webrtc` + `nitro-ui-webrtc-view`)**
   - **`nitro-ui-webrtc`** has **zero UI dependency** (`nitro-core` + Chromium `WebRTC` only), making it ideal for headless Voice AI and background VoIP while keeping full zero-copy `ArrayBuffer` DataChannels cleanly isolated from Swift 6.4's `NitroUIRenderer-Swift.h` C++ header.
   - **`nitro-ui-webrtc-view`** subclasses `nitro-ui-renderer`'s native `View` (`NativeRTCVideoView`) and registers via `registerView('RTCVideoView', ...)`, re-exported from `nitro-ui-webrtc` so callers still use a single import (`import { PeerConnection, RTCVideoView } from 'nitro-ui-webrtc'`). It natively participates in synchronous layout (Lynx Starlight / Yoga), rounded corners, clipping, gestures, spring animations, and `<SharedElement>` transitions.
   - **iOS (`SampleBufferVideoView`):** Uses `AVSampleBufferDisplayLayer` directly for hardware compositor scanout of VideoToolbox NV12 `CVPixelBuffer`s, automatic I420→NV12 conversion for VP8/VP9/AV1, and native `AVPictureInPictureController` Picture-in-Picture.
   - **Android (`RTCVideoHostView`):** Uses a **single process-wide shared `EglBase`** (initialized via `NitroActivityInitializer`) with selectable `TextureView` (`androidRenderMode="texture"`, default—clean rounded corners, opacity, scroll views) or `SurfaceView` (`androidRenderMode="surface"`, minimum latency).

5. **Zero-Copy Binary DataChannels & Pre-Listener Event Buffering**
   - Binary SCTP payloads move directly between JS `ArrayBuffer` and Chromium's `RTCDataBuffer` / `ByteBuffer` with zero Base64 encoding.
   - Early ICE candidates, remote tracks, and incoming DataChannel messages are buffered natively until the first listener subscribes—eliminating React `useEffect` race conditions.

6. **Two-Tier TypeScript DX (`nitro-ui-webrtc` + `nitro-ui-webrtc/web-compat`)**
   - **Primary API (`nitro-ui-webrtc`):** Modern, mobile-native TypeScript API + React 19 hooks (`useUserMedia`, `usePeerConnectionState`, `useAudioRoute`, `useAudioLevel`, `useConnectionStats`).
   - **W3C Compatibility Shim (`nitro-ui-webrtc/web-compat`):** Pure-TS adapter exposing `RTCPeerConnection`, `MediaStream`, `RTCDataChannel`, `navigator.mediaDevices`, and `registerWebRTCGlobals()` so OpenAI Realtime, Gemini Live, `mediasoup-client`, Cloudflare Calls, LiveKit JS, and PeerJS run natively on NitroUI.

7. **Built-In Extension Points for Shared C++ E2EE & Native Frame Processors**
   - `RtpSender.setNativeFrameEncryptor(ptr)` and `RtpReceiver.setNativeFrameDecryptor(ptr)` are wired from Day 1 (natively on Android `sdk/android`, and via `engine/patches/ios-frame-cryptor-hooks.md` on custom Chromium iOS builds).
   - Pre-encode camera frame processor hooks (`NitroWebRTCTrackRegistry.setFrameProcessorForTrackId:block:` on iOS, `WebRTCEngine.setFrameProcessor(trackId, ...)` on Android) allow zero-JS-thread native filters to transform frames before encoding so both local preview and remote WebRTC peers receive processed video.
   - Modular sibling packages plug cleanly into these hooks without bloating Core:
     - `nitro-ui-webrtc-e2ee` — Shared C++20 SFrame / NIST AES-256-GCM + RFC 5869 HKDF-SHA256 `KeyProvider`, `FrameCryptor`, and live-toggleable `EncryptedDataChannel`.
     - `nitro-ui-webrtc-processors` — Platform pre-encode video processors (Metal CoreImage + NV12 `CVPixelBufferPool` on iOS, direct I420/YUV filters on Android).
     - `nitro-ui-webrtc-screen` — iOS ReplayKit (in-app & Broadcast Upload Extension picker) + Android `MediaProjection` (`ScreenCapturerAndroid`).
