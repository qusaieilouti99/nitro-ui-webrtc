# `nitro-ui-webrtc-view`

**Hardware-accelerated native `<RTCVideoView />` for [`nitro-ui-webrtc`](../nitro-ui-webrtc/README.md).**

`<RTCVideoView />` subclasses `nitro-ui-renderer`'s native `View`, so live WebRTC video works with rounded corners, overlays, gestures, scroll containers, and animations.

- **iOS:** `AVSampleBufferDisplayLayer` hardware scanout with off-main buffer conversion/sample creation and main-thread serialized layer enqueue (with `window != nil` / non-zero bounds guards, `isReadyForMoreMediaData` backpressure dropping, and automatic flush recovery), zero-copy `CATransform3D` rotation when PiP is off (with Metal BGRA rotation enabled only during PiP and lazy snapshot rotation), Accelerate (`vImage`) + pooled NV12 I420 conversion, native `AVPictureInPictureController` (`startPiP` / `stopPiP`), and PNG frame snapshots (`captureFrameToFile`).
- **Android:** Single process-wide shared `EglBase` (avoids per-view EGL OOM crashes in call grids), selectable `TextureView` (with exact `Matrix` letterboxing in `'contain'` mode and non-blocking `SurfaceTexture` teardown) or `SurfaceView`, deterministic `dispose()` cleanup, Activity Picture-in-Picture (`startPiP` on API 26+ matching live video aspect ratio), and off-render-thread PNG frame snapshots (`captureFrameToFile`).

---

## Installation

`nitro-ui-webrtc-view` is installed separately from the headless `nitro-ui-webrtc` core (so audio-only and DataChannel apps don't pull in UI/renderer dependencies):

```bash
bun add nitro-ui-webrtc nitro-ui-webrtc-view
bun run nitro-ui prepare
```

---

## Usage (Remote Stage + Local Preview PiP)

Pass your negotiated `localTrack` and `remoteTrack` (see [`packages/nitro-ui-webrtc/README.md`](../nitro-ui-webrtc/README.md) for permissions, capture, and SDP negotiation) directly to `<RTCVideoView />`:

```tsx
import { useRef } from 'react'
import { View } from 'nitro-ui-renderer'
import type { VideoTrack } from 'nitro-ui-webrtc'
import { RTCVideoView, type NativeRTCVideoView } from 'nitro-ui-webrtc-view'

export function TwoPartyStage({
  localTrack,
  remoteTrack,
}: {
  localTrack?: VideoTrack
  remoteTrack?: VideoTrack
}) {
  const remoteViewRef = useRef<NativeRTCVideoView | null>(null)

  return (
    <View layout={{ flex: 1 }}>
      <RTCVideoView
        ref={remoteViewRef}
        track={remoteTrack}
        mirror={false}
        objectFit="cover"
        androidRenderMode="texture"
        enablePiP
        onFirstFrameRendered={() => console.log('Remote first frame painted')}
        onVideoSizeChanged={({ width, height, rotation }) =>
          console.log(`Remote ${width}x${height} (${rotation} deg)`)
        }
        style={{ cornerRadius: 20 }}
        layout={{ flex: 1 }}
      />

      {localTrack !== undefined ? (
        <RTCVideoView
          track={localTrack}
          mirror
          objectFit="cover"
          androidRenderMode="texture"
          style={{ cornerRadius: 14 }}
          layout={{ position: 'absolute', right: 12, bottom: 12, width: 100, height: 144 }}
        />
      ) : null}
    </View>
  )
}
```

### Imperative Methods via `ref`

```ts
await remoteViewRef.current?.startPiP()
await remoteViewRef.current?.stopPiP()
const pngFilePath = await remoteViewRef.current?.captureFrameToFile()
```

### Platform Gotchas

- **iOS Simulator:** There is no simulator camera; `MediaDevices.getUserMedia` returns a blank `VideoTrack` with `isLocal: false`. Test camera preview on a physical device.
- **iOS Picture-in-Picture:** Requires `enablePiP` on `<RTCVideoView />` and `UIBackgroundModes` -> `audio` in `Info.plist`. Calling `startPiP()` lazily enables PiP and waits for `isPictureInPicturePossible` before starting. Note that the local camera pauses while the app is backgrounded in PiP because multitasking camera access is not enabled by default.
- **Android Picture-in-Picture:** `startPiP()` enters full-Activity PiP on API 26+ using the rendered video's live aspect ratio (clamped to Android's valid `[1/2.39, 2.39]` bounds, falling back to `16:9` before the first frame). Requires `android:supportsPictureInPicture="true"` on your `<activity>` in `AndroidManifest.xml`. `stopPiP()` is a no-op on Android because the OS controls exiting Activity PiP.

---

## Props

| Prop | Values / Default | Notes |
|---|---|---|
| `track` | `VideoTrack` or `{ id, isLocal }` (`undefined`) | Any local, remote, or screen capture track. Automatically detached on unmount. |
| `objectFit` | `'cover'` (default) or `'contain'` | Aspect-fill or exact letterbox inside view bounds. |
| `mirror` | `boolean` (`false`) | Horizontal flip (typically `true` for front camera). |
| `androidRenderMode` | `'texture'` (default) or `'surface'` | `'texture'` supports rounded corners, overlays, and scroll views; `'surface'` minimizes latency. |
| `enablePiP` | `boolean` (`false`) | Enables iOS `AVPictureInPictureController`. |
| `onFirstFrameRendered` | `() => void` | Fires once when the first frame paints. |
| `onVideoSizeChanged` | `(dims) => void` | Receives `{ width, height, rotation }` when dimensions change. |

## License

MIT © [Qusai Eilouti](https://github.com/qusaieilouti99)
