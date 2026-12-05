# Getting started

This guide takes a NitroUI app from nothing to a video call between two devices. It has six steps, and you can stop after any of them with something that works.

1. [Install](#1-install)
2. [Declare permissions](#2-declare-permissions)
3. [Show your camera](#3-show-your-camera)
4. [Connect two peers on one phone](#4-connect-two-peers-on-one-phone)
5. [Call another device](#5-call-another-device)
6. [Clean up](#6-clean-up)

## Before you start

You need:

- A NitroUI `0.3.0` app. If you do not have one, create it with the NitroUI CLI first.
- For iOS: a Swift 6.4 toolchain and a deployment target of iOS 16 or newer. Use a real device, because the iOS Simulator has no camera.
- For Android: a device or an emulator with a camera. The example app in this repository builds with `minSdk 26` and `compileSdk 36`.

## 1. Install

```bash
bun add nitro-ui-webrtc nitro-ui-webrtc-view
bun run nitro-ui prepare
```

`nitro-ui-webrtc` is the headless core. `nitro-ui-webrtc-view` draws video. `nitro-ui prepare` links both into your `ios/` and `android/` projects. Run it again whenever you add or remove a package.

The Chromium engine is downloaded and checked on your first native build. Nothing is compiled from source.

## 2. Declare permissions

### iOS

Add these to your app's `Info.plist`. In a NitroUI project that is `ios/NitroUI/Info.plist`.

```xml
<key>NSCameraUsageDescription</key>
<string>The camera is used for video calls.</string>
<key>NSMicrophoneUsageDescription</key>
<string>The microphone is used for calls.</string>
```

To keep a call's audio running when the app is in the background, also add:

```xml
<key>UIBackgroundModes</key>
<array>
  <string>audio</string>
</array>
```

### Android

Add these to `android/app/src/main/AndroidManifest.xml`, inside `<manifest>`:

```xml
<uses-permission android:name="android.permission.INTERNET" />
<uses-permission android:name="android.permission.ACCESS_NETWORK_STATE" />
<uses-permission android:name="android.permission.CAMERA" />
<uses-permission android:name="android.permission.RECORD_AUDIO" />
<uses-permission android:name="android.permission.MODIFY_AUDIO_SETTINGS" />
<uses-permission android:name="android.permission.BLUETOOTH_CONNECT" />

<uses-feature android:name="android.hardware.camera" android:required="false" />
```

`BLUETOOTH_CONNECT` is only needed if you route audio to Bluetooth headsets.

## 3. Show your camera

The shortest path is the `useUserMedia` hook. It asks for permission, starts capture, and stops the tracks when the component unmounts.

```tsx
import { Text, View } from 'nitro-ui-renderer'
import { useUserMedia } from 'nitro-ui-webrtc/hooks'
import { RTCVideoView } from 'nitro-ui-webrtc-view'

export function CameraPreview() {
  const media = useUserMedia({
    constraints: {
      enableAudio: true,
      enableVideo: true,
      video: { facing: 'front', width: 1280, height: 720, fps: 30 },
    },
  })

  if (media.error) return <Text>{media.error.message}</Text>

  return (
    <View layout={{ flex: 1 }}>
      <RTCVideoView track={media.videoTrack} mirror objectFit="cover" layout={{ flex: 1 }} />
    </View>
  )
}
```

Build and run. You should see yourself.

The hook also returns `toggleAudio`, `toggleVideo`, `switchCamera`, `start` and `stop`.

### Without the hook

If you are not in a component, or you want control over each step, do the same thing by hand:

```ts
import { MediaDevices } from 'nitro-ui-webrtc'

// getUserMedia() never shows the permission prompt. Ask first.
const permissions = await MediaDevices.requestPermissions(true, true)
if (permissions.camera !== 'granted' || permissions.microphone !== 'granted') {
  throw new Error('Camera and microphone access is needed for a call.')
}

const { audioTrack, videoTrack } = await MediaDevices.getUserMedia({
  enableAudio: true,
  enableVideo: true,
  video: { facing: 'front' },
})
```

`getUserMedia()` rejects with a message that starts with `PERMISSION_DENIED:` or `HARDWARE_UNAVAILABLE:`, so you can tell the two apart.

### Set up call audio

Tell the system this is a call, so audio goes to the right place and other audio is handled properly:

```ts
import { AudioSession } from 'nitro-ui-webrtc'

await AudioSession.configure({
  mode: 'video-chat',
  defaultToSpeaker: true,
  allowBluetooth: true,
})
await AudioSession.setActive(true)
```

Use `mode: 'voice-chat'` for an audio-only call. If your app uses CallKit or Android Telecom, pass `manualAudioSession: true` and let the system activate the session.

## 4. Connect two peers on one phone

Before you bring in a second device and a server, connect two peer connections inside one app. It proves that the engine, your permissions and your rendering all work, and it needs no network setup.

```ts
import { PeerConnection, type VideoTrack } from 'nitro-ui-webrtc'

export async function loopback(
  videoTrack: VideoTrack,
  onRemoteVideo: (track: VideoTrack) => void
) {
  const caller = new PeerConnection({})
  const callee = new PeerConnection({})

  callee.addOnTrackListener((event) => {
    if (event.track.kind === 'video') onRemoteVideo(event.track as VideoTrack)
  })

  caller.addTrack(videoTrack, ['loopback'])

  const offer = await caller.createOffer()
  await caller.setLocalDescription(offer)
  await callee.setRemoteDescription(offer)

  const answer = await callee.createAnswer()
  await callee.setLocalDescription(answer)
  await caller.setRemoteDescription(answer)

  // Candidates gathered so far were held for the first listener,
  // so nothing is lost by attaching the listeners now.
  caller.addOnIceCandidateListener((candidate) => {
    if (candidate) callee.addIceCandidate(candidate)
  })
  callee.addOnIceCandidateListener((candidate) => {
    if (candidate) caller.addIceCandidate(candidate)
  })

  return () => {
    caller.close()
    callee.close()
  }
}
```

Render the track you get in `onRemoteVideo` with a second `<RTCVideoView />`. It is your camera, sent through a real encoder, a real network stack and a real decoder.

The same four calls, in the same order, are the whole of a real call: offer, set, answer, set. The only thing a real call adds is carrying those messages between devices.

## 5. Call another device

WebRTC connects two devices directly, but they first need a way to exchange an offer, an answer and ICE candidates. That exchange is called signaling, and WebRTC leaves it to you. Any channel that delivers messages to the other device works.

### A signaling channel

This guide uses a small interface, saved as `signaling.ts`, so you can put any transport behind it:

```ts
import type { IceCandidate, SessionDescription } from 'nitro-ui-webrtc'

export type SignalMessage =
  | { type: 'offer'; description: SessionDescription }
  | { type: 'answer'; description: SessionDescription }
  | { type: 'candidate'; candidate: IceCandidate }

export interface Signaling {
  send(message: SignalMessage): void
  onMessage(handler: (message: SignalMessage) => void): void
}
```

With a WebSocket from `nitro-networking`, which NitroUI apps already have, it looks like this:

```ts
import { WebSocket } from 'nitro-networking'
import type { SignalMessage, Signaling } from './signaling'

export function connectSignaling(url: string, onReady: () => void): Signaling {
  const socket = new WebSocket(url)
  socket.addOnOpenedListener(onReady)

  return {
    send(message) {
      socket.send(JSON.stringify(message)).catch(() => {})
    },
    onMessage(handler) {
      socket.addOnMessageReceivedListener((data) => {
        if (typeof data === 'string') handler(JSON.parse(data) as SignalMessage)
      })
    },
  }
}
```

On the server you need something that passes each message to the other peer. While you develop, the example app's server does exactly that for a room of two. See [`apps/example/signaling-server.ts`](../apps/example/signaling-server.ts) and its client, [`RoomSignaling.ts`](../apps/example/src/signaling/RoomSignaling.ts).

### The call

Both devices run the same code. One of them also calls `start()`.

```ts
import {
  PeerConnection,
  type AudioTrack,
  type IceCandidate,
  type SessionDescription,
  type VideoTrack,
} from 'nitro-ui-webrtc'
import type { Signaling } from './signaling'

interface CallOptions {
  signaling: Signaling
  audioTrack?: AudioTrack
  videoTrack?: VideoTrack
  onRemoteVideo: (track: VideoTrack) => void
  onStateChange?: (state: string) => void
}

export function createCall(options: CallOptions) {
  const { signaling } = options

  const pc = new PeerConnection({
    iceServers: [{ urls: ['stun:stun.l.google.com:19302'] }],
  })

  if (options.audioTrack) pc.addTrack(options.audioTrack, ['call'])
  if (options.videoTrack) pc.addTrack(options.videoTrack, ['call'])

  const subscriptions = [
    // Send each candidate as it is found. `undefined` marks the end of gathering.
    pc.addOnIceCandidateListener((candidate) => {
      if (candidate) signaling.send({ type: 'candidate', candidate })
    }),
    pc.addOnTrackListener((event) => {
      if (event.track.kind === 'video') options.onRemoteVideo(event.track as VideoTrack)
    }),
    pc.addOnConnectionStateChangeListener((state) => options.onStateChange?.(state)),
  ]

  // A candidate can arrive before the description it belongs to.
  // Hold candidates until the remote description is set.
  const waiting: IceCandidate[] = []
  let hasRemoteDescription = false

  async function setRemote(description: SessionDescription) {
    await pc.setRemoteDescription(description)
    hasRemoteDescription = true
    for (const candidate of waiting.splice(0)) await pc.addIceCandidate(candidate)
  }

  signaling.onMessage(async (message) => {
    if (message.type === 'offer') {
      await setRemote(message.description)
      const answer = await pc.createAnswer()
      await pc.setLocalDescription(answer)
      signaling.send({ type: 'answer', description: answer })
    } else if (message.type === 'answer') {
      await setRemote(message.description)
    } else if (hasRemoteDescription) {
      await pc.addIceCandidate(message.candidate)
    } else {
      waiting.push(message.candidate)
    }
  })

  return {
    connection: pc,

    /** Called by the device that starts the call. */
    async start() {
      const offer = await pc.createOffer()
      await pc.setLocalDescription(offer)
      signaling.send({ type: 'offer', description: offer })
    },

    hangUp() {
      for (const subscription of subscriptions) subscription.remove()
      pc.close()
    },
  }
}
```

Decide who calls `start()` in your signaling. The example server does it by telling the first peer in a room that it is the caller.

### Show both sides

```tsx
import { useState } from 'react'
import { Text, View } from 'nitro-ui-renderer'
import type { VideoTrack } from 'nitro-ui-webrtc'
import { RTCVideoView } from 'nitro-ui-webrtc-view'

export function CallView({ localVideo, remoteVideo }: { localVideo?: VideoTrack; remoteVideo?: VideoTrack }) {
  const [hasFirstFrame, setHasFirstFrame] = useState(false)

  return (
    <View layout={{ flex: 1 }}>
      <RTCVideoView
        track={remoteVideo}
        objectFit="cover"
        onFirstFrameRendered={() => setHasFirstFrame(true)}
        layout={{ position: 'absolute', top: 0, left: 0, right: 0, bottom: 0 }}
      />
      <RTCVideoView
        track={localVideo}
        mirror
        objectFit="cover"
        layout={{ position: 'absolute', right: 16, bottom: 16, width: 110, height: 160 }}
      />
      {hasFirstFrame ? null : <Text>Connecting…</Text>}
    </View>
  )
}
```

`onFirstFrameRendered` fires when the first remote frame is on screen, which is the right moment to hide a placeholder.

### When it connects on Wi-Fi but not on mobile data

The STUN server above is enough when both devices can reach each other directly. Many mobile and office networks do not allow that, and the call needs a TURN server to relay it. That is covered in [Signaling and TURN](./SIGNALING_AND_TURN.md#stun-and-turn).

## 6. Clean up

A call holds a camera, a microphone, an audio session and a network connection. They stay open until you close them.

```ts
call.hangUp() // removes listeners and closes the PeerConnection

remoteVideo?.stop()
audioTrack?.stop()
videoTrack?.stop()

await AudioSession.setActive(false)
```

If you used `useUserMedia`, it stops its own tracks on unmount.

To check that nothing is left behind, read the live counts before and after a call:

```ts
import { WebRTCDebug } from 'nitro-ui-webrtc'

console.log(WebRTCDebug.getStats())
// { activePeerConnections: 0, activeVideoTracks: 0, activeAudioTracks: 0,
//   activeDataChannels: 0, activeVideoViews: 0, ... }
```

## Where to go next

| You want to | Read |
| --- | --- |
| Handle both sides calling at once, renegotiate, or recover from a network change | [Signaling and TURN](./SIGNALING_AND_TURN.md) |
| Send messages or files | [DataChannels in the core README](../packages/nitro-ui-webrtc/README.md#datachannels) |
| Add camera filters | [`nitro-ui-webrtc-processors`](../packages/nitro-ui-webrtc-processors/README.md) |
| Share the screen | [`nitro-ui-webrtc-screen`](../packages/nitro-ui-webrtc-screen/README.md) |
| Encrypt end to end | [`nitro-ui-webrtc-e2ee`](../packages/nitro-ui-webrtc-e2ee/README.md) and the [threat model](./E2EE_THREAT_MODEL.md) |
| Use a web SDK such as OpenAI Realtime or LiveKit | [Integrations](./INTEGRATIONS.md) |
| Fix a build or runtime problem | [Troubleshooting](./TROUBLESHOOTING.md) |
| See all of it working | The [example app](../apps/example) |
