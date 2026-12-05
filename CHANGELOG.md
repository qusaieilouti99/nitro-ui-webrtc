# Changelog

All notable changes to `nitro-ui-webrtc` and its companion packages are documented here.

## [Unreleased]

### Security & Cryptography (`nitro-ui-webrtc-e2ee` & `engine/`)
- **Hardware-accelerated & constant-time SFrame AES-256-GCM:** Pre-expanded AES-256 round keys and GHASH subkey `H` cached inside `DerivedKeyMaterial`, ARMv8 Cryptography Extensions fast path (`vaeseq_u8`/`vaesmcq_u8` 4-way CTR + `vmull_p64` GHASH on Apple `arm64` and runtime-detected on Android `arm64-v8a`), and 100% constant-time zero-lookup bitsliced AES-256 + branchless masked GHASH portable fallback.
- **Zeroization, Nonce Safety, Replay Protection & AAD Binding:** Added `secureZero` wiping across key destructors and temporaries, CSPRNG 20-bit session prefix + unified atomic counter allocation (fixing `encryptFrame`/`encryptRawPacket` off-by-one reuse and `sharedKeyMode` collisions), 128-bit sliding replay window, monotonic ratchet generation with 2-epoch grace period and burst-failure DoS cooldown, and GCM AAD binding of `mediaType` + cleartext H.264 SPS/PPS (removing cleartext SEI/AUD and preventing H.265/VP8/VP9/AV1 corruption).
- **Pointer Safety & Async E2EE:** Upgraded `NitroFrameCryptorBridge` to backward-compatible v2 (`retain`/`release` ref-counted `CryptorCore` + `additional_data`/`csrcs`), added Android JNI null/existence checks, replaced `WeakMap` retention in `MediaFrameCryptor` with stable strong retention, added `FrameCryptor.encryptFrameAsync`/`decryptFrameAsync` + `EncryptedDataChannel.sendTextAsync`, fixed `EncryptedDataChannel` plaintext downgrade (`verified: false` when E2EE is ON) and UTF-16 surrogate pair / emoji handling.
- **C++20 Crypto Test Suite:** Added NIST SP 800-38D (TC13–16), RFC 5869 (TC1–3), SFrame/AAD/ratchet/zeroization C++ tests running under ASan+UBSan in CI.

### Fixed — Core Native, Performance, Memory & R8 (`nitro-ui-webrtc`, `view`, `processors`, `screen`)
- **Android R8 & Build Hardening:** Added `consumer-rules.pro` keeping `org.webrtc.**`, `@org.webrtc.CalledByNative`, and `setNitroFrame{En,De}cryptorBridge`; added `FileChannel.lock()` cache synchronization, `--offline` support, fast `.ready` SHA skip, safe HTTP redirects, `api(...)` visibility, and optional `-PnitroWebRtcMavenCoord` override.
- **Permanent Native Leak Fixes:** Added Android `dispose()` and `WeakReference` observer proxies on `HybridPeerConnection` (`close` + `dispose`), `HybridDataChannel`, `HybridNativeRTCVideoView` (detaching sink, tearing down renderer, decrementing `activeVideoViews`), `HybridVideoTrack`, `HybridAudioTrack`, and `GlVideoFilterRenderer.release()` (fixing ~50 MB 1080p VRAM leak).
- **iOS ABI & Crash Fixes:** Fixed `NitroWebRTCTrackRegistry.adjustVideoViews:` `NSNumber` ABI mismatch, `WebRTCConverters.applySendParameters` duplicate-RID `fatalError`, `SampleBufferVideoView` `lazy var ciContext` data race, and Android stock-Chromium `FrameEncryptor` vtable crash fallback.
- **Main-Thread Safety & Video Pipeline:** Async `WebRTCEngine` warm-up; cached immutable/observer properties and `CameraCharacteristics`; zero-copy `sendBinary` (`copyIfNeeded: false` / `getBuffer(false)`); iOS off-main `AVSampleBufferDisplayLayer` enqueue + `requiresFlushToResumeDecoding` + zero-copy `CATransform3D` rotation when PiP is off + pooled NV12 `vImageConvert_PlanarToChunky8`; Android zero-stall `onSurfaceTextureDestroyed`, `VideoFit.CONTAIN` letterboxing, `glFenceSync`+`glFlush()` GPU filters (no `glFinish()` stall or CPU I420 fallback cliff).
- **End-to-End `ScreenCapture`:** Added `MediaDevices.getVideoTrack(trackId)` to attach captured screen tracks to `PeerConnection`; iOS now reuses `WebRTCEngine.shared.factory`, honors width/height/fps/orientation, and includes the host-side Broadcast Extension App Group Unix socket receiver; Android now uses zero-boilerplate `activityResultRegistry`, single-use Android 14+ tokens, synchronized foreground service startup, `stopService` teardown, and API 34+ resize handling.
- **AudioSession, AudioProcessor & Metering:** Implemented Android `AudioFocusRequest`, `allowBluetooth`, BLE Audio (`TYPE_BLE_HEADSET`), `OnCommunicationDeviceChangedListener`, Telecom `manualAudioSession` guard, and real PCM16 RMS metering in `useAudioLevel`; added iOS interruption/media-reset handling, `.notifyOthersOnDeactivation`, and `.defaultToSpeaker` vs earpiece fix; added honest `AudioProcessor.isInPlaceAudioProcessingSupported` flag + per-channel DSP state.
- **`web-compat`, Hooks & CI:** Populated native `streamIds` on iOS & Android; shared `MediaStream` per `streamId`; added wrapped `RTCRtpSender`/`RTCRtpReceiver`/`RTCRtpTransceiver` (`maxBitrate`, `getCapabilities`, `streams`), `MediaStreamTrack.getSettings()`/`clone()`, W3C `getUserMedia` constraints, `{ once: true }` in `EventTarget`, and `RTCDataChannel.close()` event fix; hardened all hooks, CI (`assembleRelease` + C++ ASan/UBSan), and release workflows (removed `--clobber` overwrites, bundled dSYMs & `proguard.txt`).

