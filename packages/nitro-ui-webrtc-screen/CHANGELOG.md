# nitro-ui-webrtc-screen

## Unreleased

### Added

- **Screen audio.** `startCapture({ captureAudio: true })` captures what the device is playing and mixes it into the call's outgoing audio, after echo cancellation and noise suppression. `audioGain` sets the level from `0` to `2`.
- **Live controls.** `ScreenCapture.setAudioGain(gain)` and `ScreenCapture.setAudioMuted(muted)` change the screen audio during a capture. `ScreenCapture.isAudioCaptureSupported()` reports whether the engine and OS can capture it.
- **Status fields.** `ScreenCaptureStatus` gains `audioCaptured` and `audioWarning`. Audio is optional: when it cannot start, video still does, and `audioWarning` says why.
- **iOS.** In-app capture takes your app's audio from ReplayKit. System-wide capture takes it from the Broadcast Upload Extension, which now sends audio over the App Group socket as `'PCM1'` packets.
- **Android.** `AudioPlaybackCapture` on the same `MediaProjection` session as the video, for media, game and unknown usages.
- **Works alongside noise suppression.** The mixer attaches as its own stage of the core's audio bridge chain, after the denoise stage, so `nitro-ui-webrtc-noise-suppression` keeps running and does not treat the shared sound as noise.

### Changed

- **The Broadcast Upload Extension template changed.** Copy `templates/ios-broadcast-extension/SampleHandler.swift` into your extension again to get audio. An extension built from the older template keeps working for video and sends no audio. The new template needs this version of the package in the app: an older app does not understand the audio packets and drops the connection.
- Needs a `nitro-ui-webrtc` release with the audio stage chain (`NitroWebRTCSPI.attachAudioStage`).

### Platform notes

- Screen audio is mixed into the microphone track, in mono. It is not a separate track, it needs a local audio track that is being sent, and disabling that track silences it.
- Android needs API 29 or newer and the `RECORD_AUDIO` permission, and captures nothing from apps that opt out with `android:allowAudioPlaybackCapture="false"`.
- Not tested end-to-end on physical devices yet. The mixer is covered by host tests under AddressSanitizer, UndefinedBehaviorSanitizer and ThreadSanitizer.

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
