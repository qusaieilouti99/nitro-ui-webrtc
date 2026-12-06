# nitro-ui-webrtc-processors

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
