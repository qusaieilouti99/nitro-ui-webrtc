# `nitro-ui-webrtc-screen`

**Native screen sharing plugin (iOS ReplayKit + Android 14+ `MediaProjection`) for [`nitro-ui-webrtc`](../nitro-ui-webrtc/README.md).**

- **iOS:** Zero-setup in-app screen capture via `RPScreenRecorder`, plus `RPSystemBroadcastPickerView` system-wide broadcast support with a ready-to-drop Broadcast Upload Extension template in [`templates/ios-broadcast-extension/SampleHandler.swift`](./templates/ios-broadcast-extension/SampleHandler.swift).
- **Android:** `MediaProjection` + `ScreenCapturerAndroid` paired with an Android 14+ compliant `ScreenCaptureForegroundService` (`FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION`) started and stopped automatically with capture lifecycle.

---

## Installation

```bash
bun add nitro-ui-webrtc nitro-ui-webrtc-screen
bun run nitro-ui prepare
```

### Android Manifest Registration (Android 14+)

Add these permissions and service entry to your app's `AndroidManifest.xml`:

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

---

## Usage (Capturing & Previewing with `<RTCVideoView>`)

```tsx
import { useEffect, useState } from 'react'
import { RTCVideoView } from 'nitro-ui-webrtc-view'
import { ScreenCapture, type ScreenCaptureStatus } from 'nitro-ui-webrtc-screen'

export function ScreenSharePreview() {
  const [status, setStatus] = useState<ScreenCaptureStatus>(() => ScreenCapture.getStatus())

  useEffect(() => {
    const sub = ScreenCapture.addOnStatusChangeListener(setStatus)
    return () => sub.remove()
  }, [])

  async function toggleShare() {
    if (status.state === 'capturing') {
      await ScreenCapture.stopCapture()
      return
    }
    const next = await ScreenCapture.startCapture({
      width: 1280,
      height: 720,
      fps: 30,
      // Optional iOS system-wide Broadcast Upload Extension settings:
      // appGroupId: 'group.com.yourapp.broadcast',
      // broadcastExtensionBundleId: 'com.yourapp.broadcast',
    })
    setStatus(next)
  }

  return (
    <RTCVideoView
      track={
        status.activeTrackId !== undefined
          ? { id: status.activeTrackId, isLocal: true }
          : undefined
      }
      objectFit="contain"
      layout={{ flex: 1 }}
    />
  )
}
```

---

## API Reference

| Method | Signature | Description |
|---|---|---|
| `ScreenCapture.isSupported()` | `() => boolean` | Returns `true` if ReplayKit (iOS) or `MediaProjection` (Android) is available. |
| `ScreenCapture.getStatus()` | `() => ScreenCaptureStatus` | Current state (`'idle' \| 'starting' \| 'capturing' \| 'stopped' \| 'error'`), `isSupported`, `activeTrackId`, `errorMessage`. |
| `ScreenCapture.startCapture(options)` | `(options: ScreenCaptureOptions) => Promise<ScreenCaptureStatus>` | Requests system permission and starts screen capture. |
| `ScreenCapture.stopCapture()` | `() => Promise<void>` | Stops capture and tears down the Android foreground service cleanly. |
| `ScreenCapture.addOnStatusChangeListener(cb)` | `(cb: (status: ScreenCaptureStatus) => void) => { remove(): void }` | Subscribes to capture start, stop, and OS interruption events. |

---

## License

MIT © [Qusai Eilouti](https://github.com/qusaieilouti99)
