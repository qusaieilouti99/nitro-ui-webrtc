# Pure Upstream Chromium WebRTC Engine Builder (`engine/`)

`nitro-ui-webrtc` ships **100% pure upstream Chromium WebRTC** (`https://webrtc.googlesource.com/src`)—no third-party vendor forks.

Because Google stopped publishing official prebuilt mobile binaries after M80, this directory provides reproducible scripts and a GitHub Actions workflow (`.github/workflows/build-chromium-webrtc.yml`) to compile any upstream Chromium Stable milestone (`branch-heads/<milestone>`) into:

- **iOS:** `WebRTC.xcframework` (device `arm64` + simulator `arm64`/`x64`, distributed via SwiftPM `binaryTarget`)
- **Android:** `libwebrtc.aar` (`arm64-v8a`, `armeabi-v7a`, `x86_64`, distributed via Maven Central / GitHub Releases)

## Optional Extension Patches (`engine/patches/`)

Upstream Chromium's Android SDK (`sdk/android`) already exposes `RtpSender.setFrameEncryptor(FrameEncryptor)` and `RtpReceiver.setFrameDecryptor(FrameDecryptor)` accepting raw C++ pointers.

Upstream Chromium's iOS SDK (`sdk/objc`) keeps those interfaces C++-only. See [`patches/ios-frame-cryptor-hooks.md`](./patches/ios-frame-cryptor-hooks.md) for the minimal ~50-line `sdk/objc` patch enabling identical C++ `FrameEncryptorInterface*` / `FrameDecryptorInterface*` attachment on iOS without leaving upstream Chromium.

## Triggering a New Chromium Milestone Release

1. Find the latest Chromium Stable branch head at <https://chromiumdash.appspot.com/releases>.
2. Run **Actions → Build Chromium WebRTC Engine** with the milestone branch (e.g. `branch-heads/7871` for M150 or newer).
3. Update `Package.swift` (iOS `binaryTarget` URL + checksum) and `android/build.gradle` (AAR version) in `packages/nitro-ui-webrtc/`.
