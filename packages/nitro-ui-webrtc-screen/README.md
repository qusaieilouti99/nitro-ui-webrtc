# nitro-ui-webrtc-screen

Screen sharing for [`nitro-ui-webrtc`](https://www.npmjs.com/package/nitro-ui-webrtc): the screen captured as a live video track, then sent and drawn like a camera. It can also mix what the device is playing into the call's outgoing audio.

[![npm](https://img.shields.io/npm/v/nitro-ui-webrtc-screen.svg)](https://www.npmjs.com/package/nitro-ui-webrtc-screen)
![stability: experimental](https://img.shields.io/badge/stability-experimental-f59e0b.svg)
[![license: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](https://github.com/qusaieilouti99/nitro-ui-webrtc/blob/main/LICENSE)

> **Stability: Experimental.** The API may change in any release, and system-wide capture needs native project setup on both platforms.

## Installation

```bash
bun add nitro-ui-webrtc nitro-ui-webrtc-screen
bun run nitro-ui prepare
```

| Peer dependency | Version |
| --- | --- |
| `nitro-ui-webrtc` | `>=0.1.0 <1.0.0` |
| `nitro-core` | `>=1.0.0-alpha.0` |

iOS 16.0 or newer. Android needs the manifest entries in [Android setup](#android-setup).

## Example

```ts
import { MediaDevices, type PeerConnection } from 'nitro-ui-webrtc'
import { ScreenCapture } from 'nitro-ui-webrtc-screen'

function shareScreen(pc: PeerConnection) {
  const subscription = ScreenCapture.addOnStatusChangeListener((status) => {
    if (status.state === 'capturing' && status.activeTrackId) {
      // The capture is a normal VideoTrack from here on.
      const screenTrack = MediaDevices.getVideoTrack(status.activeTrackId)
      if (screenTrack) pc.addTrack(screenTrack, ['screen'])
    }
    if (status.state === 'error') console.warn(status.errorMessage)
  })

  ScreenCapture.startCapture({ width: 1280, height: 720, fps: 15 }).catch((error) => {
    // The user declined, or the platform setup is missing.
    console.warn(error)
  })

  return async () => {
    subscription.remove()
    await ScreenCapture.stopCapture()
  }
}
```

To preview what is being shared, pass the same track to [`<RTCVideoView />`](https://www.npmjs.com/package/nitro-ui-webrtc-view). To switch a call from camera to screen without renegotiating, use `sender.replaceTrack(screenTrack)`.

## API summary

| Member | What it does |
| --- | --- |
| `ScreenCapture.isSupported()` | Whether this device can capture the screen. |
| `ScreenCapture.isAudioCaptureSupported()` | Whether screen audio can be captured: the engine has the audio hooks, and on Android the device runs API 29 or newer. It does not check the `RECORD_AUDIO` permission. |
| `ScreenCapture.getStatus()` | The current `ScreenCaptureStatus`. |
| `ScreenCapture.startCapture(options)` | Starts a capture and resolves with the status. Shows the system consent UI where the platform requires it. |
| `ScreenCapture.stopCapture()` | Stops the capture and ends its track. Screen audio stops with it. |
| `ScreenCapture.setAudioGain(gain)` | Changes the screen audio level during a capture. `0` to `2`, where `1` is unchanged. |
| `ScreenCapture.setAudioMuted(muted)` | Mutes or unmutes the screen audio during a capture. The microphone is not affected. |
| `ScreenCapture.addOnStatusChangeListener(listener)` | Calls `listener` on every status change. Returns a subscription with `remove()`. |

```ts
interface ScreenCaptureOptions {
  width?: number   // default 1280
  height?: number  // default 720
  fps?: number     // default 30
  appGroupId?: string                 // iOS, system-wide capture
  broadcastExtensionBundleId?: string // iOS, system-wide capture
  captureAudio?: boolean              // default false
  audioGain?: number                  // 0 to 2, default 1
}

interface ScreenCaptureStatus {
  state: 'idle' | 'starting' | 'capturing' | 'stopped' | 'error'
  isSupported: boolean
  activeTrackId?: string
  errorMessage?: string
  audioCaptured?: boolean // the screen audio mixer is attached to the engine
  audioWarning?: string   // non-fatal warning (audio unavailable, or no live mic track yet)
}
```

`setAudioGain()` and `setAudioMuted()` act on the capture that is running. With no capture, or one started without `captureAudio`, they do nothing, and a new capture always starts unmuted at its own `audioGain`.

## Screen audio

Pass `captureAudio: true` to share sound along with the picture:

```ts
const status = await ScreenCapture.startCapture({ fps: 15, captureAudio: true })
if (status.audioWarning) console.warn(status.audioWarning)

ScreenCapture.setAudioGain(0.6) // sit the video's sound under the voice
ScreenCapture.setAudioMuted(true)
```

There is no second audio track. The captured sound is mixed into the audio your call already sends:

```
microphone → echo cancellation → noise suppression → + screen audio → Opus encoder → network
```

It is added after echo cancellation and after [`nitro-ui-webrtc-noise-suppression`](https://www.npmjs.com/package/nitro-ui-webrtc-noise-suppression), so neither one removes the music or video sound you are sharing. The two packages work together.

What gets captured:

| | Source |
| --- | --- |
| iOS, in-app | Your own app's audio, from ReplayKit. |
| iOS, system-wide | What the device is playing, sent by the Broadcast Upload Extension. Needs `appGroupId` and the current `SampleHandler.swift` template. |
| Android | Media and game audio from every app that allows it, through `AudioPlaybackCapture`. API 29 or newer, with `RECORD_AUDIO` granted. |

Audio is optional by design. If it cannot start, the video capture still succeeds, `audioCaptured` is `false`, and `audioWarning` says why. Read the [limits](#platform-notes-and-limits) before you ship it: the mix rides on the microphone track, and that has consequences.

## iOS setup

There are two modes. Pick by whether you pass `broadcastExtensionBundleId`.

### In-app capture, no setup

Call `startCapture()` without `broadcastExtensionBundleId`. ReplayKit records your own app's screen. It cannot see other apps or the home screen.

### System-wide capture, with a Broadcast Upload Extension

This keeps sharing while the user moves between apps.

1. In Xcode, choose **File → New → Target → Broadcast Upload Extension**. Uncheck **Include UI Extension**.
2. Add the **App Groups** capability to both your app target and the extension target, with the same group id, for example `group.com.yourcompany.yourapp`.
3. Replace the generated `SampleHandler.swift` with the template that ships in this package at `templates/ios-broadcast-extension/SampleHandler.swift`.
4. In that file, set `appGroupIdentifier` to your group id.
5. Start the capture with both ids:

```ts
await ScreenCapture.startCapture({
  appGroupId: 'group.com.yourcompany.yourapp',
  broadcastExtensionBundleId: 'com.yourcompany.yourapp.broadcast',
})
```

iOS shows its broadcast picker. When the user starts the broadcast, the extension streams frames to your app through a socket in the App Group container, and the status moves to `capturing`.

The same socket carries the audio. If you copied `SampleHandler.swift` before screen audio existed, copy it again: the older template sends video only, and `captureAudio` then captures silence without a warning.

## Android setup

Android requires a foreground service of type `mediaProjection` while the screen is captured. Add this to your app's `AndroidManifest.xml`:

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

`startCapture()` shows the system consent dialog. If the user declines, the promise rejects with `User denied MediaProjection screen capture permission.`

Screen audio also needs the `RECORD_AUDIO` permission, declared and granted before `startCapture()`. An app that already uses the microphone has it. This package does not ask for it: without it the capture starts with video only and an `audioWarning`.

## Platform notes and limits

- **Screen audio is mixed into the microphone track.** It is not a separate track. The far end cannot mute it or change its level apart from your voice, and it arrives in mono through a voice-tuned Opus stream. Good for a video's soundtrack, not for high fidelity music.
- **Screen audio needs a live microphone track.** The engine only runs its capture pipeline while a local audio track is being sent. If no local audio track is live when capture starts, `audioCaptured` is still `true` and `audioWarning` tells you that mixing will begin once microphone capture is active.
- **Muting the microphone track mutes the screen audio.** `audioTrack.enabled = false` silences the whole outgoing stream, shared sound included. There is no way yet to send screen audio with the microphone off.
- **Use headphones when sharing audio.** On the speaker, the microphone can pick up the same sound that is being mixed in, and the far end hears it twice.
- **Android screen audio: API 29, `RECORD_AUDIO`, and the other app's consent.** Only audio marked as media, game or unknown is captured. Apps can opt out with `android:allowAudioPlaybackCapture="false"`, and apps that target API 28 or lower opt out by default. Most DRM video and music apps opt out, and phone and VoIP call audio is never captured. Opted-out audio is silence, not an error.
- **Up to about 120 ms of screen audio is buffered.** If the engine falls behind, the oldest audio is dropped. Sound and picture are not synchronized with each other.
- **Screen audio has not been tested end-to-end on physical devices.** It builds on both platforms, and the mixer runs in CI under sanitizers on a host machine. Capture on a real phone, the sound quality over a real call, and how ReplayKit's app audio behaves while a call is playing remote voices are unverified. Test on your devices before relying on it.
- **One capture at a time.** `ScreenCapture` is a single process-wide session.
- **Consent every time on Android.** The system asks the user on each `startCapture()`, and capture needs a visible Activity to show that dialog.
- **iOS extension memory.** Broadcast extensions are killed by the system above roughly 50 MB. The template drops a video frame when the previous packet is still being sent, and bounds audio sends to a 15 ms lock wait so tiny audio packets do not drop on video collisions while never queuing unboundedly. Keep that behavior if you change it.
- **Stop it yourself.** Call `stopCapture()` when the call ends or the screen that started it goes away.

## Learn more

- [Troubleshooting](https://github.com/qusaieilouti99/nitro-ui-webrtc/blob/main/docs/TROUBLESHOOTING.md): App Group and foreground service problems
- [Getting started](https://github.com/qusaieilouti99/nitro-ui-webrtc/blob/main/docs/GETTING_STARTED.md)
- [Broadcast extension template](https://github.com/qusaieilouti99/nitro-ui-webrtc/blob/main/packages/nitro-ui-webrtc-screen/templates/ios-broadcast-extension/SampleHandler.swift)
- [Example app](https://github.com/qusaieilouti99/nitro-ui-webrtc/tree/main/apps/example)
- [Changelog](https://github.com/qusaieilouti99/nitro-ui-webrtc/blob/main/packages/nitro-ui-webrtc-screen/CHANGELOG.md)

## License

MIT
