# Pure Upstream Chromium WebRTC Engine Builder (`engine/`)

`engine/` builds **pure upstream Chromium WebRTC** (`https://webrtc.googlesource.com/src`) into mobile binaries for both iOS and Android with our small `NitroFrameCryptorBridge` adapter (zero vendor forks).

Because Google stopped publishing official prebuilt mobile binaries after M80, this directory provides reproducible scripts and a GitHub Actions workflow (`.github/workflows/build-chromium-webrtc.yml`) to compile any upstream Chromium Stable milestone (`branch-heads/<milestone>`) into:

- **iOS:** `WebRTC.xcframework` (device `arm64` + simulator `arm64`/`x64`, distributed via the lightweight SwiftPM manifest repo [`qusaieilouti99/nitro-ui-webrtc-xcframework`](https://github.com/qusaieilouti99/nitro-ui-webrtc-xcframework) using patch-compatible version ranges `"150.7871.1"..<"150.7872.0"`, built with `enable_dsyms=true` and `BUILD_INFO.txt` recording the exact upstream Chromium commit SHA)
- **Android:** `libwebrtc.aar` (`arm64-v8a`, `armeabi-v7a`, `x86_64`, distributed via GitHub Releases with optional Maven Central / private Maven publishing tooling in `engine/maven/`, bundled consumer `proguard.txt` keeping `org.webrtc.**` and `@org.webrtc.CalledByNative`, plus `BUILD_INFO.txt`)

## Prebuilt Releases (No Local Compilation Required)

App developers and custom E2EE plugin authors **never** need to compile Chromium. We compile upstream Chromium once in GitHub Actions with our ABI-stable `NitroFrameCryptorBridge` adapter and publish the binary to GitHub Releases and our SwiftPM XCFramework repo (with optional Maven Central publishing scripts in `engine/maven/`):

- **iOS M150 with `NitroFrameCryptorBridge` v2 hooks (`webrtc-M150-v2-e2ee`):**
  - Release: <https://github.com/qusaieilouti99/nitro-ui-webrtc/releases/tag/webrtc-M150-v2-e2ee>
  - **iOS SwiftPM Package (`qusaieilouti99/nitro-ui-webrtc-xcframework`, tag `150.7871.2`):**
    ```swift
    .package(
      url: "https://github.com/qusaieilouti99/nitro-ui-webrtc-xcframework.git",
      "150.7871.1"..<"150.7872.0"
    )
    ```
    Backed by:
    ```swift
    .binaryTarget(
      name: "WebRTC",
      url: "https://github.com/qusaieilouti99/nitro-ui-webrtc/releases/download/webrtc-M150-v2-e2ee/WebRTC.xcframework.zip",
      checksum: "376aa83fe7c52dbdc2fe388be2158953af42413b1c531b31b725c9d28e48a9dc"
    )
    ```
- **Android M150 `libwebrtc.aar` with `NitroFrameCryptorBridge` v2 hooks (`webrtc-M150-v2-e2ee`, arm64-v8a / armeabi-v7a / x86_64):**
  - Release: <https://github.com/qusaieilouti99/nitro-ui-webrtc/releases/tag/webrtc-M150-v2-e2ee>
  - URL: `https://github.com/qusaieilouti99/nitro-ui-webrtc/releases/download/webrtc-M150-v2-e2ee/libwebrtc.aar`
  - SHA-256: `d64945f3808d605be29c340cf2ab51826d127d39b7106b20cbf05c2ffdb019e2`
  - Optional Maven repository override: `-PnitroWebRtcMavenCoord=<group:artifact:version>`

## Publishing Android AARs to Maven Central (`engine/maven/`)

Use [`engine/maven/publish-maven-central.sh`](./maven/publish-maven-central.sh) (backed by [`engine/maven/pom.xml.template`](./maven/pom.xml.template)) to package the AAR with its POM, stub `-sources.jar` / `-javadoc.jar`, MD5/SHA1/SHA256/SHA512 checksums, and GPG `.asc` signatures and upload a bundle to Sonatype Central Portal:

```bash
MAVEN_CENTRAL_USERNAME="<portal-token-user>" \
MAVEN_CENTRAL_PASSWORD="<portal-token-password>" \
  ./engine/maven/publish-maven-central.sh 150.7871.1 /path/to/libwebrtc.aar
```

Set `DRY_RUN=1` to build and inspect the bundle locally without uploading, or `PUBLISHING_TYPE=USER_MANAGED` to stage for manual release in the Central Portal UI. Once published, apps and enterprise CI pipelines can resolve the AAR directly from Maven Central via:

```bash
./gradlew assembleRelease -PnitroWebRtcMavenCoord=io.github.qusaieilouti99:nitro-webrtc-android:150.7871.1
```

## Why We Patch Upstream Chromium Once (`engine/patches/`)

Upstream Chromium's C++ core already has `webrtc::FrameEncryptorInterface` and `webrtc::FrameDecryptorInterface`, but:
1. iOS's ObjC wrapper (`sdk/objc/api/peerconnection/RTCRtpSender.{h,mm}`) does not expose them to Swift/ObjC.
2. Implementing them directly in a separate plugin normally forces every plugin author to compile against Chromium's multi-gigabyte C++ header tree.

[`patches/apply-ios-frame-cryptor-hooks.py`](./patches/apply-ios-frame-cryptor-hooks.py) (iOS `RTCRtpSender`/`RTCRtpReceiver`) and [`patches/apply-android-frame-cryptor-hooks.py`](./patches/apply-android-frame-cryptor-hooks.py) (Android JNI `RtpSender`/`RtpReceiver`) add a small adapter that accepts our pure-C `NitroFrameCryptorBridge` struct (magic `0x4E574331` / `'NWC1'`):

- **v1 & v2 backward compatibility:** Supports both v1 (`version == 1`) and v2 (`version >= 2`). When `version >= 2`, Chromium calls `retain(ctx)` in `NitroBridgeFrame{En,De}cryptor`'s constructor and `release(ctx)` in its destructor (preventing use-after-free on JS GC), maps `webrtc::MediaType` explicitly (`AUDIO=0`, `VIDEO=1`, `DATA=2`), and forwards `additional_data` and `csrcs` via `encryptV2`/`decryptV2`.
- **Opaque handle registry:** Core's `RtpSender.setNativeFrameEncryptor` / `RtpReceiver.setNativeFrameDecryptor` never dereference arbitrary JS `Int64` addresses; native plugins register their `NitroFrameCryptorBridge*` via `nitro_webrtc_register_frame_cryptor_bridge` / `nitro_webrtc_unregister_frame_cryptor_bridge` and pass the returned opaque token from JS.
- **Android disposal safety:** `RtpSender.setNitroFrameEncryptorBridge` and `RtpReceiver.setNitroFrameDecryptorBridge` validate `checkRtpSenderExists()` / `checkRtpReceiverExists()` in Java and null-check native pointers in JNI C++ before dereferencing.

Once compiled into the prebuilt engine binary, **any** developer can write a custom E2EE plugin (Signal Protocol, MLS, libsodium, Rust) using a small pure-C header with zero Chromium headers and zero Chromium rebuilds. See [`docs/PLUGINS.md`](../docs/PLUGINS.md).

## Triggering a New Chromium Milestone Release

1. Find the latest Chromium Stable branch head at <https://chromiumdash.appspot.com/releases>.
2. Run **Actions -> Build Chromium WebRTC Engine** with the milestone branch (e.g. `branch-heads/7871` for M150 or newer).
3. Update the `binaryTarget` URL + checksum in [`qusaieilouti99/nitro-ui-webrtc-xcframework`](https://github.com/qusaieilouti99/nitro-ui-webrtc-xcframework) (tagging the matching semver version so `"150.7871.1"..<"150.7872.0"` or the bumped minor range resolves cleanly), publish the Android AAR via `./engine/maven/publish-maven-central.sh`, and update `packages/nitro-ui-webrtc/android/build.gradle`.
