# `nitro-ui-webrtc-processors`

**Pre-encode GPU video filters for [`nitro-ui-webrtc`](../nitro-ui-webrtc/README.md).**

---

## How Video Processing Works

`VideoProcessor` attaches into `nitro-ui-webrtc`'s **local camera and screen capture pipeline** before frames enter Chromium's `RTCVideoSource`:

```text
Camera / Screen -> VideoProcessor (Metal / OpenGL ES 3.0) -> RTCVideoSource -> Local <RTCVideoView>
                                                                             -> Hardware Encoder -> Remote Peer
```

Because processing runs **pre-encode** and **off NitroUI's UI thread**:
- Both your local `<RTCVideoView />` and remote peers see the filtered video.
- It only affects **local** video tracks (remote decoded tracks are not modified).
- You can apply, change, or clear filters before or after `pc.addTrack(videoTrack)` with no SDP renegotiation.

### Native Video Engines
- **iOS:** Metal-backed CoreImage filters with pooled NV12 output buffers and color-space attachment preservation (resources flushed on `clearFilter`).
- **Android:** OpenGL ES 3.0/2.0 GPU shader pipeline with pooled FBOs and CPU I420 fallback (resources released on `clearFilter`).
- **Built-in filters:** `'none' | 'blur' | 'noir' | 'sepia' | 'pixelate' | 'vivid' | 'invert'` (intensity `0.0` to `1.0`).

---

## Installation

```bash
bun add nitro-ui-webrtc nitro-ui-webrtc-processors
bun run nitro-ui prepare
```

---

## Usage

Apply a filter to any live local `VideoTrack` (or pass `'*'` to apply to all local tracks):

```tsx
import { useEffect } from 'react'
import type { VideoTrack } from 'nitro-ui-webrtc'
import { RTCVideoView } from 'nitro-ui-webrtc-view'
import {
  applyVideoFilter,
  clearVideoFilter,
  type VideoFilterType,
} from 'nitro-ui-webrtc-processors'

export function FilteredPreview({
  localVideo,
  filter,
  intensity = 0.85,
}: {
  localVideo?: VideoTrack
  filter: VideoFilterType
  intensity?: number
}) {
  useEffect(() => {
    if (!localVideo) return
    if (filter === 'none') {
      clearVideoFilter(localVideo)
    } else {
      applyVideoFilter(localVideo, filter, intensity)
    }
    return () => {
      clearVideoFilter(localVideo)
    }
  }, [localVideo, filter, intensity])

  return <RTCVideoView track={localVideo} mirror objectFit="cover" layout={{ flex: 1 }} />
}
```

Or globally for every local video track:

```ts
applyVideoFilter('*', 'noir', 0.85)
clearVideoFilter('*')
```

---

## API Reference

| Export | Summary |
|---|---|
| `applyVideoFilter(trackOrId, filter, intensity?)` | Applies a pre-encode GPU filter to a local `VideoTrack`, a track ID string, or `'*'`. |
| `clearVideoFilter(trackOrId)` | Removes any active video filter from that track (or `'*'`) and releases its GPU resources. |
| `getActiveVideoFilter(trackOrId)` | Returns the active `VideoFilterType` for that track. |
| `VideoProcessor` | Underlying Nitro v1 singleton (`setFilter`, `clearFilter`, `getActiveFilter`). |

Want to plug in CoreML background segmentation or MediaPipe? See [`docs/PLUGINS.md`](../../docs/PLUGINS.md).

## License

MIT © [Qusai Eilouti](https://github.com/qusaieilouti99)
