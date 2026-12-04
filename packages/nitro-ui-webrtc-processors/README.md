# `nitro-ui-webrtc-processors`

**Pre-encode GPU video filters (and experimental Audio DSP hook) for [`nitro-ui-webrtc`](../nitro-ui-webrtc/README.md).**

---

## How Video Processing Hooks Into Your Connection

`VideoProcessor` attaches directly into `nitro-ui-webrtc`'s **local camera capture pipeline** before frames enter Chromium's `RTCVideoSource`:

```text
Camera -> VideoProcessor (Metal / OpenGL ES 2.0) -> RTCVideoSource -> Local <RTCVideoView>
                                                                   -> Chromium Hardware Encoder -> Remote Peer
```

Because processing runs **pre-encode** and **strictly off NitroUI's single UI thread**:
- Both your **local `<RTCVideoView>`** and the **remote WebRTC peer** see the processed video at full frame rate.
- It only applies to **local** video tracks (remote decoded tracks are untouched).
- You can apply, switch, or clear filters **before or after** `pc.addTrack(videoTrack)` with zero renegotiation.

### Native Video Engines
- **iOS:** Metal `CIContext` + IOSurface-backed NV12 `CVPixelBufferPool`.
- **Android:** Zero-CPU-copy OpenGL ES 2.0 unified `GlShader` + 3-slot `GlTextureFrameBuffer` ring pool on `SurfaceTextureHelper`'s EGL thread, with automatic I420 software fallback for non-texture frames.
- **Built-in filters:** `'none' | 'blur' | 'noir' | 'sepia' | 'pixelate' | 'vivid' | 'invert'` (intensity `0.0` to `1.0`).

---

## Installation

```bash
bun add nitro-ui-webrtc nitro-ui-webrtc-view nitro-ui-webrtc-processors
bun run nitro-ui prepare
```

---

## Complete Connection Example

```tsx
import { useEffect, useState } from 'react'
import { MediaDevices, PeerConnection, RTCVideoView, type VideoTrack } from 'nitro-ui-webrtc'
import {
  applyVideoFilter,
  clearVideoFilter,
  type VideoFilterType,
} from 'nitro-ui-webrtc-processors'

export function FilteredCameraCall({ pc }: { pc: PeerConnection }) {
  const [localVideo, setLocalVideo] = useState<VideoTrack | undefined>(undefined)
  const [filter, setFilter] = useState<VideoFilterType>('none')

  useEffect(() => {
    let active = true
    let track: VideoTrack | undefined

    MediaDevices.getUserMedia({
      enableVideo: true,
      enableAudio: true,
      video: { facing: 'front', width: 1280, height: 720, fps: 30 },
    }).then((media) => {
      if (!active) {
        media.videoTrack?.stop()
        media.audioTrack?.stop()
        return
      }
      track = media.videoTrack
      if (track) {
        // Attach the local track to PeerConnection as usual
        pc.addTrack(track, ['local-stream'])
        setLocalVideo(track)
      }
      if (media.audioTrack) {
        pc.addTrack(media.audioTrack, ['local-stream'])
      }
    })

    return () => {
      active = false
      if (track) {
        clearVideoFilter(track)
        track.stop()
      }
    }
  }, [pc])

  // Switch GPU filters live mid-call (affects both local preview and remote peer)
  function selectFilter(next: VideoFilterType) {
    setFilter(next)
    if (!localVideo) return
    if (next === 'none') {
      clearVideoFilter(localVideo)
    } else {
      applyVideoFilter(localVideo, next, 0.85)
    }
  }

  return (
    <RTCVideoView
      track={localVideo}
      mirror
      objectFit="cover"
      layout={{ flex: 1 }}
    />
  )
}
```

You can also target all local camera tracks globally using the wildcard `'*'`:

```ts
applyVideoFilter('*', 'noir', 0.85)
clearVideoFilter('*')
```

---

## `AudioProcessor` (Experimental / Custom ADM Hook)

`AudioProcessor` registers native PCM16 DSP transforms (`'none' | 'noise-gate' | 'high-pass' | 'voice-clarity' | 'gain-boost' | 'robot'`) into `nitro-ui-webrtc`'s audio processor registry:

```ts
import { AudioProcessor } from 'nitro-ui-webrtc-processors'

AudioProcessor.setFilter('*', 'voice-clarity', 0.75)
AudioProcessor.clearFilter('*')
```

**Current platform limitation:** Stock upstream Chromium binaries do not allow mutating outbound microphone PCM16 samples in place before Opus encoding without supplying a custom `RTCAudioDevice` (iOS) or custom `AudioDeviceModule` (Android). On stock Android `JavaAudioDeviceModule`, the callback receives a copy for monitoring/recording rather than altering the outbound stream, and iOS's default CoreAudio ADM does not invoke external capture hooks. Use `AudioProcessor` only when paired with a custom ADM integration (see [`docs/PLUGINS.md`](../../docs/PLUGINS.md)).

---

## API Reference

| Export | Signature | Notes |
|---|---|---|
| `applyVideoFilter` | `(trackOrId: VideoTrack \| string, filter: VideoFilterType, intensity?: number) => void` | Applies a pre-encode GPU filter to a local `VideoTrack`, a track ID string, or `'*'`. |
| `clearVideoFilter` | `(trackOrId: VideoTrack \| string) => void` | Removes any active video filter from that track. |
| `getActiveVideoFilter` | `(trackOrId: VideoTrack \| string) => VideoFilterType` | Returns the currently active filter name. |
| `VideoProcessor` | `.setFilter(trackId, filter, intensity?)`, `.clearFilter(trackId)`, `.getActiveFilter(trackId)` | Underlying Nitro v1 `HybridObject` singleton. |
| `AudioProcessor` | `.setFilter(trackId, filter, intensity?)`, `.clearFilter(trackId)`, `.getActiveFilter(trackId)` | Experimental PCM16 DSP registry hook (requires custom ADM for outbound injection). |

Want to plug in CoreML background segmentation, MediaPipe, RNNoise, or Krisp? See the [Plugin Authoring Guide](../../docs/PLUGINS.md).

---

## License

MIT © [Qusai Eilouti](https://github.com/qusaieilouti99)
