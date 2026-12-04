# `nitro-ui-webrtc-view`

**Hardware-accelerated native `<RTCVideoView />` for [`nitro-ui-webrtc`](../nitro-ui-webrtc/README.md).**

`<RTCVideoView />` subclasses `nitro-ui-renderer`'s native `View`, so live WebRTC video works with rounded corners, overlays, gestures, scroll containers, and animations.

- **iOS:** `AVSampleBufferDisplayLayer` hardware scanout with Metal upright frame rotation, native `AVPictureInPictureController` (`startPiP` / `stopPiP`), and PNG frame snapshots (`captureFrameToFile`).
- **Android:** Single process-wide shared `EglBase` (avoids per-view EGL OOM crashes in call grids), selectable `TextureView` or `SurfaceView`, Activity Picture-in-Picture (`startPiP` on API 26+), and PNG frame snapshots (`captureFrameToFile`).

---

## Installation

`nitro-ui-webrtc` already includes and re-exports `RTCVideoView`, or you can import from `nitro-ui-webrtc-view` directly:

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
- **iOS Picture-in-Picture:** Requires `enablePiP` on `<RTCVideoView />` and `UIBackgroundModes` -> `audio` in `Info.plist`. Note that the local camera pauses while the app is backgrounded in PiP because multitasking camera access is not enabled by default.
- **Android Picture-in-Picture:** `startPiP()` enters full-Activity PiP at a fixed 16:9 aspect ratio on API 26+ (requires `android:supportsPictureInPicture="true"` on your `<activity>` in `AndroidManifest.xml`). `stopPiP()` is a no-op on Android because the OS controls exiting Activity PiP.

---

## Props

| Prop | Type | Default | Notes |
|---|---|---|---|
| `track` | `VideoTrack \| { id: string; isLocal: boolean }` | `undefined` | Pass any local or remote `VideoTrack` (or `{ id, isLocal }` from `ScreenCapture`). |
| `objectFit` | `'cover' \| 'contain'` | `'cover'` | Aspect-fill (`'cover'`) or letterbox (`'contain'`) inside the view bounds. |
| `mirror` | `boolean` | `false` | Horizontal flip (typically `true` for front camera preview, `false` for remote peers). |
| `androidRenderMode` | `'texture' \| 'surface'` | `'texture'` | Use `'texture'` when clipping to rounded corners, overlaying UI, or inside scroll views. Use `'surface'` for lowest latency on full-screen non-scrolling video. |
| `enablePiP` | `boolean` | `false` | Enables iOS `AVPictureInPictureController` on this view. |
| `onFirstFrameRendered` | `() => void` | `undefined` | Fires once when the first frame renders. |
| `onVideoSizeChanged` | `(dims: { width: number; height: number; rotation: number }) => void` | `undefined` | Fires when the decoded video dimensions or rotation change. |

## License

MIT © [Qusai Eilouti](https://github.com/qusaieilouti99)
