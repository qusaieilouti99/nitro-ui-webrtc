# 🧩 Plugin Authoring Guide

`nitro-ui-webrtc` is built around a lean, zero-UI headless core with clean native extension hooks. Every companion module in this repository (`view`, `e2ee`, `processors`, `screen`) is an optional plugin built on top of these exact hooks, which means the community can replace any of them or add brand-new native capabilities without forking core.

> **UI-Thread Golden Rule:** NitroUI executes React 19 and JavaScript synchronously on the Main (UI) thread. Every plugin hook below runs on a dedicated native capture, audio, GPU, or Chromium media worker thread so heavy processing never drops UI frames.

---

## 1. Custom Pre-Encode Video Processor (CoreML, Vision, MediaPipe, OpenGL)

Pre-encode hooks run directly on the captured camera frame before Chromium encodes it. Both your local preview and remote WebRTC peers receive your transformed frame automatically.

### iOS (Swift / Metal / CoreML)

Register a `@convention(block) (RTCVideoFrame) -> RTCVideoFrame` into `NitroWebRTCTrackRegistry` using Objective-C runtime lookup (zero Swift-C++ header coupling):

```swift
import Foundation
import WebRTC

func attachMyVideoProcessor(trackId: String) {
  guard let registry = NSClassFromString("NitroWebRTCTrackRegistry") as? NSObject.Type else { return }
  let selector = NSSelectorFromString("setFrameProcessorForTrackId:block:")
  guard registry.responds(to: selector) else { return }

  let block: @convention(block) (RTCVideoFrame) -> RTCVideoFrame = { frame in
    // Runs on AVFoundation / WebRTC capture queue (off UI thread).
    // Apply Metal, CoreImage, Vision, or CoreML transforms and return a new RTCVideoFrame.
    return frame
  }

  let blockObj = unsafeBitCast(block, to: AnyObject.self)
  _ = registry.perform(selector, with: trackId, with: blockObj)
}
```

Pass `trackId = "*"` to process all local video tracks, or `block = nil` to detach.

### Android (Kotlin / OpenGL ES / MLKit)

Register a `(VideoFrame) -> VideoFrame` lambda into `WebRTCEngine`:

```kotlin
import com.margelo.nitro.webrtc.WebRTCEngine
import org.webrtc.VideoFrame

fun attachMyVideoProcessor(trackId: String) {
  WebRTCEngine.setFrameProcessor(trackId) { frame ->
    // Runs on SurfaceTextureHelper's EGL thread (off UI thread).
    // If you allocate a new VideoFrame, core releases it automatically after delivery.
    frame
  }
}
```

---

## 2. Custom Audio DSP Processor (RNNoise, Krisp, Custom C++ Voice DSP)

Audio processor hooks run on captured 16-bit PCM audio frames off the UI thread.

### iOS (Swift / C++)

Register a `@convention(block) (UnsafeMutablePointer<Int16>, Int32, Int32, Int32) -> Void` via `NitroWebRTCTrackRegistry`:

```swift
let selector = NSSelectorFromString("setAudioProcessorForTrackId:block:")
let block: @convention(block) (UnsafeMutablePointer<Int16>, Int32, Int32, Int32) -> Void = {
  samples, frameCount, sampleRate, channels in
  // Mutate PCM16 samples in place off the UI thread.
}
```

### Android (Kotlin / C++ JNI)

```kotlin
import com.margelo.nitro.webrtc.WebRTCEngine

WebRTCEngine.setAudioProcessor("*") { pcm16Bytes, sampleRate, channels ->
  // Mutate little-endian PCM16 samples in place on the audio capture thread.
}
```

---

## 3. Custom End-to-End Encryption (MLS, Signal Protocol, BoringSSL, libsodium)

`nitro-ui-webrtc` exposes an ABI-stable pure-C vtable in [`NitroFrameCryptorBridge.h`](../packages/nitro-ui-webrtc-e2ee/cpp/include/NitroWebRTCE2EE/NitroFrameCryptorBridge.h) so custom C/C++/Rust E2EE plugins can plug straight into Chromium's `webrtc::FrameEncryptorInterface` and `FrameDecryptorInterface` with **zero Chromium header dependencies**:

```c
#include <NitroWebRTCE2EE/NitroFrameCryptorBridge.h>

static NitroFrameCryptorBridge myBridge = {
  .magic = NITRO_FRAME_CRYPTOR_BRIDGE_MAGIC, // 0x4E574331 ('NWC1')
  .version = NITRO_FRAME_CRYPTOR_BRIDGE_VERSION,
  .context = myCryptoContext,
  .encrypt = myEncryptFn,
  .decrypt = myDecryptFn,
  .maxCiphertextByteSize = myMaxCiphertextFn,
  .maxPlaintextByteSize = myMaxPlaintextFn,
};
```

Expose `&myBridge` as a Nitro `Int64` handle from your plugin and attach it in TypeScript:

```ts
rtpSender.setNativeFrameEncryptor(myPlugin.getEncryptorHandle())
rtpReceiver.setNativeFrameDecryptor(myPlugin.getDecryptorHandle())
```

---

## 4. Custom Video Renderer (Skia, Custom Metal Shaders, AR / 3D)

Because `nitro-ui-webrtc` has zero UI dependency, you can build your own NitroUI view plugin without depending on `nitro-ui-webrtc-view`:

- **iOS:** Look up the live `RTCVideoTrack` using `NitroWebRTCTrackRegistry.trackForId:(NSString *)trackId` and attach your own `RTCVideoRenderer`.
- **Android:** Look up the live `org.webrtc.VideoTrack` using `WebRTCEngine.findVideoTrack(trackId)` and reuse the process-wide shared `WebRTCEngine.eglBase` OpenGL context to prevent multi-context OOM crashes.

---

## 5. CallKit, Android Telecom & VoIP Push Plugins

`nitro-ui-webrtc` intentionally leaves OS call UI (`CXProvider`, PushKit, Android `ConnectionService`, ringtones) to dedicated standalone libraries. To integrate cleanly with zero audio-session conflicts:

1. Import only `nitro-ui-webrtc` (headless, zero UI dependency) to initialize `PeerConnection` and ICE in the background when a VoIP push arrives.
2. Call `AudioSession.configure({ mode: 'voice-chat', manualAudioSession: true })`.
3. Forward CallKit's `provider(_:didActivate:)` and `provider(_:didDeactivate:)` callbacks to `AudioSession.setActive(true)` and `AudioSession.setActive(false)`.
