# 🖥️ `nitro-ui-webrtc-screen`

**Native screen sharing plugin (iOS ReplayKit + Android 14+ `MediaProjection`) for [`nitro-ui-webrtc`](../nitro-ui-webrtc/README.md).**

---

## ✨ Highlights

- **iOS:** Zero-setup in-app screen capture via `RPScreenRecorder`, plus `RPSystemBroadcastPickerView` system-wide broadcast trigger and a ready-to-drop Broadcast Upload Extension template in [`templates/ios-broadcast-extension/SampleHandler.swift`](./templates/ios-broadcast-extension/SampleHandler.swift).
- **Android:** `MediaProjection` + `ScreenCapturerAndroid` paired with an Android 14+ compliant `ScreenCaptureForegroundService` (`FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION`) that starts and stops automatically with capture lifecycle.

---

## 📦 Installation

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

## 🚀 Usage

```ts
import { ScreenCapture } from 'nitro-ui-webrtc-screen'

const status = await ScreenCapture.startCapture({
  width: 1280,
  height: 720,
  fps: 30,
  // Optional iOS system-wide Broadcast Upload Extension bundle ID:
  // iosBroadcastExtensionBundleId: 'com.yourapp.broadcast',
})

console.log(status.state, status.activeTrackId)

// Later:
await ScreenCapture.stopCapture()
```

---

## 📄 License

MIT © [Qusai Eilouti](https://github.com/qusaieilouti99)
