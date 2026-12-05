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
- **iOS:** Shared Metal `CIContext` using immutable `CIImage.applyingFilter(...)` pipelines, `CVBufferPropagateAttachments` color-space preservation, and per-resolution capped (`maxPoolBufferCount: 16`, with fallback allocation on exhaustion) IOSurface-backed NV12 `CVPixelBufferPool`s, flushed cleanly on `clearFilter`.
- **Android:** OpenGL ES 2.0/3.0 unified `GlShader` with cached uniform locations, per-track GL resource release on `clearFilter`, and a 6-slot `AtomicBoolean`-tracked FBO pool synchronized via per-slot `GLES30.glFenceSync` + `glFlush()` (zero-stall GPU pipelining with passthrough on backpressure instead of CPU `toI420()` fallback). Genuine CPU `I420Buffer` frames use pooled scratch buffers and a cache-friendly row-major separable box blur.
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

## `AudioProcessor` & Runtime Capability Detection

`AudioProcessor` provides lock-free, per-channel PCM16 DSP filters (`'none' | 'noise-gate' | 'high-pass' | 'voice-clarity' | 'gain-boost' | 'robot'`) and exposes `AudioProcessor.isInPlaceAudioProcessingSupported` for honest runtime feature detection:

```ts
import { AudioProcessor } from 'nitro-ui-webrtc-processors'

if (AudioProcessor.isInPlaceAudioProcessingSupported) {
  AudioProcessor.setFilter('*', 'voice-clarity', 0.75)
}
```

**Important:** In default upstream Chromium builds, `AudioProcessor.isInPlaceAudioProcessingSupported` is `false` because:
- On **Android**, `JavaAudioDeviceModule`'s sample callback only receives a copy for monitoring/recording rather than mutating outbound audio before Opus encoding.
- On **iOS**, default CoreAudio ADM does not invoke `processAudioSamples` in-place.

In-place pre-Opus audio DSP activates only when linking a Chromium engine built with the `NitroAudioProcessingBridge` (`CustomProcessing`) hook.

---

## API Reference

| Export | Summary |
|---|---|
| `applyVideoFilter(trackOrId, filter, intensity?)` | Applies a pre-encode GPU filter to a local `VideoTrack`, a track ID string, or `'*'`. |
| `clearVideoFilter(trackOrId)` | Removes any active video filter from that track (or `'*'`) and releases its GPU resources. |
| `getActiveVideoFilter(trackOrId)` | Returns the active `VideoFilterType` for that track. |
| `VideoProcessor` | Underlying Nitro v1 singleton (`setFilter`, `clearFilter`, `getActiveFilter`). |
| `AudioProcessor` | PCM16 DSP registry (`isInPlaceAudioProcessingSupported`, `setFilter`, `clearFilter`, `getActiveFilter`). |

Want to plug in CoreML background segmentation or MediaPipe? See [`docs/PLUGINS.md`](../../docs/PLUGINS.md).

## License

MIT © [Qusai Eilouti](https://github.com/qusaieilouti99)
