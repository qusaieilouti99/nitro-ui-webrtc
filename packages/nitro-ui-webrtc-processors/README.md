# nitro-ui-webrtc-processors

Background blur, virtual backgrounds, low-light correction, touch-up and camera looks for [`nitro-ui-webrtc`](https://www.npmjs.com/package/nitro-ui-webrtc), applied before the encoder, so your preview and the other side of the call see the same picture.

[![npm](https://img.shields.io/npm/v/nitro-ui-webrtc-processors.svg)](https://www.npmjs.com/package/nitro-ui-webrtc-processors)
![stability: experimental](https://img.shields.io/badge/stability-experimental-f59e0b.svg)
[![license: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](https://github.com/qusaieilouti99/nitro-ui-webrtc/blob/main/LICENSE)

> **Stability: Experimental.** The effects and the API may change in any release. See [On-device benchmarks](#on-device-benchmarks) and [Limits](#limits).

One track carries one pipeline with up to four stages, and each stage is switched on its own:

| Stage | What it does |
| --- | --- |
| **Touch-up** | Edge-preserving smoothing and a slight brighten |
| **Lighting** | Automatic low-light lift, plus manual exposure, contrast, warmth and saturation |
| **Background** | Person segmentation, then blur, an image, or a solid color behind the person |
| **Look** | One creative filter: `blur`, `noir`, `sepia`, `pixelate`, `vivid` or `invert` |

They run in that order, on the capture thread, per frame, without touching JavaScript.

## Installation

```bash
bun add nitro-ui-webrtc nitro-ui-webrtc-processors
bun run nitro-ui prepare
```

| Peer dependency | Version |
| --- | --- |
| `nitro-ui-webrtc` | `>=0.1.0 <1.0.0` |
| `nitro-core` | `>=1.0.0-alpha.0` |

iOS 16.0 or newer. No extra permissions beyond the camera.

**What it adds to your app:**

| | Segmentation | Added size |
| --- | --- | --- |
| iOS | Apple Vision (`VNGeneratePersonSegmentationRequest`), built into the system | None |
| Android | ML Kit Selfie Segmentation `16.0.0-beta6`, model bundled, works offline | About 10 MB of native code per ABI (`libxeno_native.so`, 9.8 MB stripped for `arm64-v8a`), plus a 249 KB model |

The Android dependency and its R8 keep rules are added for you. The native library is 16 KB page aligned. ML Kit is a Google SDK in beta with its own [data disclosure](https://developers.google.com/ml-kit/android-data-disclosure), which you may need to reflect in your Play listing. It is linked whether or not you use a background effect.

## Example

```ts
import { MediaDevices } from 'nitro-ui-webrtc'
import {
  applyVideoFilter,
  clearBackgroundEffect,
  clearVideoProcessor,
  getVideoProcessorStats,
  setBackgroundBlur,
  setBeautyEffect,
  setLightingAdjustment,
} from 'nitro-ui-webrtc-processors'

const { videoTrack } = await MediaDevices.getUserMedia({ enableVideo: true })
if (!videoTrack) throw new Error('No camera')

setBackgroundBlur(videoTrack, 0.7)
setLightingAdjustment(videoTrack, { autoLowLight: true, warmth: 0.15 })
setBeautyEffect(videoTrack, 0.4)
applyVideoFilter(videoTrack, 'vivid', 0.3)

// Each call changes one stage and keeps the others.
clearBackgroundEffect(videoTrack)

// What it costs on this device, right now.
const stats = getVideoProcessorStats(videoTrack)
console.log(stats.averageProcessTimeMs, stats.droppedFrames)

clearVideoProcessor(videoTrack)
```

The pipeline follows the track. Anything that shows or sends that track, including `<RTCVideoView />` and every peer connection it is added to, gets the processed frames.

### Setting everything at once

```ts
import { configureVideoProcessor, updateVideoProcessor } from 'nitro-ui-webrtc-processors'

// `officeImagePath` is a file in your app's storage, not a URL or an asset name.
configureVideoProcessor(videoTrack, {
  background: { mode: 'image', imagePath: officeImagePath },
  lighting: { autoLowLight: true },
  beauty: { smoothing: 0.4 },
})

// Later: change one stage, keep the rest.
updateVideoProcessor(videoTrack, { lighting: { warmth: 0.2 } })
```

`configureVideoProcessor` replaces the whole pipeline. `updateVideoProcessor` merges into it.

## API summary

`trackOrId` is a `VideoTrack`, any object with an `id`, or a track id string. `'*'` targets every local video track, with the caveats in [Limits](#limits). An empty id throws.

### Whole pipeline

| Function | What it does |
| --- | --- |
| `configureVideoProcessor(trackOrId, config)` | Replaces the pipeline. A config with no active stage clears it. |
| `updateVideoProcessor(trackOrId, patch)` | Merges `patch` into the active config and returns the result. See the merge rules below. |
| `clearVideoProcessor(trackOrId)` | Turns every stage off and releases GPU and segmentation resources. |
| `getVideoProcessorConfig(trackOrId)` | Returns the active config as the native side stored it: values clamped, defaults filled in. `{}` when nothing is active. |
| `getVideoProcessorCapabilities()` | Returns what this platform's build supports and which segmentation backend it uses. |
| `getVideoProcessorStats(trackOrId)` | Returns frame counts and timings. See [Stats](#stats). |
| `resetVideoProcessorStats(trackOrId)` | Zeroes the counters. |

How `updateVideoProcessor` merges each key that is present in `patch`:

| Key | Rule |
| --- | --- |
| `background` | Replaced as a whole. `undefined` or `mode: 'none'` removes it. |
| `lighting` | Merged field by field. `undefined` removes it. |
| `beauty` | Merged field by field. `undefined` or `enabled: false` removes it. |
| `filter` | Replaced. `undefined` or `'none'` removes the filter and its intensity. |
| `filterIntensity` | Replaced. |

### One stage at a time

Each of these changes its own stage and keeps the others.

| Function | What it does |
| --- | --- |
| `setBackgroundBlur(trackOrId, intensityOrOptions?)` | Blurs behind the person. A number is the blur strength. Defaults to `0.7`. |
| `setVirtualBackground(trackOrId, imagePathOrOptions)` | Puts a local image behind the person. Throws if the file cannot be read. |
| `setBackgroundColor(trackOrId, colorOrOptions)` | Puts a solid color behind the person. `#RRGGBB` or `#RGB`. Throws on anything else. |
| `clearBackgroundEffect(trackOrId)` | Turns the background stage off. |
| `setLightingAdjustment(trackOrId, enabledOrConfig)` | `true` turns automatic low-light lift on. A config is merged into the current lighting. `false` removes the lighting stage, manual grading included. |
| `setBeautyEffect(trackOrId, enabledOrAmountOrConfig)` | `true` uses the defaults. A number is the smoothing amount, and `0` turns it off. A config is merged into the current one. `false` turns it off. |
| `applyVideoFilter(trackOrId, filter, intensity?)` | Sets the look, replacing any look already there. `intensity` defaults to `0.85`. |
| `clearVideoFilter(trackOrId)` | Turns the look off. |
| `getActiveVideoFilter(trackOrId)` | Returns the active look, or `'none'`. |

`VideoProcessor` is the underlying native object, with static `setConfig`, `getConfig`, `clearConfig`, `getCapabilities`, `getStats`, `resetStats`, `setFilter`, `clearFilter` and `getActiveFilter`.

### Config

Unit values are clamped to `0`–`1`, signed values to `-1`–`1`. A value that is not a finite number falls back to the default.

**`background`**

| Field | Default | Meaning |
| --- | --- | --- |
| `mode` | required | `'blur'`, `'image'`, `'color'` or `'none'` |
| `blurIntensity` | `0.7` | Blur strength for `'blur'` |
| `imagePath` | none | Absolute path or `file://` URI for `'image'`. Required in that mode |
| `color` | `'#111827'` | Backdrop for `'color'` |
| `edgeSoftness` | `0.35` | How soft the edge around the person is |
| `quality` | `'balanced'` | `'fast'` or `'balanced'`. iOS only. See [Platform notes](#platform-notes) |

**`lighting`**

| Field | Default | Meaning |
| --- | --- | --- |
| `autoLowLight` | `false` | Lifts shadows when the scene is dark, and does nothing when it is not |
| `lowLightStrength` | `0.65` | Upper bound on that lift |
| `exposure` | `0` | `-1` darker to `1` brighter |
| `contrast` | `0` | `-1` flatter to `1` punchier |
| `warmth` | `0` | `-1` cooler to `1` warmer |
| `saturation` | `0` | `-1` muted to `1` saturated |

A lighting config with every value neutral and `autoLowLight` off is treated as no lighting.

**`beauty`**

| Field | Default | Meaning |
| --- | --- | --- |
| `enabled` | `true` when a `beauty` object is passed | `false` turns the stage off |
| `smoothing` | `0.45` | Smoothing strength |
| `brighten` | `0.15` | Slight lift |

**`filter`** and **`filterIntensity`**

| `VideoFilterType` | Look |
| --- | --- |
| `'none'` | No look |
| `'blur'` | Soft blur over the whole frame |
| `'noir'` | High-contrast black and white |
| `'sepia'` | Warm brown tone |
| `'pixelate'` | Large square pixels |
| `'vivid'` | Boosted color |
| `'invert'` | Inverted colors |

### Stats

| Field | Meaning |
| --- | --- |
| `processedFrames` | Frames the pipeline produced |
| `droppedFrames` | Frames it dropped instead of sending unprocessed |
| `averageProcessTimeMs` | Time on the capture thread per frame, as a moving average weighted toward recent frames |
| `averageSegmentationTimeMs` | The part of that spent in person segmentation. Only updated while a background is on |
| `detectedLuma` | Smoothed scene brightness, `0`–`1`. Only updated while `autoLowLight` is on |
| `appliedLowLightBoost` | The lift being applied, `0`–`1`. `0` in a bright scene |

Stats are kept under the id you configured with. A pipeline set on `'*'` reports under `'*'`, not under each track. Counters are kept after `clearVideoProcessor`. Reset them yourself.

A frame budget at 30 fps is about 33 ms. If `averageProcessTimeMs` is close to that, or `droppedFrames` keeps rising, the device is too slow for what you turned on.

### Errors

These throw from the call that caused them, and the previous pipeline stays active:

| Cause | Message contains |
| --- | --- |
| Empty track id | `non-empty` |
| `mode: 'image'` with no path | `requires a non-empty local imagePath` |
| The image is missing, unreadable, or not an image | `Failed to load virtual background image`, or `Failed to decode` on Android |
| A color that is not `#RGB` or `#RRGGBB` | `Invalid hex color` |

Problems while frames are flowing never throw. They show up as `droppedFrames`.

## Platform notes

- **iOS** segments with Apple Vision, composites with CoreImage on the Metal device shared with the core engine, and renders into a bounded pixel buffer pool. `quality` selects Vision's `fast` or `balanced` quality level.
- **Android** segments with ML Kit Selfie Segmentation in `STREAM_MODE`, using its one bundled 256×256 model. `quality` is accepted and returned by `getVideoProcessorConfig`, and has no effect. Texture frames from the camera go through a multi-pass GLSL pipeline on the capture EGL thread. I420 frames go through a slower CPU path.
- **Looks differ slightly.** On iOS, `noir` and `invert` are fixed looks and ignore `intensity`. On Android every look honors it. With a background on, Android's GPU path applies `blur` and `pixelate` to the person only, and iOS applies them to the whole composited frame.
- **Lighting and touch-up differ in strength** between platforms. They use different filters to reach a similar result, so the same number is not the same picture.

## On-device benchmarks

Measured in Release builds on 720p 30 fps front-camera video with portrait background blur enabled (`blurIntensity: 0.7`, `edgeSoftness: 0.35`):

| Device | Backend | Quality | Avg frame | Avg mask | Dropped |
| --- | --- | --- | --- | --- | --- |
| iPhone 15 (iOS 27.2.1) | Apple Vision + Metal CoreImage | `fast` | 22.6 ms | 13.9 ms | 0 (30.0 fps) |
| iPhone 15 (iOS 27.2.1) | Apple Vision + Metal CoreImage | `balanced` | 28.7 ms | 21.7 ms | 0 (30.0 fps) |
| Galaxy S24 Ultra (Android) | ML Kit Selfie + OpenGL ES | `balanced` | 12.9 ms | 9.8 ms | 0 |

Numbers vary by device thermal state and camera exposure. Read `getVideoProcessorStats()` on your slowest target device before shipping an effect.

## Limits

- **Segmentation runs on the capture thread.** Its time is added to every frame on both platforms. A slow device lowers your frame rate.
- **It fails closed.** If the pipeline cannot produce a frame, that frame is dropped. The unprocessed frame is never sent in its place. With a background on, that includes any frame with no person mask. On Android a mask that takes longer than 120 ms counts as none. If segmentation keeps failing, the video freezes instead of showing the room, and nothing is thrown. Watch `droppedFrames`.
- **The first frames may be dropped on cold start.** On Android, ML Kit warms up asynchronously when you enable a background; if the first frame arrives before initialization finishes or misses the 120 ms limit, that frame is dropped rather than sent unmasked.
- **Keep slider updates debounced.** Config updates reuse the active segmenter (when `quality` is unchanged) and cached virtual background image (when `imagePath` is unchanged), so tweaking lighting, beauty or blur does not reload the model or re-read disk; still debounce slider drags to avoid unnecessary pipeline swaps.
- **Touch-up is not face-aware.** There is no face detection. It smooths the frame while keeping edges, so it also softens fine texture that is not skin.
- **How lighting interacts with backgrounds.** With `mode: 'blur'`, lighting adjusts both the person and the blurred room so low-light lift stays natural. With `mode: 'image'` or `mode: 'color'`, lighting adjusts the person only so your backdrop keeps its own colors. Touch-up applies to the person only.
- **Virtual backgrounds are local files.** An absolute path or a `file://` URI. No `http(s)://`, `content://` or bundled asset names. Copy the image to a file first. It is decoded eagerly on the calling thread, capped at 1920 px on its longest side on both iOS and Android, scaled to fill and center-cropped.
- **Keep the image file in place if you switch or re-enable it.** The decoded image is cached across updates while `imagePath` stays the same, and is read from disk again if you switch paths or clear and re-enable the background.
- **A mirrored preview mirrors the background too.** `mirror` on `<RTCVideoView />` flips what the view draws, so text in your background reads backwards to you and correctly to everyone else.
- **`'*'` is one pipeline shared by every local video track.** That includes screen-share tracks, where a background effect finds no person and covers the whole screen. Temporal smoothing and stats are shared across the tracks it touches. A track with its own pipeline runs both, its own first. Prefer configuring a specific track, or call `clearVideoProcessor('*')` when the call ends.
- **iOS needs pixel-buffer frames.** While a pipeline is active on iOS, a frame that is not backed by a `CVPixelBuffer`, such as an I420 frame pushed through an external video source, is dropped. Camera frames are pixel buffers.
- **One built-in pipeline per track, one look per pipeline.** Applying a second look replaces the first.
- **Local tracks only.** Processing runs before encoding, so it applies to what you capture and not to remote video.
- The iOS Simulator has no camera, so there are no frames to process there.

## Writing your own processor

This pipeline is built on the public frame processor hook in `nitro-ui-webrtc`. It registers at the segmentation stage when a background is on, and at the effects stage otherwise. You can add your own native processor at any stage of the chain (pre-process, segmentation, effects, overlay, post-process). See the [plugin guide](https://github.com/qusaieilouti99/nitro-ui-webrtc/blob/main/docs/PLUGINS.md).

## Learn more

- [Getting started](https://github.com/qusaieilouti99/nitro-ui-webrtc/blob/main/docs/GETTING_STARTED.md)
- [Plugin guide](https://github.com/qusaieilouti99/nitro-ui-webrtc/blob/main/docs/PLUGINS.md)
- [Troubleshooting](https://github.com/qusaieilouti99/nitro-ui-webrtc/blob/main/docs/TROUBLESHOOTING.md#video-effects)
- [Example app](https://github.com/qusaieilouti99/nitro-ui-webrtc/tree/main/apps/example)
- [Changelog](https://github.com/qusaieilouti99/nitro-ui-webrtc/blob/main/packages/nitro-ui-webrtc-processors/CHANGELOG.md)

## License

MIT
