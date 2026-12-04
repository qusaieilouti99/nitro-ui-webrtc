# Pure Upstream Chromium WebRTC Engine Builder (`engine/`)

`engine/` builds **upstream Chromium WebRTC** (`https://webrtc.googlesource.com/src`) into mobile binaries with our small `NitroFrameCryptorBridge` adapter. (Currently iOS already links our prebuilt upstream M150 E2EE binary; Android temporarily links `io.github.webrtc-sdk:android:150.7871.09` until our upstream Android E2EE AAR release is wired into `android/build.gradle`.)

Because Google stopped publishing official prebuilt mobile binaries after M80, this directory provides reproducible scripts and a GitHub Actions workflow (`.github/workflows/build-chromium-webrtc.yml`) to compile any upstream Chromium Stable milestone (`branch-heads/<milestone>`) into:

- **iOS:** `WebRTC.xcframework` (device `arm64` + simulator `arm64`/`x64`, distributed via SwiftPM `binaryTarget`)
- **Android:** `libwebrtc.aar` (`arm64-v8a`, `armeabi-v7a`, `x86_64`, distributed via Maven / GitHub Releases)

## Prebuilt Releases (No Local Compilation Required)

App developers and custom E2EE plugin authors **never** need to compile Chromium. We compile upstream Chromium once in GitHub Actions with our ~60-line ABI-stable `NitroFrameCryptorBridge` adapter and publish the binary to GitHub Releases:

- **iOS M150 with E2EE FrameCryptor Hooks (`webrtc-M150-e2ee`):**
  - Release: <https://github.com/qusaieilouti99/nitro-ui-webrtc/releases/tag/webrtc-M150-e2ee>
  - SwiftPM binaryTarget:
    ```swift
    .binaryTarget(
      name: "WebRTC",
      url: "https://github.com/qusaieilouti99/nitro-ui-webrtc/releases/download/webrtc-M150-e2ee/WebRTC.xcframework.zip",
      checksum: "f70f1954a7bf69ed346e043abd9ab83afbe0cd162f2c68e243bdcfe4f37918ea"
    )
    ```

## Why We Patch Upstream Chromium Once (`engine/patches/`)

Upstream Chromium's C++ core already has `webrtc::FrameEncryptorInterface` and `webrtc::FrameDecryptorInterface`, but:
1. iOS's ObjC wrapper (`sdk/objc/api/peerconnection/RTCRtpSender.{h,mm}`) does not expose them to Swift/ObjC.
2. Implementing them directly in a separate plugin normally forces every plugin author to compile against Chromium's multi-gigabyte C++ header tree.

[`patches/apply-ios-frame-cryptor-hooks.py`](./patches/apply-ios-frame-cryptor-hooks.py) (iOS `RTCRtpSender`/`RTCRtpReceiver`) and [`patches/apply-android-frame-cryptor-hooks.py`](./patches/apply-android-frame-cryptor-hooks.py) (Android JNI `RtpSender`/`RtpReceiver`) add a small adapter that accepts our pure-C `NitroFrameCryptorBridge` struct (magic `0x4E574331` / `'NWC1'`). Once compiled into the prebuilt engine binary, **any** developer can write a custom E2EE plugin (Signal Protocol, MLS, libsodium, Rust) using a small pure-C header with zero Chromium headers and zero Chromium rebuilds. See [`docs/PLUGINS.md`](../docs/PLUGINS.md).

## Triggering a New Chromium Milestone Release

1. Find the latest Chromium Stable branch head at <https://chromiumdash.appspot.com/releases>.
2. Run **Actions -> Build Chromium WebRTC Engine** with the milestone branch (e.g. `branch-heads/7871` for M150 or newer).
3. Update the root [`Package.swift`](../Package.swift) `binaryTarget` URL + checksum (and bump the SwiftPM tag referenced in `packages/*/Package.swift`), and update `packages/nitro-ui-webrtc/android/build.gradle` for Android.
