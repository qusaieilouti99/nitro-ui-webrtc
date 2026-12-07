# The engine

`nitro-ui-webrtc` runs on a prebuilt Chromium WebRTC binary. You do not compile it. This page explains where that binary comes from, how it is pinned and verified, and what to do when your build machines cannot reach GitHub.

The binaries are built and published from a separate repository:

**[qusaieilouti99/nitro-ui-webrtc-xcframework](https://github.com/qusaieilouti99/nitro-ui-webrtc-xcframework)**

Keeping them there means installing the library never clones build scripts or large files, and this repository never contains a binary.

## What is pinned today

| | |
| --- | --- |
| Engine release | `159.8154.1` |
| Chromium milestone | M159 |
| Chromium branch | `branch-heads/8154` |
| iOS artifact | `WebRTC.xcframework.zip`, with `WebRTC.dSYMs.zip` for symbolication |
| Android artifact | `libwebrtc.aar`, with `arm64-v8a`, `armeabi-v7a` and `x86_64` |

Release versions read `<milestone>.<branch>.<patch>`. So `159.8154.1` is milestone 159, branch 8154, patch 1.

Each release also carries a `.sha256` file per artifact, the exact Chromium commit, and `BUILD_INFO_IOS.txt` and `BUILD_INFO_ANDROID.txt` describing how it was built.

### Read the pin from the source

The two files below are the source of truth. This page can go stale. They cannot.

```bash
# iOS: the pinned version of the XCFramework package
grep -n "nitro-ui-webrtc-xcframework" packages/nitro-ui-webrtc/Package.swift

# Android: the exact version and the SHA-256 the download must match
grep -n "nitroWebRtcVersion =\|nitroWebRtcSha256 =" packages/nitro-ui-webrtc/android/build.gradle
```

For the current pin they say:

```swift
.package(
  url: "https://github.com/qusaieilouti99/nitro-ui-webrtc-xcframework.git",
  exact: "159.8154.1"
)
```

```groovy
def nitroWebRtcVersion = "159.8154.1"
def nitroWebRtcSha256 = "f95114b35e7a5d6ebe3f3e7e2845a69c55ad6dda0770ad892208fa93bbf97e2f"
```

At runtime, `WebRTCDebug.getStats().chromiumMilestone` returns `"M159"`.

## How your build gets it

### iOS

The core package declares the engine repository as a SwiftPM dependency. Xcode resolves it like any other package. The engine repository's own `Package.swift` declares the XCFramework as a binary target with a checksum, so SwiftPM refuses a download that does not match.

Both platforms pin the exact same engine release version (verified in CI). Moving to a new patch or milestone is always an explicit change in this repository.

Only the core links the engine. The other packages build against `NitroWebRTCSPI`, which has no Chromium types in it.

### Android

The core's `build.gradle` handles the AAR itself:

1. On the first build it downloads `libwebrtc.aar` from the engine release into `<gradle user home>/caches/nitro-ui-webrtc/`.
2. It computes the SHA-256 and stops the build if it does not match `nitroWebRtcSha256`.
3. It unpacks the classes and native libraries and exposes them to your app.

Later builds reuse the cache and do not touch the network. Concurrent builds are safe, because the cache is guarded by a file lock.

The R8 and ProGuard keep rules the engine needs ship with the core package and are merged into your app automatically.

## Builds without access to GitHub

### Android: use your own Maven repository

Host the AAR in a Maven repository you control and pass its coordinate:

```bash
./gradlew assembleRelease -PnitroWebRtcMavenCoord=com.yourcompany:libwebrtc:159.8154.1
```

Or set it once in `gradle.properties`:

```properties
nitroWebRtcMavenCoord=com.yourcompany:libwebrtc:159.8154.1
```

With this property set, the download step is skipped and Gradle resolves the engine like any other dependency. The engine repository includes the tooling used to package the AAR as a Maven artifact, in its `maven/` directory.

When you mirror the AAR, verify it against the `.sha256` file from the engine release yourself. The built-in check only applies to the built-in download.

### Android: seed the cache

Gradle's `--offline` mode works as long as the cache is already populated. Run one online build on a machine with the same Gradle user home, or copy `caches/nitro-ui-webrtc/` into place. If the cache is missing in offline mode, the build stops with a message that names the file it expected.

### iOS

The engine is a normal SwiftPM dependency, so SwiftPM's dependency mirroring applies. Mirror the engine repository and the release asset its `Package.swift` points to.

## What is different from upstream Chromium

Very little, on purpose.

The engine is built from the upstream release branch. The media pipeline, ICE, DTLS, SRTP, SCTP and every codec are exactly what Chromium ships. Three small scripts in the engine repository add entry points to the platform SDK wrappers only: `patches/apply-ios-bridge-hooks.py`, `patches/apply-android-bridge-hooks.py` and `patches/apply-audio-bridge-hooks.py`.

| Hook | Lets native code outside the engine | In engine release |
| --- | --- | --- |
| Frame cryptor bridge (`NWC1`) | Supply a frame encryptor and decryptor for a sender or receiver | `159.8154.1` and newer |
| Encoded frame transformer bridge (`NWT1`) | Supply a transformer that sees each encoded frame with its codec metadata | `159.8154.1` and newer |
| Audio processing bridge (`NWA1`) | Process captured audio after echo cancellation, and observe capture and playout | `159.8154.2` and newer |

All three bridges are plain C structs with a magic number and a version. No C++ type crosses the boundary. That is what allows the encryption and noise suppression packages to be compiled separately, with their own toolchains, and still plug into the engine. The struct layouts are in [`packages/nitro-ui-webrtc/spi/c/include/NitroWebRTCSPI`](../packages/nitro-ui-webrtc/spi/c/include/NitroWebRTCSPI), and the [plugin guide](../docs/PLUGINS.md) explains how to implement one.

The patches only add code. If you build against an engine without them, calls still work. Each sender and receiver reports `supportsNativeFrameEncryption: false`, and `AudioSession.isNativeAudioProcessingSupported()` returns `false`.

### The audio hook is not in the pinned engine yet

The audio bridge is the newest hook. It ships in engine release `159.8154.2`, and this repository pins `159.8154.1`. Until the pin moves, the audio bridge and the noise suppression package built on it report themselves as unsupported at runtime.

The hook installs two small processing steps on the audio processing module when the engine starts: one after capture processing, which calls the bridge to change the microphone signal, and one on the playout path, which lets the bridge observe what is played. With no bridge attached, both return after one atomic check. A copy of the patch script is kept here for review, in [`patches/apply-audio-bridge-hooks.py`](./patches/apply-audio-bridge-hooks.py). The engine repository's copy is the one that builds the binary.

### Symbol isolation on iOS

Chromium's WebRTC statically contains BoringSSL, Abseil and libyuv. If the framework exported those symbols, they could collide with another copy of the same library in your app.

The iOS build exports the Objective-C SDK symbols and nothing else. It keeps `rtc_enable_objc_symbol_export=true` and leaves `rtc_enable_symbol_export` off, so the C and C++ symbols inside the framework stay hidden. This is also why plugins cannot reach into the engine directly and go through the bridges above.

## How it stays current

The engine repository has two workflows:

- **Sync.** On the 1st and 15th of each month it asks ChromiumDash for the current Stable release. If that is newer than the latest engine release, it starts a build.
- **Build and release.** It builds iOS and Android in parallel from the same Chromium branch head, applies the bridge hooks, and publishes one release with both artifacts, their checksums and the build info.

A new engine release does not change what you get. This repository moves to it in a deliberate change: update the two pins, run the on-device test suite on both platforms, and publish a new version of `nitro-ui-webrtc`. The steps are in [CONTRIBUTING.md](../CONTRIBUTING.md#updating-the-engine).

## Building the engine yourself

You should not need to. If you want to audit the binary or carry your own change, the engine repository has the scripts CI uses:

```bash
git clone https://github.com/qusaieilouti99/nitro-ui-webrtc-xcframework.git
cd nitro-ui-webrtc-xcframework

./scripts/build-ios.sh branch-heads/8154 ./out/ios
```

`scripts/build-android.sh` does the same for the AAR. A Chromium checkout is large and a full build takes a long time, so expect to give it disk space and patience.

To use your own build on Android, publish the AAR to a Maven repository and set `nitroWebRtcMavenCoord` as above.
