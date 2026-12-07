# nitro-ui-webrtc-view

## Unreleased

### Breaking

- **Picture-in-Picture is removed.** The `enablePiP` prop and the `startPiP()` and `stopPiP()` methods are gone. Delete them from your code. Picture-in-Picture belongs to a call-level plugin built on `NitroWebRTCSPI`, and no such plugin ships yet.

### Changed

- The view is now only a renderer: `<RTCVideoView />` and `captureFrameToFile()`.
- On iOS the view always stops receiving frames when it leaves the window and starts again when it returns.

## 0.1.1

- Published via tokenless GitHub Actions OIDC Trusted Publishing with SLSA v1 provenance (no runtime or API changes from `0.1.0`).

## 0.1.0

First public release. A native `<RTCVideoView />` for NitroUI that draws `nitro-ui-webrtc` video tracks.

### Highlights

- **One component.** `<RTCVideoView track={videoTrack} />` with `mirror`, `objectFit` (`cover` or `contain`), `onFirstFrameRendered` and `onVideoSizeChanged`.
- **Picture-in-Picture.** `startPiP()` and `stopPiP()` on the view ref. On iOS, `enablePiP` also floats the video by itself when the app is left mid-call.
- **Snapshots.** `captureFrameToFile()` writes the frame on screen to a PNG and resolves with its path.
- **iOS renderer.** `AVSampleBufferDisplayLayer` fed from a serial render queue that always shows the latest frame, with a zero-copy path for hardware-decoded frames.
- **Android renderer.** `TextureView` (default) or `SurfaceView`, chosen with `androidRenderMode`, drawing on the EGL context shared with the core engine.

### Platform notes

- On Android, `startPiP()` puts the whole Activity into Picture-in-Picture (API 26+), `stopPiP()` resolves without doing anything, and `enablePiP` has no effect. The Activity must declare `android:supportsPictureInPicture="true"`.
- `captureFrameToFile()` rejects until the view has drawn its first frame.
