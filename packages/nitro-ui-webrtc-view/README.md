# `nitro-ui-webrtc-view`

**Hardware-accelerated native `<RTCVideoView />` plugin for [`nitro-ui-webrtc`](../nitro-ui-webrtc/README.md).**

`<RTCVideoView />` subclasses `nitro-ui-renderer`'s native `View`, so live WebRTC video works cleanly with rounded corners, gestures, scroll containers, overlays, and animations.

- **iOS:** Direct `AVSampleBufferDisplayLayer` hardware scanout with Metal upright frame rotation, native `AVPictureInPictureController` (`startPiP` / `stopPiP`), and PNG frame snapshots (`captureFrameToFile`).
- **Android:** Single process-wide shared `EglBase` (zero per-view EGL OOM crashes in call grids) with selectable `TextureView` (`androidRenderMode="texture"`) or `SurfaceView` (`androidRenderMode="surface"`).

---

## Installation

```bash
bun add nitro-ui-webrtc nitro-ui-webrtc-view
bun run nitro-ui prepare
```

*(Also re-exported from `nitro-ui-webrtc` so you can import `RTCVideoView` from either package.)*

---

## Complete Connection Example (Local PiP + Remote Stage)

```tsx
import { useEffect, useRef, useState } from 'react'
import { View } from 'nitro-ui-renderer'
import { MediaDevices, PeerConnection, type VideoTrack } from 'nitro-ui-webrtc'
import { RTCVideoView, type NativeRTCVideoView } from 'nitro-ui-webrtc-view'

export function TwoPartyStage({ pc }: { pc: PeerConnection }) {
  const remoteViewRef = useRef<NativeRTCVideoView | null>(null)
  const [localTrack, setLocalTrack] = useState<VideoTrack | undefined>(undefined)
  const [remoteTrack, setRemoteTrack] = useState<VideoTrack | undefined>(undefined)

  useEffect(() => {
    let active = true

    // Local camera track -> attach to PeerConnection AND pass to local PiP view
    MediaDevices.getUserMedia({
      enableVideo: true,
      enableAudio: true,
      video: { facing: 'front', width: 1280, height: 720, fps: 30 },
    }).then((media) => {
      if (!active) return
      if (media.videoTrack) {
        pc.addTrack(media.videoTrack, ['local'])
        setLocalTrack(media.videoTrack)
      }
      if (media.audioTrack) {
        pc.addTrack(media.audioTrack, ['local'])
      }
    })

    // Remote video track -> arrives from PeerConnection onTrack listener
    const sub = pc.addOnTrackListener((ev) => {
      if (ev.track.kind === 'video') {
        setRemoteTrack(ev.track as VideoTrack)
      }
    })

    return () => {
      active = false
      sub.remove()
    }
  }, [pc])

  return (
    <View layout={{ flex: 1 }}>
      {/* Remote full-screen video */}
      <RTCVideoView
        ref={remoteViewRef}
        track={remoteTrack}
        mirror={false}
        objectFit="cover"
        androidRenderMode="texture"
        enablePiP
        onFirstFrameRendered={() => console.log('Remote first frame rendered')}
        onVideoSizeChanged={({ width, height }) => console.log(`Remote ${width}x${height}`)}
        style={{ cornerRadius: 20 }}
        layout={{ flex: 1 }}
      />

      {/* Local floating preview PiP */}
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

### Imperative Actions via `ref`

```ts
await remoteViewRef.current?.startPiP() // iOS native Picture-in-Picture
await remoteViewRef.current?.stopPiP()
const pngFilePath = await remoteViewRef.current?.captureFrameToFile()
```

---

## Props & Choosing `androidRenderMode`

| Prop | Type | Default | Notes |
|---|---|---|---|
| `track` | `VideoTrack \| { id: string; isLocal: boolean }` | `undefined` | Pass any local or remote `VideoTrack` (or `{ id, isLocal }` from `ScreenCapture`). |
| `objectFit` | `'cover' \| 'contain'` | `'cover'` | Aspect-fill or letterbox inside the view bounds. |
| `mirror` | `boolean` | `false` | Horizontal flip (typically `true` for front camera preview, `false` for remote peers). |
| `androidRenderMode` | `'texture' \| 'surface'` | `'texture'` | Use `'texture'` when clipping to rounded corners, overlaying UI, or inside a `ScrollView`. Use `'surface'` for absolute lowest latency on non-scrolling full-screen views. |
| `enablePiP` | `boolean` | `false` | Enables iOS `AVPictureInPictureController` on this view. |
| `onFirstFrameRendered` | `() => void` | `undefined` | Fires once when the first video frame paints to screen. |
| `onVideoSizeChanged` | `(size: { width: number; height: number }) => void` | `undefined` | Fires whenever the decoded stream resolution changes. |

---

## License

MIT © [Qusai Eilouti](https://github.com/qusaieilouti99)
