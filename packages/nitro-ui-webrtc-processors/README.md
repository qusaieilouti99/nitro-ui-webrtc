# nitro-ui-webrtc-processors

Real-time camera filters for [`nitro-ui-webrtc`](https://www.npmjs.com/package/nitro-ui-webrtc), applied on the GPU before the encoder, so your preview and the other side of the call see the same picture.

[![npm](https://img.shields.io/npm/v/nitro-ui-webrtc-processors.svg)](https://www.npmjs.com/package/nitro-ui-webrtc-processors)
![stability: experimental](https://img.shields.io/badge/stability-experimental-f59e0b.svg)
[![license: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](https://github.com/qusaieilouti99/nitro-ui-webrtc/blob/main/LICENSE)

> **Stability: Experimental.** The filter set and API may change in any release.

One call turns a filter on. The work happens on the capture thread, per frame, without touching JavaScript.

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

## Example

```ts
import { MediaDevices } from 'nitro-ui-webrtc'
import {
  applyVideoFilter,
  clearVideoFilter,
  getActiveVideoFilter,
} from 'nitro-ui-webrtc-processors'

const { videoTrack } = await MediaDevices.getUserMedia({ enableVideo: true })
if (!videoTrack) throw new Error('No camera')

applyVideoFilter(videoTrack, 'blur', 0.6)

getActiveVideoFilter(videoTrack) // 'blur'

applyVideoFilter(videoTrack, 'sepia') // replaces blur, intensity defaults to 0.85

clearVideoFilter(videoTrack)
```

The filter follows the track. Anything that shows or sends that track, including `<RTCVideoView />` and every peer connection it is added to, gets the filtered frames.

## API summary

| Function | What it does |
| --- | --- |
| `applyVideoFilter(trackOrId, filter, intensity?)` | Turns a filter on for a track, replacing any filter already there. `intensity` is clamped to `0`–`1` and defaults to `0.85`. |
| `clearVideoFilter(trackOrId)` | Turns the filter off. |
| `getActiveVideoFilter(trackOrId)` | Returns the active filter name, or `'none'`. |
| `VideoProcessor` | The underlying native object, with static `setFilter(trackId, filter, intensity?)`, `clearFilter(trackId)` and `getActiveFilter(trackId)`. |

`trackOrId` is a `VideoTrack`, any object with an `id`, or a track id string. Pass `'*'` to apply a filter to every local video track.

### Filters

| `VideoFilterType` | Look |
| --- | --- |
| `'none'` | No filter |
| `'blur'` | Soft blur over the whole frame |
| `'noir'` | High-contrast black and white |
| `'sepia'` | Warm brown tone |
| `'pixelate'` | Large square pixels |
| `'vivid'` | Boosted color |
| `'invert'` | Inverted colors |

## Platform notes and limits

- **iOS** uses CoreImage on the Metal device shared with the core engine. `noir` and `invert` are fixed looks there and ignore `intensity`.
- **Android** uses a GLSL shader on the shared EGL context for texture frames, with a CPU path for I420 frames. Every filter honors `intensity`.
- **It fails closed.** If a filter cannot produce a frame, for example when the buffer pool is exhausted, that frame is dropped. The unfiltered frame is never sent in its place.
- **One built-in filter per track.** Applying a second filter replaces the first.
- **Local tracks only.** Filters run before encoding, so they apply to what you capture and not to remote video.
- **Whole-frame effects.** There is no person segmentation or background replacement. `blur` blurs everything.
- The iOS Simulator has no camera, so there are no frames to filter there.

## Writing your own processor

These filters are built on the public frame processor hook in `nitro-ui-webrtc`. You can add your own native processor at any stage of the chain (pre-process, segmentation, effects, overlay, post-process). See the [plugin guide](https://github.com/qusaieilouti99/nitro-ui-webrtc/blob/main/docs/PLUGINS.md).

## Learn more

- [Getting started](https://github.com/qusaieilouti99/nitro-ui-webrtc/blob/main/docs/GETTING_STARTED.md)
- [Plugin guide](https://github.com/qusaieilouti99/nitro-ui-webrtc/blob/main/docs/PLUGINS.md)
- [Troubleshooting](https://github.com/qusaieilouti99/nitro-ui-webrtc/blob/main/docs/TROUBLESHOOTING.md)
- [Example app](https://github.com/qusaieilouti99/nitro-ui-webrtc/tree/main/apps/example)
- [Changelog](https://github.com/qusaieilouti99/nitro-ui-webrtc/blob/main/packages/nitro-ui-webrtc-processors/CHANGELOG.md)

## License

MIT
