# `nitro-ui-webrtc-screen`

**Native screen sharing plugin (iOS ReplayKit + Android 14+ `MediaProjection`) for [`nitro-ui-webrtc`](../nitro-ui-webrtc/README.md).**

Captured screen tracks are registered on the shared native `RTCPeerConnectionFactory` / `PeerConnectionFactory` and can be adopted into a JS `VideoTrack` via `MediaDevices.getVideoTrack(status.activeTrackId)` to render in `<RTCVideoView />`, filter with `VideoProcessor`, or send over any `PeerConnection` (`pc.addTrack(track)` / `sender.replaceTrack(track)`).

---

## Capabilities

- **iOS in-app capture:** Calling `ScreenCapture.startCapture({ width, height, fps })` without `broadcastExtensionBundleId` uses `RPScreenRecorder` with zero extra Xcode targets, honors requested output dimensions/FPS and `RPVideoSampleOrientationKey` rotation, and routes frames through `VideoProcessor` before encoding.
- **iOS system-wide Broadcast Upload Extension:** Passing `appGroupId` + `broadcastExtensionBundleId` starts a host-side App Group Unix domain socket receiver (`<appGroup>/nitro-webrtc-screen.sock`) with Darwin notification observers (`com.nitroui.webrtc.broadcast.started` / `.finished`), opens `RPSystemBroadcastPickerView`, and feeds incoming NV12/BGRA frames into a live shared-factory `RTCVideoTrack`. A drop-in extension template is included at [`templates/ios-broadcast-extension/SampleHandler.swift`](./templates/ios-broadcast-extension/SampleHandler.swift).
- **Android 14+ zero-boilerplate `MediaProjection`:** A single `await ScreenCapture.startCapture(...)` call automatically launches the system consent dialog via `ActivityResultRegistry` (no `MainActivity.onActivityResult` hook required), enforces Android 14+ single-use consent tokens, awaits `ScreenCaptureForegroundService` foreground promotion (`FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION`) before starting capture, handles API 34+ `onCapturedContentResize`, and stops cleanly even when backgrounded.
- **End-to-end `VideoTrack` lifecycle:** Calling `screenTrack.stop()` on a track adopted via `MediaDevices.getVideoTrack(status.activeTrackId)` automatically stops the underlying screen capture session on both iOS and Android.

---

## Installation

```bash
bun add nitro-ui-webrtc nitro-ui-webrtc-screen
bun run nitro-ui prepare
```

### Android Setup (Foreground Service for Android 14+)

Add the foreground service permissions and `<service>` declaration to your app's `AndroidManifest.xml` (no `MainActivity` code required):

```xml
<uses-permission android:name="android.permission.FOREGROUND_SERVICE" />
<uses-permission android:name="android.permission.FOREGROUND_SERVICE_MEDIA_PROJECTION" />

<application ...>
  <service
    android:name="com.margelo.nitro.webrtcscreen.ScreenCaptureForegroundService"
    android:exported="false"
    android:foregroundServiceType="mediaProjection" />
</application>
```

### iOS System-Wide Broadcast Setup (Optional)

1. In Xcode: **File -> New -> Target -> Broadcast Upload Extension** (uncheck "Include UI Extension").
2. Enable the same App Group (e.g. `group.com.yourcompany.yourapp`) on both your host app target and the extension target.
3. Copy [`templates/ios-broadcast-extension/SampleHandler.swift`](./templates/ios-broadcast-extension/SampleHandler.swift) into the extension target and set `appGroupIdentifier` to your App Group ID.
4. Call `ScreenCapture.startCapture({ appGroupId, broadcastExtensionBundleId, width: 1280, height: 720, fps: 30 })`.

---

## End-to-End Usage (Publish Over `PeerConnection` + Local Preview)

```tsx
import { useEffect, useState } from 'react'
import {
  MediaDevices,
  type PeerConnection,
  type VideoTrack,
} from 'nitro-ui-webrtc'
import { ScreenCapture, type ScreenCaptureStatus } from 'nitro-ui-webrtc-screen'
import { RTCVideoView } from 'nitro-ui-webrtc-view'

export function ScreenShareStage({
  pc,
  sharing,
}: {
  pc: PeerConnection
  sharing: boolean
}) {
  const [status, setStatus] = useState<ScreenCaptureStatus>(() => ScreenCapture.getStatus())
  const [screenTrack, setScreenTrack] = useState<VideoTrack | undefined>(undefined)

  useEffect(() => {
    const sub = ScreenCapture.addOnStatusChangeListener(setStatus)
    return () => sub.remove()
  }, [])

  useEffect(() => {
    let cancelled = false
    if (sharing) {
      ScreenCapture.startCapture({ width: 1280, height: 720, fps: 30 })
        .then((nextStatus) => {
          if (cancelled) return
          setStatus(nextStatus)
          if (nextStatus.activeTrackId !== undefined) {
            const track = MediaDevices.getVideoTrack(nextStatus.activeTrackId)
            if (track !== undefined) {
              setScreenTrack(track)
              pc.addTrack(track, ['screen-stream'])
            }
          }
        })
        .catch(console.error)
    } else {
      setScreenTrack(undefined)
      ScreenCapture.stopCapture().catch(console.error)
    }
    return () => {
      cancelled = true
    }
  }, [pc, sharing])

  return (
    <RTCVideoView
      track={screenTrack}
      objectFit="contain"
      layout={{ flex: 1 }}
    />
  )
}
```

---

## API Reference

| Method | Description |
|---|---|
| `ScreenCapture.isSupported()` | Returns `true` if ReplayKit (iOS) or `MediaProjection` (Android API 21+) is available. |
| `ScreenCapture.getStatus()` | Returns `{ state, isSupported, activeTrackId?, errorMessage? }`. |
| `ScreenCapture.startCapture(options)` | Prompts for consent if needed, starts screen capture, registers the shared-factory video track, and resolves with `ScreenCaptureStatus`. |
| `ScreenCapture.stopCapture()` | Stops capture, unregisters the track, closes any broadcast socket receiver, and stops the Android foreground service. |
| `ScreenCapture.addOnStatusChangeListener(cb)` | Subscribes to status updates; returns `{ remove() }`. |

## License

MIT © [Qusai Eilouti](https://github.com/qusaieilouti99)
