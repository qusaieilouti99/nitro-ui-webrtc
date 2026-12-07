# nitro-ui-webrtc-view

A native `<RTCVideoView />` for [NitroUI](https://nitro-ui.com) that draws [`nitro-ui-webrtc`](https://www.npmjs.com/package/nitro-ui-webrtc) video tracks and saves snapshots.

[![npm](https://img.shields.io/npm/v/nitro-ui-webrtc-view.svg)](https://www.npmjs.com/package/nitro-ui-webrtc-view)
![stability: beta](https://img.shields.io/badge/stability-beta-2563eb.svg)
[![license: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](https://github.com/qusaieilouti99/nitro-ui-webrtc/blob/main/LICENSE)

> **Stability: Beta.** The API is settled for the `0.x` line. Breaking changes are still possible in a minor release and will be called out in the changelog.

You hand it a track and it draws that track. Frames go from the decoder to the screen on a native render thread and never pass through JavaScript.

That is all it does. Picture-in-Picture is not part of this package. See [Upgrading from 0.1](#upgrading-from-01).

## Installation

```bash
bun add nitro-ui-webrtc nitro-ui-webrtc-view
bun run nitro-ui prepare
```

| Peer dependency | Version |
| --- | --- |
| `nitro-ui-webrtc` | `>=0.1.0 <1.0.0` |
| `nitro-ui-renderer` | `>=0.3.0` |
| `nitro-core` | `>=1.0.0-alpha.0` |
| `react` | `>=19.0.0` |

iOS 16.0 or newer. Camera and microphone permissions are described in the [`nitro-ui-webrtc` README](https://www.npmjs.com/package/nitro-ui-webrtc).

## Example

```tsx
import { useRef } from 'react'
import { View } from 'nitro-ui-renderer'
import { useUserMedia } from 'nitro-ui-webrtc/hooks'
import { RTCVideoView, type NativeRTCVideoView } from 'nitro-ui-webrtc-view'

export function CameraPreview() {
  const view = useRef<NativeRTCVideoView | null>(null)
  const { videoTrack } = useUserMedia({
    constraints: { enableVideo: true, video: { facing: 'front' } },
  })

  return (
    <View layout={{ flex: 1 }}>
      <RTCVideoView
        ref={view}
        track={videoTrack}
        mirror
        objectFit="cover"
        onFirstFrameRendered={() => console.log('first frame on screen')}
        layout={{ flex: 1 }}
      />
    </View>
  )
}
```

Remote video works the same way. Take the track from the peer connection and pass it in:

```tsx
pc.addOnTrackListener((event) => {
  if (event.track.kind === 'video') setRemoteVideo(event.track as VideoTrack)
})

<RTCVideoView track={remoteVideo} objectFit="contain" layout={{ flex: 1 }} />
```

### Snapshots

```ts
const pngPath = await view.current?.captureFrameToFile()
```

## API summary

### Props

`RTCVideoView` accepts every NitroUI view prop (`layout`, `style`, gesture recognizers) plus:

| Prop | Type | Default | What it does |
| --- | --- | --- | --- |
| `track` | `VideoTrack` | none | The local or remote track to draw. `undefined` clears the view. |
| `mirror` | `boolean` | `false` | Flips the picture horizontally. Use it for a front camera preview. |
| `objectFit` | `'cover' \| 'contain'` | `'cover'` | Fill and crop, or fit and letterbox. |
| `androidRenderMode` | `'texture' \| 'surface'` | `'texture'` | `texture` takes part in rounded corners, opacity, animations and scroll views. `surface` uses a hardware overlay for the lowest latency. |
| `onFirstFrameRendered` | `() => void` | none | Fires once when the first frame is on screen. Use it to hide a placeholder. |
| `onVideoSizeChanged` | `({ width, height, rotation }) => void` | none | Fires when the decoded size or rotation changes. |
| `ref` | `Ref<NativeRTCVideoView>` | none | Gives you the method below. |

### Method on the ref

| Method | Returns | What it does |
| --- | --- | --- |
| `captureFrameToFile()` | `Promise<string>` | Writes the frame on screen to a PNG in the app's temporary directory (iOS) or cache directory (Android) and resolves with its path. Rejects until a frame has been drawn. |

### Exports

`RTCVideoView`, `NativeRTCVideoView`, and the types `RTCVideoViewProps`, `VideoTrackLike`, `VideoFit`, `AndroidRenderMode`, `VideoDimensions`.

## Platform notes and limits

**iOS**

- Drawn with `AVSampleBufferDisplayLayer`. Hardware-decoded frames are shown without a copy, and rotation is a layer transform. Software-decoded frames (VP8, VP9, AV1) are converted once on the render thread.
- If frames arrive faster than the screen can show them, the view keeps only the newest one.
- The view stops receiving frames when it leaves the window and starts again when it returns.

**Android**

- Drawn with a `TextureView` or `SurfaceView` on the EGL context shared with the core engine.

**Both**

- The iOS Simulator has no camera, so a local preview stays empty there.
- Each mounted view is counted in `WebRTCDebug.getStats().activeVideoViews`, which makes a leaked view easy to spot.

## Upgrading from 0.1

`enablePiP`, `startPiP()` and `stopPiP()` were removed after `0.1.1`. Delete the prop and both calls. Nothing else changed.

Picture-in-Picture has to outlive a single view: it keeps running when the view unmounts, chooses which track to float, and works with CallKit or Android Telecom. That belongs to a call-level native plugin built on [`NitroWebRTCSPI`](https://github.com/qusaieilouti99/nitro-ui-webrtc/blob/main/docs/PLUGINS.md#tracks-connections-and-the-audio-session), not to the renderer. No such plugin ships yet, so for now this is a feature removed, not moved.

## Learn more

- [Getting started](https://github.com/qusaieilouti99/nitro-ui-webrtc/blob/main/docs/GETTING_STARTED.md)
- [Troubleshooting](https://github.com/qusaieilouti99/nitro-ui-webrtc/blob/main/docs/TROUBLESHOOTING.md)
- [Architecture](https://github.com/qusaieilouti99/nitro-ui-webrtc/blob/main/ARCHITECTURE.md)
- [Example app](https://github.com/qusaieilouti99/nitro-ui-webrtc/tree/main/apps/example)
- [Changelog](https://github.com/qusaieilouti99/nitro-ui-webrtc/blob/main/packages/nitro-ui-webrtc-view/CHANGELOG.md)

## License

MIT
