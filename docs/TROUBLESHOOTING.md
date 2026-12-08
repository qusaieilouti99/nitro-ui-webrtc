# Troubleshooting

Find your symptom below. Each entry says what is happening and what to change.

- [First, look at the numbers](#first-look-at-the-numbers)
- [iOS Simulator](#ios-simulator)
- [iOS builds](#ios-builds)
- [Android builds](#android-builds)
- [Camera and microphone](#camera-and-microphone)
- [Video does not show](#video-does-not-show)
- [Audio](#audio)
- [The call does not connect](#the-call-does-not-connect)
- [Picture-in-Picture](#picture-in-picture)
- [Screen sharing on iOS](#screen-sharing-on-ios)
- [Screen sharing on Android](#screen-sharing-on-android)
- [Screen audio](#screen-audio)
- [End-to-end encryption](#end-to-end-encryption)
- [Video effects](#video-effects)
- [Noise suppression](#noise-suppression)
- [Leaks](#leaks)

## First, look at the numbers

Two calls answer most questions before you open a debugger.

```ts
import { WebRTCDebug } from 'nitro-ui-webrtc'

console.log(WebRTCDebug.getStats())
// {
//   chromiumMilestone: 'M159',
//   platformEngine: 'Chromium WebRTC (iOS)',
//   supportsNativeFrameEncryption: true,
//   activePeerConnections: 1,
//   activeVideoTracks: 2,
//   activeAudioTracks: 2,
//   activeDataChannels: 1,
//   activeVideoViews: 2,
// }
```

If this call throws, the native module is not linked. Run `bun run nitro-ui prepare` and rebuild the app.

```ts
console.log(pc.connectionState, pc.iceConnectionState, pc.signalingState)
```

These are cached reads and are safe to log anywhere.

The example app's **Diagnostics** screen runs a full loopback check and lists what the device supports. If it passes there and fails in your app, the difference is in your app's setup.

## iOS Simulator

### The camera preview is empty

The simulator has no camera. `getUserMedia()` still resolves with a live video track so the rest of your code runs, but the track carries no frames. `onFirstFrameRendered` never fires.

Use a real device for anything that involves video capture. Everything else works in the simulator: peer connections, DataChannels, encryption, and receiving video that another device sends.

### Audio routes look wrong

The simulator plays and records through your Mac. Speaker, earpiece and Bluetooth selection do not behave as they do on a phone. Test `AudioSession.selectRoute()` and `useAudioRoute()` on a device.

### Screen sharing

ReplayKit is limited in the simulator. Check `ScreenCapture.isSupported()`, and test screen capture on a device.

## iOS builds

### `package ... is using Swift tools version 6.4.0 but the installed version is ...`

The packages are built with Swift 6.4, which NitroUI `0.3.0` requires. Install an Xcode that ships Swift 6.4 or newer and select it:

```bash
xcode-select -p
swift --version
```

### The first build spends a long time resolving packages

Xcode is downloading the Chromium XCFramework. It happens once per version and is cached afterwards.

### Package resolution fails, or the checksum does not match

The engine is fetched from GitHub. Check that the build machine can reach `github.com`. If a download was interrupted, clear the cache in Xcode with **File → Packages → Reset Package Caches**. For build machines with no internet access, see [Builds without access to GitHub](../engine/README.md#builds-without-access-to-github).

### `No such module 'NitroWebRTCSPI'`, or a native module is missing at runtime

The package was installed but not linked. Run this after adding or removing any `nitro-ui-webrtc` package, then rebuild:

```bash
bun run nitro-ui prepare
```

### Duplicate symbols from another library that bundles WebRTC

Only one copy of WebRTC can be linked into an app. If another dependency ships its own `WebRTC.framework`, remove one of them. The engine used here hides its internal C and C++ symbols, so libraries that bundle BoringSSL or Abseil by themselves do not conflict.

## Android builds

### The build fails while downloading `libwebrtc.aar`

The core downloads the engine on the first build and verifies its SHA-256.

| Message mentions | Cause | Fix |
| --- | --- | --- |
| Offline mode and a missing cached AAR | Gradle ran with `--offline` before the cache was filled | Build once online, or set `nitroWebRtcMavenCoord` |
| `SHA-256 mismatch` | The download was corrupted or replaced | Delete `~/.gradle/caches/nitro-ui-webrtc` and build again |
| A network error | The machine cannot reach GitHub Releases | Host the AAR yourself and set `nitroWebRtcMavenCoord` |

Details are in [Builds without access to GitHub](../engine/README.md#builds-without-access-to-github).

### It works in debug and crashes in release

That pattern points at code shrinking. Typical signs are `ClassNotFoundException` or `NoSuchMethodError` for `org.webrtc` classes, or `UnsatisfiedLinkError`.

The keep rules the engine needs ship inside `nitro-ui-webrtc` as consumer rules, and the Android Gradle plugin applies them to your app automatically. You do not need to copy them. Check for these instead:

- A stale build. Run `./gradlew clean` and rebuild.
- An aggressive rule of your own, such as a broad `-assumenosideeffects` or repackaging rule, that overrides the keep rules.
- A build setup that ignores consumer rules from dependencies.

If you have to add rules by hand, this is the core of what the shipped file keeps:

```proguard
-keep class org.webrtc.** { *; }
-keep interface org.webrtc.** { *; }
-keep class org.jni_zero.** { *; }
-keep class J.N { *; }
-keep class com.margelo.nitro.webrtc.** { *; }
-keepclassmembers class * {
  @org.webrtc.CalledByNative <methods>;
  @org.jni_zero.CalledByNative <methods>;
}
```

The full file is [`consumer-rules.pro`](../packages/nitro-ui-webrtc/android/consumer-rules.pro). CI builds the example app in release mode with R8 on every change.

### The E2EE package fails to link, with undefined mbedTLS symbols

`nitro-ui-webrtc-e2ee` uses the mbedTLS that `nitro-networking` builds. Make sure `nitro-networking` is installed in your app, then run `bun run nitro-ui prepare` again. Apps created with the NitroUI CLI already have it.

## Camera and microphone

### `PERMISSION_DENIED: ...`

`getUserMedia()` does not show the permission prompt. Ask first:

```ts
const permissions = await MediaDevices.requestPermissions(true, true)
```

Each value is `'granted'`, `'denied'`, `'not-determined'` or `'restricted'`. Once a user has denied access, the system will not ask again. Send them to the Settings app.

On iOS, a missing `NSCameraUsageDescription` or `NSMicrophoneUsageDescription` in `Info.plist` makes the system terminate the app when you ask. On Android, a permission that is not declared in the manifest can never be granted.

The `useUserMedia` hook requests permissions for you.

### `HARDWARE_UNAVAILABLE: ...`

| Message | Meaning |
| --- | --- |
| `No camera device found.` | The device or emulator has no usable camera |
| `Failed to open camera ...` | The camera could not be opened, usually because something else is using it |
| `No supported capture format found.` | The camera offers no format the engine can capture |

Call `MediaDevices.enumerateDevices()` to see what the device offers.

### `getUserMedia() requires at least audio or video to be enabled.`

Pass `enableAudio: true`, `enableVideo: true`, or both.

### The camera light stays on after the call

A local track captures until you call `stop()` on it. Closing the peer connection is not enough.

```ts
videoTrack.stop()
audioTrack.stop()
```

## Video does not show

Work through these in order.

1. **Is there a track?** `track` is `undefined` until `getUserMedia()` resolves or the track event fires.
2. **Does the view have a size?** A view with no `layout` size is zero by zero. Give it `flex: 1` or a width and height.
3. **Is the track enabled and live?** Check `track.enabled` and `track.readyState`.
4. **Local preview on the simulator?** See [iOS Simulator](#ios-simulator).
5. **Remote video?** Check `pc.connectionState`. If it is not `'connected'`, the problem is the connection, not the view. See [The call does not connect](#the-call-does-not-connect).
6. **Connected but still black?** Read `useConnectionStats(pc).receiveBitrateKbps`. If it is zero, the other side is not sending. If it is not zero and you use end-to-end encryption, see [End-to-end encryption](#end-to-end-encryption).

### The video is rotated or stretched

Use `onVideoSizeChanged` to read the real size and rotation of the stream, and `objectFit` to choose between filling (`'cover'`) and fitting (`'contain'`). Do not assume the remote video has the aspect ratio you sent.

### The front camera preview is not mirrored

Mirroring is not automatic. Pass `mirror` for a front camera preview. It affects only how the view draws, never what is sent.

### On Android, video ignores rounded corners or draws above other views

That is `androidRenderMode="surface"`. A surface is composited separately from the view tree. Use the default `'texture'` mode when the video needs to be clipped, animated, faded or placed in a scroll view.

## Audio

### No sound, or sound from the wrong speaker

Configure and activate the audio session before the call:

```ts
await AudioSession.configure({ mode: 'video-chat', defaultToSpeaker: true, allowBluetooth: true })
await AudioSession.setActive(true)
```

Then check what the system offers and choose:

```ts
console.log(AudioSession.getAvailableRoutes())
await AudioSession.selectRoute('speaker')
```

### Audio stops when the app goes to the background on iOS

Add `audio` to `UIBackgroundModes` in `Info.plist`.

### Audio conflicts with CallKit or Android Telecom

When the system owns the audio session, pass `manualAudioSession: true` to `AudioSession.configure()` and let CallKit or Telecom activate it.

### `useAudioLevel` reports zero

Levels come from the engine's statistics for a track that is part of a `PeerConnection`. Check these in order:

- **The track is not in a call yet.** On iOS a microphone track reports `0` until it has been added to a connection. Android reports the local microphone before that, too.
- **The track is disabled or muted.** A track with `enabled` set to `false` reports `0`.
- **Nobody is speaking.** A remote track reports `0` during silence.

### Other audio does not come back after the call

Call `AudioSession.setActive(false)` when the call ends.

## The call does not connect

### `connectionState` stays at `'new'`

No negotiation has happened. Check that the offer was created, set as the local description and sent, and that the answer came back and was set as the remote description. `pc.signalingState` should return to `'stable'` on both sides.

### `connectionState` stays at `'connecting'`, then becomes `'failed'`

The peers exchanged descriptions but cannot reach each other.

- **Candidates are not being exchanged.** Log every candidate sent and received. Both sides must send theirs.
- **Candidates are added too early.** `addIceCandidate()` rejects before `setRemoteDescription()` has resolved. Queue candidates until then. See [Trickle ICE](./SIGNALING_AND_TURN.md#trickle-ice).
- **No TURN server.** If it connects on the same Wi-Fi and fails across mobile data or an office network, you need TURN. See [STUN and TURN](./SIGNALING_AND_TURN.md#stun-and-turn).
- **`urls` is a string.** In the core API, `iceServers[].urls` is an array: `{ urls: ['stun:...'] }`.

To test your TURN server alone, set `iceTransportPolicy: 'relay'`. If the call then fails, the TURN server or its credentials are the problem.

### It connects in loopback but not between two phones

Loopback needs no network. Between phones, check that both can reach your signaling server, that they are in the same room, and that exactly one of them makes the offer. With the example app, the phones must be on the same network as the machine running `bun run example:signaling`, and you enter that machine's address in the app.

### `setRemoteDescription()` rejects

- Both sides sent an offer at the same time. See [Glare and the polite peer](./SIGNALING_AND_TURN.md#glare-and-the-polite-peer).
- The description was changed in transit. Send `type` and `sdp` exactly as you received them, including line endings.

### The call drops when the phone changes network

Restart ICE when the state becomes `'failed'`. See [ICE restart](./SIGNALING_AND_TURN.md#ice-restart).

## Picture-in-Picture

### `startPiP()`, `stopPiP()` and `enablePiP` no longer exist

They were removed from `nitro-ui-webrtc-view` after `0.1.1`. The view now draws a track and saves snapshots, and nothing else. Remove the prop and both calls.

Picture-in-Picture belongs to a call, not to one view: it has to survive the view unmounting, pick which track to float, and cooperate with CallKit or Telecom. That is the job of a call-level native plugin built on `NitroWebRTCSPI`, which can list live video tracks and attach its own sink to one. The primitives are in the [plugin guide](./PLUGINS.md#tracks-connections-and-the-audio-session). No such plugin ships with this repository yet.

## Screen sharing on iOS

### It only captures my own app

That is in-app capture, which is what you get when `startCapture()` is called without `broadcastExtensionBundleId`. To capture other apps and the home screen, set up a Broadcast Upload Extension. The steps are in the [`nitro-ui-webrtc-screen` README](../packages/nitro-ui-webrtc-screen/README.md#ios-setup).

### `Unable to resolve App Group container '...'. Verify App Group entitlements.`

The app cannot open the shared container. Check all of these:

- The **App Groups** capability is added to the **app** target and to the **extension** target.
- Both list the **same** group id, and it starts with `group.`.
- The `appGroupId` you pass to `startCapture()` is that id.
- `appGroupIdentifier` in the extension's `SampleHandler.swift` is that id. The template ships with `group.com.example.nitrouiwebrtc`, which you must replace.
- Your provisioning profiles include the group. Signing with an old profile is the usual cause on a device.

### The broadcast starts, but the status never becomes `'capturing'`

The extension is running but its frames are not reaching the app.

- The group id differs between the app and the extension. See above.
- `broadcastExtensionBundleId` does not match the extension target's bundle identifier.
- The extension was built from Xcode's default `SampleHandler.swift` and not from the template in this package.
- The app is not running. The extension only captures. Your app receives the frames and sends them, so it has to stay alive while the user is in other apps. An active call with the `audio` background mode keeps it running.

### `App Group Unix socket path exceeds Darwin's ... sun_path limit`

The extension and the app talk over a socket inside the App Group container, and Unix socket paths are limited to 104 bytes. A long group id can push the path over. Use a shorter App Group id.

### The broadcast stops by itself after a while

The system ends a broadcast extension that uses too much memory. If you modified the template, make sure it still drops frames while the previous one is being sent and does not queue them.

### `ReplayKit screen capture is unavailable on this device.`

ReplayKit reports that recording is not available. That happens when screen recording is restricted on the device, and can happen in the simulator. `ScreenCapture.isSupported()` returns the same answer without starting a capture.

## Screen sharing on Android

### The error mentions `foregroundServiceType="mediaProjection"`, or a timeout waiting for `ScreenCaptureForegroundService`

Android only allows screen capture while a foreground service of type `mediaProjection` is running. Declare the permissions and the service in your app's manifest:

```xml
<uses-permission android:name="android.permission.FOREGROUND_SERVICE" />
<uses-permission android:name="android.permission.FOREGROUND_SERVICE_MEDIA_PROJECTION" />

<application>
  <service
    android:name="com.margelo.nitro.webrtcscreen.ScreenCaptureForegroundService"
    android:exported="false"
    android:foregroundServiceType="mediaProjection" />
</application>
```

All three entries are required. The service name must be exactly as shown.

### `User denied MediaProjection screen capture permission.`

The user dismissed the system dialog. Android asks every time a capture starts, and the answer cannot be remembered.

### `No active ComponentActivity available to request MediaProjection consent.`

`startCapture()` was called while the app had no Activity in the foreground. Start a capture from a user action on a visible screen.

### A notification appears while sharing

That is the foreground service, and Android requires it. It disappears when you call `stopCapture()`.

## Screen audio

Screen audio is `startCapture({ captureAudio: true })`. It is mixed into the audio your call already sends, not sent as its own track. It has not been tested end-to-end on physical devices yet, so treat a problem that is not listed here as a possible bug and report it.

### `audioCaptured` is `false`

Audio never stops the video capture. When it cannot start, the status carries the reason in `audioWarning`:

| `audioWarning` | What to change |
| --- | --- |
| `Android screen audio capture requires Android 10 (API 29) or newer.` | Nothing. Older Android cannot capture playback. Check `ScreenCapture.isAudioCaptureSupported()` and hide the option. |
| `RECORD_AUDIO permission is required to capture screen audio on Android.` | Declare `RECORD_AUDIO` and get it granted before `startCapture()`, for example with `MediaDevices.requestPermissions(false, true)`. The screen package does not ask for it. |
| `Audio processing hooks (NWA1) are not available in this engine build.` | The engine is older than `159.8154.2`. See [`isNativeAudioProcessingSupported()` returns `false`](#audiosessionisnativeaudioprocessingsupported-returns-false). |
| `appGroupId is required to receive audio from a ReplayKit Broadcast Upload Extension.` | Pass `appGroupId` together with `broadcastExtensionBundleId`. The audio travels through the App Group. |
| `Failed to initialize Android AudioPlaybackCapture AudioRecord.`, or `Failed to start Android screen audio capture: ...` | The system refused the recorder. Stop the capture and start it again. If it repeats on one device, report it with the device model. |

### `audioCaptured` is `true`, but the far end hears no shared sound

`audioCaptured` means the mixer is attached to the engine. It does not mean sound is flowing. In order of likelihood:

- **No microphone track is being sent.** The mix rides on the outgoing microphone audio, and the engine only processes that while a local audio track is in the call. Add an audio track from `getUserMedia({ audio: true })` to the connection. A screen-only call with no audio track carries no screen audio.
- **The microphone track is disabled.** See the next entry.
- **`setAudioMuted(true)` is still set, or the gain is `0`.**
- **On iOS with a broadcast extension, the extension was built from an older template.** Copy `templates/ios-broadcast-extension/SampleHandler.swift` from the current package into the extension again and rebuild it. The older one sends video only.
- **On iOS without an extension, the sound comes from another app.** In-app capture only hears your own app.
- **On Android, the app that is playing does not allow capture.** See [A video or music app is silent on Android](#a-video-or-music-app-is-silent-on-android).

### The shared sound stops when I mute the microphone

`audioTrack.enabled = false` silences everything that track sends, and the screen audio is part of it. There is no separate track to keep running. Until there is, a "mute me but keep sharing sound" button cannot be built on `enabled`. `ScreenCapture.setAudioMuted()` works the other way round: it mutes the shared sound and leaves the voice.

### A video or music app is silent on Android

Android lets every app decide whether its audio may be captured. An app opts out with `android:allowAudioPlaybackCapture="false"` in its manifest, and apps that target API 28 or lower opt out by default. Streaming apps with DRM content usually do. Their audio arrives as silence, with no error and no warning, and there is nothing the capturing app can do about it.

Only audio marked as media, game or unknown is captured. Phone calls, VoIP calls, alarms and notification sounds are not.

If it is your own app that is silent, check that its manifest does not set `android:allowAudioPlaybackCapture="false"` and that the player uses a media or game usage.

### The far end hears the shared sound twice, or with an echo

The device is playing the sound through its speaker, the microphone picks it up, and the same sound is also mixed in directly. Echo cancellation removes what the call plays, not always what other players play. Use headphones while sharing audio, or lower the speaker.

### The shared sound clicks, has gaps or is out of sync with the picture

The mixer keeps at most about 120 ms of audio and drops the oldest when the engine falls behind. Sound and picture travel separately and are not synchronized. Both are expected to be audible under load, and this path has not been measured on devices yet.

With an iOS broadcast extension, audio and video share one socket and the template never queues. If you changed the template, make sure sending a video frame cannot hold up audio for long.

### The shared sound is too loud or distorts over my voice

Lower it with `audioGain` in `startCapture()` or `ScreenCapture.setAudioGain()` during the capture. `1` is unchanged. Voice and shared sound are added together and pass through a soft limiter near full scale, so two loud signals distort. A gain around `0.5` leaves room for the voice.

## End-to-end encryption

### Remote video is black or frozen, and audio is silent or noise

Frames are arriving but cannot be decrypted, so they are dropped. Read the counters on the receiving side:

```ts
console.log(opening.getStats())
// { encryptedFrames, decryptedFrames, decryptionFailures, keyRatchets }
```

| You see | Cause |
| --- | --- |
| `decryptionFailures` climbing, `decryptedFrames` at zero | The keys do not match, or the cipher suite differs between the two sides |
| Both at zero | The decryptor is not attached to the receiver, or nothing is being received |
| Failures only after a key rotation | The receiver is more than `ratchetWindowSize` steps behind, or it has a different `ratchetSalt` |
| Works with H.264 and fails with VP8, VP9 or AV1 | Those codecs need `requireFrameEncryption: true` on both peer connections |

Also check that the decrypting `FrameCryptor` was created with the **remote** sender's participant id, and that the sender's `keyIndex` exists on the receiver.

### Video shows garbage for a moment when encryption is turned on

The sender started encrypting before the receiver was ready. Enable the decryptor first, then the encryptor. To turn encryption off, disable the encryptor first.

### `attachFrameCryptor()` throws

The engine in this build has no frame encryption hook. Check `WebRTCDebug.getStats().supportsNativeFrameEncryption` and `isNativeMediaEncryptionSupported(sender)`. With the engine pinned by this release both are `true`. A custom engine supplied through `nitroWebRtcMavenCoord` may not have the hooks.

### `Invalid or unregistered FrameCryptor handle`

A handle was passed to `setNativeFrameEncryptor()` or `setNativeFrameTransformer()` that did not come from a live `FrameCryptor`. Use `attachFrameCryptor()` and `attachFrameDecryptor()`, which manage handles for you, and keep the returned attachment until you call `detach()`.

### An encrypted DataChannel message arrives with `verified: false`

Read `event.error`. The message was plaintext while encryption was on, was tampered with, was a replay, or was sealed with a key the receiver does not have.

## Video effects

These entries are about `nitro-ui-webrtc-processors`. Start with `getVideoProcessorStats(track)`. It is the only place a problem on the capture thread shows up, because nothing there throws.

### The video froze or went black when I turned an effect on

The pipeline fails closed. A frame it cannot process is dropped, and the unprocessed frame is never sent instead. Read the stats twice, a second apart.

| What you see | Cause |
| --- | --- |
| `droppedFrames` rises and `processedFrames` does not | Every frame is failing. With a background on, segmentation is not returning a mask. On Android a mask slower than 120 ms counts as none, so a slow or busy device can do this |
| Both rise | Some frames are late or the output pool is full. The device is close to its limit. Turn a stage off |
| `droppedFrames` jumps once, then stops | Most likely the segmentation model loading on cold start. On Android the first mask after a background is turned on can miss the 120 ms limit while ML Kit initializes |
| Neither rises | No frames are reaching the pipeline. Check the track, and that the stats id matches the id you configured. A pipeline set on `'*'` reports under `'*'` |
| It only happens on iOS, with an external video source | That source pushes frames that are not pixel-buffer backed. iOS drops them while a pipeline is active |

To get video back, call `clearBackgroundEffect(track)` or `clearVideoProcessor(track)`.

### The video is choppy with background blur on

Segmentation runs on the capture thread, and its time is added to every frame. Compare `averageProcessTimeMs` with your frame budget, about 33 ms at 30 fps, and look at how much of it is `averageSegmentationTimeMs`.

- On iOS, try `quality: 'fast'`. It has no effect on Android.
- Capture at a lower resolution or frame rate.
- Turn touch-up off, then lighting, and see which stage the time belongs to.

There are no reference numbers for phones yet. Measure on the devices you support.

### The video stutters while I drag a slider

Config updates reuse the active segmenter (when `quality` is unchanged) and cached virtual background image (when `imagePath` is unchanged), so tweaking lighting, touch-up or blur does not reload the model. Still debounce rapid slider events, and avoid swapping `imagePath` or `quality` mid-drag.

### `Failed to load virtual background image at '...'`

The path must be a readable local file: an absolute path or a `file://` URI. `http(s)://` URLs, Android `content://` URIs and bundled asset names are not loaded. Copy the image into your app's storage and pass that path.

If it worked earlier and now throws after you switch paths or re-enable the background, the file was moved or deleted. Keep the file in place while the background may be reloaded.

### The background looks mirrored, stretched or cropped

- **Mirrored.** `mirror` on `<RTCVideoView />` flips what the view draws, background included. The other side sees it the right way round.
- **Cropped.** The image is scaled to fill the frame and center-cropped. Use an image with the aspect ratio you send.
- **Soft.** On both iOS and Android, virtual background images are capped at 1920 px on their longest side.

### My screen share is covered by the background

You configured `'*'`, which applies one pipeline to every local video track, screen shares included. No person is found in a screen, so the background covers all of it. Configure the camera track instead of `'*'`.

### The edge around me flickers or cuts into hair and hands

Raise `edgeSoftness`. On iOS, use `quality: 'balanced'`. Beyond that it is the limit of the segmentation model. Android's mask is 256×256 whatever the video size.

### `quality` changes nothing on Android

That is expected. `'fast'` and `'balanced'` select Apple Vision's quality level on iOS. ML Kit bundles one selfie model, and Android ignores the setting.

### The Android app grew by about 10 MB

`nitro-ui-webrtc-processors` links ML Kit Selfie Segmentation, which ships its own native runtime (`libxeno_native.so`, about 10 MB per ABI) and a 249 KB model. It is linked whether or not you use a background effect. Ship per-ABI APKs or an App Bundle so each device downloads one ABI. Its keep rules ship as consumer rules, so a release build with R8 needs nothing added.

### Memory stays elevated after a call while using `'*'`

A `'*'` pipeline is not tied to one track, so its segmenter and cached background stay alive after a track stops (Android prunes dead capture-session GL renderers automatically on the next session). Call `clearVideoProcessor('*')` when the call ends, or configure the specific camera track, which cleans up automatically when the track stops.

## Noise suppression

### `AudioSession.isNativeAudioProcessingSupported()` returns `false`

The engine in your build has no audio bridge hooks. `WebRTCDebug.getStats().supportsNativeAudioProcessing` reports the same flag. With the pinned `159.8154.2` engine this is `true` out of the box. If you see `false`, check that your app is not overriding the Android binary with an older `nitroWebRtcMavenCoord` build, and on iOS make sure SwiftPM resolved `nitro-ui-webrtc-xcframework` `159.8154.2` or newer.

### `suppressor.isReady` is `false`, or `backend` is `UNAVAILABLE`

The DeepFilterNet3 library was not linked into this build, or the model failed to load. By default `nitro-ui-webrtc-noise-suppression` fetches and links the prebuilt `deepfilternet-0.5.7-dfn3.1` archive automatically on iOS and Android. Common causes:

- **Backend disabled at build time.** Check that `NITRO_DEEPFILTERNET_DISABLE=1` (iOS) or `-PnitroDeepFilterNetDisabled=true` (Android) is not set.
- **Custom local path missing the active ABI.** If you passed `-PnitroDeepFilterNetLibDir` (Android) or `NITRO_DEEPFILTERNET_XCFRAMEWORK_PATH` (iOS), ensure the library exists for the ABI you are running. The prebuilt Android archive ships `arm64-v8a`, `armeabi-v7a` and `x86_64`.
- **A custom `modelPath`.** If the file is missing or is not a DeepFilterNet3 `.tar.gz` archive, the model fails to load and `isReady` stays `false`.

### `attachNoiseSuppressor()` throws

| Message contains | Cause |
| --- | --- |
| `NitroAudioBridge (NWA1) hooks` | The engine has no audio hooks. See the first entry |
| `backend is unavailable` | The model is not linked or did not load. See the entry above |
| `has been disposed` | `dispose()` was called on the suppressor. Create a new one |

### It is attached, but the noise is still there

Read `suppressor.getStats()` while you talk.

| What you see | Cause |
| --- | --- |
| `processedFrames` rises by about 100 per second | It is working. Raise `attenuationLimitDb` if it is too gentle |
| `bypassedFrames` rises instead | `suppressor.enabled` is `false`, or the engine is delivering a non-standard sample rate or non-10 ms frame size (8, 16, 24, 32 and 48 kHz 10 ms frames are all supported, including Bluetooth HFP) |
| `errorFrames` rises | The model rejected the frames. The audio is passed through unchanged |
| Nothing rises | No microphone audio is flowing. The suppressor only runs while the engine captures |

### Voices sound thin, robotic or clipped

Speech is being suppressed twice. Turn Chromium's own suppressor off when you capture, and keep echo cancellation on:

```ts
await MediaDevices.getUserMedia({
  enableAudio: true,
  audio: { echoCancellation: true, noiseSuppression: false },
})
```

If it still sounds processed, lower `attenuationLimitDb`. Values from `12` to `24` leave some room tone in.

### The audio crackles or drops out while it is attached

Each 10 ms of audio must be processed in well under 10 ms. Check `getStats().averageProcessTimeUs`. If it is close to `10000` on a device, that device is too slow for the model, and you should set `suppressor.enabled = false` there.

Also make sure nothing calls `suppressor.processFrame()` during a call. It briefly holds the audio thread.

### Another audio plugin stopped working when I attached the suppressor

`attachNoiseSuppressor()` uses `AudioSession.setNativeAudioBridge()`, which fills one stage of the engine's audio chain. Another plugin that attaches through the same call takes that stage, and the two replace each other: attaching one removes the other, and `detach()` empties the stage whoever filled it. Only one bridge can be attached that way at a time.

A plugin that attaches its own native stage is not affected. Screen audio from `nitro-ui-webrtc-screen` is one, and keeps running with the suppressor attached. To make two of your own plugins coexist, give one of them its own stage. See [Audio stages](./PLUGINS.md#audio-stages).

## Leaks

Native objects hold cameras, sockets, GPU memory and threads. A leak shows up as a count in `WebRTCDebug.getStats()` that does not return to its starting value.

### Find it

```ts
const before = WebRTCDebug.getStats()
await runOneCall()
const after = WebRTCDebug.getStats()

console.log({
  peerConnections: after.activePeerConnections - before.activePeerConnections,
  videoTracks: after.activeVideoTracks - before.activeVideoTracks,
  audioTracks: after.activeAudioTracks - before.activeAudioTracks,
  dataChannels: after.activeDataChannels - before.activeDataChannels,
  videoViews: after.activeVideoViews - before.activeVideoViews,
})
```

Every difference should be zero. Run the call several times: a real leak grows with each run.

### Fix it

| Count that stays up | What to close |
| --- | --- |
| `activePeerConnections` | `pc.close()` on every connection, including on error paths |
| `activeVideoTracks`, `activeAudioTracks` | `track.stop()` on local tracks **and** on the remote tracks you received from track events |
| `activeDataChannels` | `channel.close()`, or `pc.close()` on the connection that owns it |
| `activeVideoViews` | A view is still mounted. Check for a screen that stays in a navigation stack |

Also release what the counters do not show:

- Call `remove()` on every listener subscription you no longer need.
- Call `detach()` on every frame cryptor attachment.
- Call `ScreenCapture.stopCapture()`.
- Call `AudioSession.setActive(false)`.

In React, do all of this in an effect cleanup, so it runs when the component unmounts and when its inputs change:

```ts
useEffect(() => {
  const pc = new PeerConnection(configuration)
  const subscription = pc.addOnConnectionStateChangeListener(setState)

  return () => {
    subscription.remove()
    pc.close()
  }
}, [])
```

Garbage collection will release a forgotten object eventually, but not at a time you control, and a camera that stays on until then is a bug your users will notice.

## Still stuck?

Open an issue with the output of `WebRTCDebug.getStats()`, the platform, OS version and device, and the smallest code that shows the problem. See [Reporting a problem](../CONTRIBUTING.md#reporting-a-problem).
