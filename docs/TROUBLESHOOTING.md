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
- [End-to-end encryption](#end-to-end-encryption)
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

### `useAudioLevel` always reports zero

On iOS, audio levels are not emitted yet. On Android, levels are reported for the local microphone and are `0` for remote tracks.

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

### iOS: `startPiP()` rejects with `Picture-in-Picture is not supported on this device.`

The system reports no Picture-in-Picture support. Use a device that has it.

### iOS: `startPiP()` resolves, but nothing floats

The system starts Picture-in-Picture only when it considers it possible. The view keeps retrying for a short time and then gives up. Check that:

- `audio` is in `UIBackgroundModes`.
- The audio session is active. Call `AudioSession.setActive(true)` first.
- The view is on screen and has drawn at least one frame.
- `enablePiP` was set on the view ahead of time. `startPiP()` turns it on if needed, but a view that was prepared earlier starts sooner.

### Android: the app restarts when it enters Picture-in-Picture

Entering Picture-in-Picture changes the window size. Without the right `configChanges`, Android recreates the Activity, and your call's UI state goes with it. Declare both attributes on your Activity:

```xml
<activity
  android:name=".MainActivity"
  android:supportsPictureInPicture="true"
  android:configChanges="screenSize|smallestScreenSize|screenLayout|orientation">
```

### Android: `startPiP()` rejects

| Message | Fix |
| --- | --- |
| `Android PiP requires API 26+.` | The device runs an Android version older than 8.0 |
| `No active Activity for Picture-in-Picture.` | Call it while your Activity is in the foreground |
| Anything else | The Activity is missing `android:supportsPictureInPicture="true"`, or the system refused |

### Android: the whole app shrinks, not just the video

That is how it works on Android. `startPiP()` puts the Activity into Picture-in-Picture. Lay out your call screen so that the video fills the window when it is small, and hide controls while in that mode. `stopPiP()` has nothing to do on Android, because the user leaves Picture-in-Picture from the system UI.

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
