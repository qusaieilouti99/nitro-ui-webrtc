# `nitro-ui-webrtc-processors`

**Pre-encode GPU video filters for [`nitro-ui-webrtc`](../nitro-ui-webrtc/README.md).**

---

## How Video Processing Works

`VideoProcessor` attaches into `nitro-ui-webrtc`'s **local camera capture pipeline** before frames enter Chromium's `RTCVideoSource`:

```text
Camera -> VideoProcessor (Metal / OpenGL ES 2.0) -> RTCVideoSource -> Local <RTCVideoView>
                                                                   -> Hardware Encoder -> Remote Peer
```

Because processing runs **pre-encode** and **off NitroUI's UI thread**:
- Both your local `<RTCVideoView />` and remote peers see the filtered video.
- It only affects **local** video tracks (remote decoded tracks are not modified).
- You can apply, change, or clear filters before or after `pc.addTrack(videoTrack)` with no SDP renegotiation.

### Native Video Engines
- **iOS:** Metal `CIContext` + IOSurface-backed NV12 `CVPixelBufferPool`.
- **Android:** OpenGL ES 2.0 unified `GlShader` with a 6-slot `AtomicBoolean`-tracked FBO pool (`TextureBufferImpl` release callbacks + `GLES20.glFinish()` sync to prevent flicker when encoder and renderer read concurrently), plus an automatic I420 software fallback for non-texture frames.
- **Built-in filters:** `'none' | 'blur' | 'noir' | 'sepia' | 'pixelate' | 'vivid' | 'invert'` (intensity `0.0` to `1.0`).

---

## Installation

```bash
bun add nitro-ui-webrtc nitro-ui-webrtc-processors
bun run nitro-ui prepare
```

---

## Usage

Apply a filter to any live local `VideoTrack` (or pass `'*'` to apply to all local camera tracks):

```tsx
import { useEffect } from 'react'
import { RTCVideoView, type VideoTrack } from 'nitro-ui-webrtc'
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

Or globally for every local camera track:

```ts
applyVideoFilter('*', 'noir', 0.85)
clearVideoFilter('*')
```

---

## `AudioProcessor` (No-Op Today)

`AudioProcessor` exposes a registry API (`'none' | 'noise-gate' | 'high-pass' | 'voice-clarity' | 'gain-boost' | 'robot'`), **but it has no audible effect on outbound call audio today on either platform**:
- `nitro-ui-webrtc` currently instantiates Chromium's default audio device module with no ADM injection API.
- On **Android**, `JavaAudioDeviceModule`'s sample callback only receives a copy for monitoring/recording rather than mutating outbound audio before Opus encoding.
- On **iOS**, `processAudioSamples` is never invoked by the default CoreAudio ADM.

Do not rely on `AudioProcessor` for live voice processing yet.

---

## API Reference

| Export | Signature | Notes |
|---|---|---|
| `applyVideoFilter` | `(trackOrId: VideoTrack \| string, filter: VideoFilterType, intensity?: number) => void` | Applies a pre-encode GPU filter to a local `VideoTrack`, a track ID string, or `'*'`. |
| `clearVideoFilter` | `(trackOrId: VideoTrack \| string) => void` | Removes any active video filter from that track. |
| `getActiveVideoFilter` | `(trackOrId: VideoTrack \| string) => VideoFilterType` | Returns the active filter name. |
| `VideoProcessor` | `.setFilter(trackId, filter, intensity?)`, `.clearFilter(trackId)`, `.getActiveFilter(trackId)` | Underlying Nitro v1 `HybridObject` singleton. |
| `AudioProcessor` | `.setFilter(trackId, filter, intensity?)`, `.clearFilter(trackId)`, `.getActiveFilter(trackId)` | Registry API only; no audible effect on outbound audio today. |

Want to plug in CoreML background segmentation or MediaPipe? See [`docs/PLUGINS.md`](../../docs/PLUGINS.md).

## License

MIT © [Qusai Eilouti](https://github.com/qusaieilouti99)
