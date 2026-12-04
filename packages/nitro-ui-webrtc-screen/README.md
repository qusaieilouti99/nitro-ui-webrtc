# `nitro-ui-webrtc-screen`

**Native screen capture preview plugin (iOS ReplayKit + Android `MediaProjection`) for [`nitro-ui-webrtc`](../nitro-ui-webrtc/README.md).**

> **Important limitation:** You **cannot send the captured screen over a `PeerConnection` from JavaScript yet**. `ScreenCapture.startCapture` registers the native `RTCVideoTrack` under `status.activeTrackId` so `<RTCVideoView />` can preview it locally, but does not yet return a JS `VideoTrack` `HybridObject` for `pc.addTrack(...)` or `sender.replaceTrack(...)`.

---

## Current Capabilities & Limitations

- **iOS in-app capture (ready for local preview):** Calling `ScreenCapture.startCapture(...)` without `broadcastExtensionBundleId` uses `RPScreenRecorder` with zero extra Xcode targets and feeds a live native track under `status.activeTrackId`.
- **iOS system-wide broadcast (extension template only):** Passing `broadcastExtensionBundleId` opens `RPSystemBroadcastPickerView`. A starter extension template that streams NV12 frames over an App Group Unix socket is included in [`templates/ios-broadcast-extension/SampleHandler.swift`](./templates/ios-broadcast-extension/SampleHandler.swift), **but the host-side socket receiver is not wired into `HybridScreenCapture.swift` yet**.
- **Android `MediaProjection` (experimental / requires manual host wiring):** Uses `ScreenCapturerAndroid` + `ScreenCaptureForegroundService`, with three current caveats:
  1. Your host `MainActivity` must forward `onActivityResult` (`requestCode == 0x5753`) to `HybridScreenCapture.provideMediaProjectionResult(resultCode, data)`.
  2. `provideMediaProjectionResult` does not emit a status change event to JS, and denying the consent dialog leaves `status.state` at `'starting'`.
  3. The consent `Intent` is currently cached across calls; Android 14+ rejects reusing a `MediaProjection` token across sessions.

---

## Installation

```bash
bun add nitro-ui-webrtc nitro-ui-webrtc-screen
bun run nitro-ui prepare
```

### Android Setup (Foreground Service for Android 14+)

1. Add the foreground service permission and `<service>` to your `AndroidManifest.xml`:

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

2. Forward the system `MediaProjection` consent dialog result in your host `MainActivity`:

```kotlin
import android.content.Intent
import com.margelo.nitro.renderer.NitroActivity
import com.margelo.nitro.webrtcscreen.HybridScreenCapture

class MainActivity : NitroActivity() {
  @Deprecated("Deprecated in Java")
  override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
    super.onActivityResult(requestCode, resultCode, data)
    if (requestCode == 0x5753) {
      HybridScreenCapture.provideMediaProjectionResult(resultCode, data)
    }
  }
}
```

The first call to `ScreenCapture.startCapture(...)` launches the system consent dialog and returns `state: 'starting'`. After the user approves and `provideMediaProjectionResult(...)` runs, call `ScreenCapture.startCapture(...)` again to begin capturing.

---

## Usage (Capturing & Previewing with `<RTCVideoView />`)

```tsx
import { useEffect, useState } from 'react'
import { RTCVideoView } from 'nitro-ui-webrtc'
import { ScreenCapture, type ScreenCaptureStatus } from 'nitro-ui-webrtc-screen'

export function ScreenSharePreview({ sharing }: { sharing: boolean }) {
  const [status, setStatus] = useState<ScreenCaptureStatus>(() => ScreenCapture.getStatus())

  useEffect(() => {
    const sub = ScreenCapture.addOnStatusChangeListener(setStatus)
    return () => sub.remove()
  }, [])

  useEffect(() => {
    if (sharing) {
      ScreenCapture.startCapture({ width: 1280, height: 720, fps: 30 })
        .then(setStatus)
        .catch(console.error)
    } else {
      ScreenCapture.stopCapture().catch(console.error)
    }
  }, [sharing])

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
| `ScreenCapture.isSupported()` | `() => boolean` | Returns `true` if ReplayKit (iOS) or `MediaProjection` (Android API 21+) is available. |
| `ScreenCapture.getStatus()` | `() => ScreenCaptureStatus` | Current `{ state, isSupported, activeTrackId?, errorMessage? }` snapshot. |
| `ScreenCapture.startCapture(options)` | `(options: ScreenCaptureOptions) => Promise<ScreenCaptureStatus>` | Starts capture (or launches the Android `MediaProjection` consent prompt on the first call). |
| `ScreenCapture.stopCapture()` | `() => Promise<void>` | Stops capture, unregisters the track, and stops the Android foreground service. |
| `ScreenCapture.addOnStatusChangeListener(cb)` | `(cb: (status: ScreenCaptureStatus) => void) => { remove(): void }` | Subscribes to capture start, stop, and OS interruption updates. |

## License

MIT © [Qusai Eilouti](https://github.com/qusaieilouti99)