## [1.0.0] - 2026-12-05

### Added
- **`nitro-ui-webrtc` (Headless Core):**
  - 11 Nitro v1 `HybridObject` specs (`PeerConnection`, `MediaDevices`, `AudioSession`, `MediaStreamTrack`, `VideoTrack`, `AudioTrack`, `DataChannel`, `RtpSender`, `RtpReceiver`, `RtpTransceiver`, `WebRTCDebug`) backed by Chromium M150 WebRTC (prebuilt upstream iOS M150 E2EE XCFramework, Android M150 AAR).
  - Binary `ArrayBuffer` DataChannels (no Base64) with separate text/binary listeners and pre-listener event buffering.
  - Simulcast & SVC helpers (`createSimulcastEncodings`, `prioritizeCodecs`) and `RtpTransceiver.setCodecPreferences()` / `getCapabilities()`.
  - CallKit & Android Telecom safe `AudioSession` (`manualAudioSession: true` handoff to Chromium's `RTCAudioSession` on iOS and `AudioManager` on Android).
  - React 19 hooks (`useUserMedia`, `usePeerConnectionState`, `useConnectionStats`, `useAudioRoute`, `useAudioLevel`).
  - W3C `web-compat` shim (`nitro-ui-webrtc/web-compat` + `registerWebRTCGlobals()`).
  - Native plugin extension registries for pre-encode video frames, PCM16 audio DSP, custom video renderers, and native RTP E2EE frame cryptors.
- **`nitro-ui-webrtc-view`:**
  - Native NitroUI `<RTCVideoView />` with iOS `AVSampleBufferDisplayLayer`, Metal upright frame-rotation normalization, Picture-in-Picture (`startPiP` / `stopPiP`), and PNG frame snapshots (`captureFrameToFile`).
  - Android single shared `EglBase` with selectable `TextureView` and `SurfaceView` modes.
- **`nitro-ui-webrtc-e2ee`:**
  - Single zero-dependency C++20 implementation of SFrame framing, NIST AES-256-GCM, and RFC 5869 HKDF-SHA256 automatic key ratcheting (`KeyProvider`, `FrameCryptor`).
  - `EncryptedDataChannel` high-level wrapper with live mid-call `enabled` toggling and wire hex inspection.
  - ABI-stable pure-C `NitroFrameCryptorBridge` (`NWC1`) for zero-header-coupling RTP packet encryption.
- **`nitro-ui-webrtc-processors`:**
  - Pre-encode real-time GPU video filters (`blur`, `noir`, `sepia`, `pixelate`, `vivid`, `invert`) via Metal CoreImage + NV12 `CVPixelBufferPool` on iOS and OpenGL ES 2.0 unified shaders + 6-slot FBO pool on Android.
  - Off-UI-thread PCM16 `AudioProcessor` DSP filters (`noise-gate`, `high-pass`, `voice-clarity`, `gain-boost`, `robot`).
- **`nitro-ui-webrtc-screen`:**
  - Native iOS ReplayKit capture + Broadcast Upload Extension template (`SampleHandler.swift`).
  - Android `MediaProjection` + Android 14+ compliant `ScreenCaptureForegroundService`.
- **Chromium Engine Builder & CI:**
  - Pure upstream Chromium WebRTC build scripts (`engine/scripts/build-ios.sh`, `build-android.sh`), idempotent iOS `sdk/objc` FrameCryptor patcher (`engine/patches/apply-ios-frame-cryptor-hooks.py`), GitHub Actions CI + Release workflows, and plugin authoring guide (`docs/PLUGINS.md`).
