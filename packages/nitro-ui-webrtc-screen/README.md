# nitro-ui-webrtc-screen

Screen sharing for [`nitro-ui-webrtc`](https://www.npmjs.com/package/nitro-ui-webrtc): the screen captured as a live video track, then sent and drawn like a camera.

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
| `ScreenCapture.getStatus()` | The current `ScreenCaptureStatus`. |
| `ScreenCapture.startCapture(options)` | Starts a capture and resolves with the status. Shows the system consent UI where the platform requires it. |
| `ScreenCapture.stopCapture()` | Stops the capture and ends its track. |
| `ScreenCapture.addOnStatusChangeListener(listener)` | Calls `listener` on every status change. Returns a subscription with `remove()`. |

```ts
interface ScreenCaptureOptions {
  width?: number   // default 1280
  height?: number  // default 720
  fps?: number     // default 30
  appGroupId?: string                 // iOS, system-wide capture
  broadcastExtensionBundleId?: string // iOS, system-wide capture
}

interface ScreenCaptureStatus {
  state: 'idle' | 'starting' | 'capturing' | 'stopped' | 'error'
  isSupported: boolean
  activeTrackId?: string
  errorMessage?: string
}
```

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

## Platform notes and limits

- **Video only.** Screen audio is not captured on iOS or Android.
- **One capture at a time.** `ScreenCapture` is a single process-wide session.
- **Consent every time on Android.** The system asks the user on each `startCapture()`, and capture needs a visible Activity to show that dialog.
- **iOS extension memory.** Broadcast extensions are killed by the system above roughly 50 MB. The template drops a frame when the previous one is still being sent, so it never queues. Keep that behavior if you change it.
- **Stop it yourself.** Call `stopCapture()` when the call ends or the screen that started it goes away.

## Learn more

- [Troubleshooting](https://github.com/qusaieilouti99/nitro-ui-webrtc/blob/main/docs/TROUBLESHOOTING.md): App Group and foreground service problems
- [Getting started](https://github.com/qusaieilouti99/nitro-ui-webrtc/blob/main/docs/GETTING_STARTED.md)
- [Broadcast extension template](https://github.com/qusaieilouti99/nitro-ui-webrtc/blob/main/packages/nitro-ui-webrtc-screen/templates/ios-broadcast-extension/SampleHandler.swift)
- [Example app](https://github.com/qusaieilouti99/nitro-ui-webrtc/tree/main/apps/example)
- [Changelog](https://github.com/qusaieilouti99/nitro-ui-webrtc/blob/main/packages/nitro-ui-webrtc-screen/CHANGELOG.md)

## License

MIT
