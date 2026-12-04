# 🎥 `nitro-ui-webrtc-view`

**Hardware-accelerated native `<RTCVideoView />` plugin for [`nitro-ui-webrtc`](../nitro-ui-webrtc/README.md).**

Subclasses `nitro-ui-renderer`'s native `View` so live WebRTC video participates seamlessly in synchronous NitroUI layout, corner radius, opacity, gestures, scroll containers, and spring animations.

---

## ✨ Platform Architecture

- **iOS:** Direct `AVSampleBufferDisplayLayer` hardware compositor scanout with Metal `CIContext` upright `RTCVideoFrame.rotation` normalization, native `AVPictureInPictureController` (`startPiP` / `stopPiP`), and PNG frame snapshots (`captureFrameToFile`).
- **Android:** Single process-wide shared `EglBase` (zero multi-context OOM crashes in call grids) with selectable `TextureView` (`androidRenderMode="texture"`, ideal for rounded corners and scrolling) or `SurfaceView` (`androidRenderMode="surface"`, minimum glass-to-glass latency).

---

## 📦 Installation

```bash
bun add nitro-ui-webrtc nitro-ui-webrtc-view
bun run nitro-ui prepare
```

*(Also re-exported from `nitro-ui-webrtc` for single-import convenience.)*

---

## 🚀 Usage

```tsx
import { useRef } from 'react'
import { RTCVideoView, type NativeRTCVideoView } from 'nitro-ui-webrtc-view'

export function VideoStage({ track }: { track?: { id: string; isLocal: boolean } }) {
  const viewRef = useRef<NativeRTCVideoView | null>(null)

  return (
    <RTCVideoView
      ref={viewRef}
      track={track}
      mirror={false}
      objectFit="cover"
      androidRenderMode="texture"
      enablePiP
      onFirstFrameRendered={() => console.log('First frame rendered')}
      onVideoSizeChanged={({ width, height }) => console.log(`${width}x${height}`)}
      style={{ cornerRadius: 20 }}
      layout={{ flex: 1 }}
    />
  )
}
```

### Imperative Ref Actions

```ts
await viewRef.current?.startPiP()
await viewRef.current?.stopPiP()
const pngPath = await viewRef.current?.captureFrameToFile()
```

---

## 📄 License

MIT © [Qusai Eilouti](https://github.com/qusaieilouti99)
