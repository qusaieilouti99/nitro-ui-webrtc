# nitro-ui-webrtc-processors

## 0.2.0

Whole-frame filters become one composable pipeline per track: touch-up, lighting, a person-segmented background and a creative look, each switched on its own and all applied before the encoder.

### Added

- **Background effects.** `setBackgroundBlur()`, `setVirtualBackground()` and `setBackgroundColor()` segment the person and put blur, a local image or a solid color behind them. `clearBackgroundEffect()` turns it off. `edgeSoftness` controls the edge.
- **Lighting.** `setLightingAdjustment()` adds an automatic low-light lift that measures scene brightness and backs off in a bright room, plus manual `exposure`, `contrast`, `warmth` and `saturation`.
- **Touch-up.** `setBeautyEffect()` adds edge-preserving smoothing and a slight brighten.
- **One config for all of it.** `configureVideoProcessor()` replaces the pipeline, `updateVideoProcessor()` merges into it, `getVideoProcessorConfig()` reads it back with defaults filled in, and `clearVideoProcessor()` removes it.
- **Stats.** `getVideoProcessorStats()` reports processed and dropped frames, time per frame, time in segmentation, measured scene brightness and the low-light lift in use. `resetVideoProcessorStats()` zeroes them.
- **Capabilities.** `getVideoProcessorCapabilities()` reports what the platform build supports and its segmentation backend: `'apple-vision'` or `'mlkit-selfie'`.
- **`VideoProcessor`** gains static `setConfig`, `getConfig`, `clearConfig`, `getCapabilities`, `getStats` and `resetStats`.
- **iOS.** Apple Vision person segmentation, composited with CoreImage on the shared Metal device into a bounded pixel buffer pool. No added binary size.
- **Android.** ML Kit Selfie Segmentation `16.0.0-beta6` in `STREAM_MODE` with its bundled model, a multi-pass GLSL pipeline for texture frames, and a CPU path for I420 frames. R8 keep rules ship as consumer rules.

### Changed

- **`applyVideoFilter()` and `clearVideoFilter()` now change only the look.** A background, lighting or touch-up that is active stays active. Their signatures are unchanged.
- **An empty track id now throws** instead of being passed to the native side.

### On-device benchmarks (Release, 720p 30 fps portrait blur)

- **iPhone 15 (iOS 27.2.1, Apple Vision + Metal):** `22.6 ms/frame` (`13.9 ms` mask, `30.0 fps`, 0 dropped) in `fast`; `28.7 ms/frame` (`21.7 ms` mask, `30.0 fps`, 0 dropped) in `balanced`.
- **Galaxy S24 Ultra (Android, ML Kit + OpenGL ES):** `12.9 ms/frame` (`9.8 ms` mask, 0 dropped).

### Known limits

- **Android grows by about 10 MB of native code per ABI** (`libxeno_native.so`, 9.8 MB stripped for `arm64-v8a`) plus a 249 KB model, whether or not a background effect is used. iOS adds nothing.
- **`quality` is iOS only.** `'fast'` and `'balanced'` select Apple Vision's quality level. ML Kit has one bundled 256×256 model, so Android ignores it.
- **It fails closed, silently.** A frame with no person mask is dropped while a background is on. If segmentation keeps failing the video freezes, and the only signal is `droppedFrames`.
- **Segmentation runs on the capture thread** and its time is added to every frame.
- **Touch-up is not face-aware.**
- **`'*'` shares one pipeline across every local video track**, screen shares included. Prefer a track.
- **On iOS, frames that are not pixel-buffer backed are dropped** while a pipeline is active.

The full list is in the [README](./README.md#limits).

## 0.1.1

- Published via tokenless GitHub Actions OIDC Trusted Publishing with SLSA v1 provenance (no runtime or API changes from `0.1.0`).

## 0.1.0

First public release. Real-time camera filters for `nitro-ui-webrtc`, applied on the GPU before the encoder, so the local preview and the remote peer see the same picture.

### Highlights

- **Six looks.** `blur`, `noir`, `sepia`, `pixelate`, `vivid` and `invert`, each with an `intensity` from `0` to `1`.
- **Three calls.** `applyVideoFilter(track, filter, intensity)`, `clearVideoFilter(track)` and `getActiveVideoFilter(track)`. Pass `'*'` to target every local track.
- **iOS.** CoreImage on the Metal device shared with the core engine, with a bounded pixel buffer pool.
- **Android.** A GLSL shader on the shared EGL context for texture frames, with a CPU path for I420 frames.
- **Fails closed.** If a filter cannot produce a frame, the frame is dropped. An unfiltered frame is never sent in its place.

### Platform notes

- On iOS, `noir` and `invert` are fixed looks and ignore `intensity`. On Android every filter honors it.
- One built-in filter is active per track at a time.
