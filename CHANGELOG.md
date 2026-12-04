# Changelog

All notable changes to `nitro-ui-webrtc` and its companion packages are documented here.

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
