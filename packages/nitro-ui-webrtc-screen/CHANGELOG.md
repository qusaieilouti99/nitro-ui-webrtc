# nitro-ui-webrtc-screen

## 0.1.1

- Published via tokenless GitHub Actions OIDC Trusted Publishing with SLSA v1 provenance (no runtime or API changes from `0.1.0`).

## 0.1.0

First public release. The screen captured as a live video track for `nitro-ui-webrtc`, sent and rendered like a camera.

### Highlights

- **One API.** `ScreenCapture.startCapture()`, `stopCapture()`, `getStatus()`, `isSupported()` and `addOnStatusChangeListener()`. The status carries an `activeTrackId` that `MediaDevices.getVideoTrack()` turns into a `VideoTrack`.
- **iOS in-app capture.** Works with no extra setup and records your own app through ReplayKit.
- **iOS system-wide capture.** A Broadcast Upload Extension template (`templates/ios-broadcast-extension/SampleHandler.swift`) streams frames to the app through an App Group.
- **Android.** `MediaProjection` with the system consent dialog, Chromium's screen capturer, and the foreground service Android requires.

### Platform notes

- Video only. Screen audio is not captured on either platform.
- Android apps must declare the `FOREGROUND_SERVICE` and `FOREGROUND_SERVICE_MEDIA_PROJECTION` permissions and the `ScreenCaptureForegroundService` service in their manifest.
- iOS system-wide capture needs a Broadcast Upload Extension target and one App Group shared by the app and the extension.
