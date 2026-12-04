# 🔥 `nitro-ui-webrtc-processors`

**Pre-encode GPU video filters and real-time Audio DSP plugin for [`nitro-ui-webrtc`](../nitro-ui-webrtc/README.md).**

Every filter runs strictly off NitroUI's single UI thread before Chromium encodes the stream, so both your local preview and remote WebRTC peers see and hear the processed media at full frame rate.

---

## ✨ Native Engines

- **iOS Video:** Metal `CIContext` + IOSurface-backed NV12 `CVPixelBufferPool` (`blur`, `noir`, `sepia`, `pixelate`, `vivid`, `invert`).
- **Android Video:** Zero-CPU-copy **OpenGL ES 2.0** unified `GlShader` + 3-slot `GlTextureFrameBuffer` ring pool on `SurfaceTextureHelper`'s EGL thread, with automatic I420 fallback for software sources.
- **Audio DSP (iOS & Android):** Real-time native PCM16 audio transforms (`noise-gate`, `high-pass`, `voice-clarity`, `gain-boost`, `robot`) plugged into the core audio capture registry.

---

## 📦 Installation

```bash
bun add nitro-ui-webrtc nitro-ui-webrtc-processors
bun run nitro-ui prepare
```

---

## 🚀 Usage

```ts
import { AudioProcessor, VideoProcessor } from 'nitro-ui-webrtc-processors'

// Apply a pre-encode GPU filter to a local VideoTrack (or '*' for all local video tracks)
VideoProcessor.setFilter(videoTrack.id, 'noir', 0.85)
VideoProcessor.clearFilter(videoTrack.id)

// Apply real-time PCM16 Audio DSP off the UI thread
AudioProcessor.setFilter('*', 'voice-clarity', 0.75)
AudioProcessor.clearFilter('*')
```

Want to plug in CoreML background segmentation, MediaPipe, RNNoise, or Krisp? See the [Plugin Authoring Guide](../../docs/PLUGINS.md) to register your own native processor into the exact same core hooks.

---

## 📄 License

MIT © [Qusai Eilouti](https://github.com/qusaieilouti99)
