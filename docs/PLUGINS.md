# Plugin Authoring Guide

`nitro-ui-webrtc` exposes clean native extension hooks on its core engine. Every companion module in this repository (`view`, `e2ee`, `processors`, `screen`) is built on top of these exact hooks, so you can replace any of them or build your own native plugins without forking core.

> **UI-Thread Golden Rule:** NitroUI executes React 19 and JavaScript synchronously on the Main (UI) thread. Every plugin hook below runs on a dedicated native capture, audio, GPU, or Chromium media worker thread so heavy processing never drops UI frames.

---

## 1. Custom Pre-Encode Video Processor (CoreML, Vision, MediaPipe, OpenGL)

Pre-encode hooks run directly on the captured camera frame before Chromium encodes it. Both your local preview and remote WebRTC peers receive your transformed frame automatically.

### iOS (Swift / Metal / CoreML)

Register a `@convention(block) (RTCVideoFrame) -> RTCVideoFrame` into `NitroWebRTCTrackRegistry` using Objective-C runtime lookup (zero Swift-C++ header coupling). Reuse a single Metal-backed `CIContext` across frames to avoid per-frame pipeline stalls:

```swift
import Foundation
import WebRTC

func attachMyVideoProcessor(trackId: String) {
  guard let registry = NSClassFromString("NitroWebRTCTrackRegistry") as? NSObject.Type else { return }
  let selector = NSSelectorFromString("setFrameProcessorForTrackId:block:")
  guard registry.responds(to: selector) else { return }

  let block: @convention(block) (RTCVideoFrame) -> RTCVideoFrame = { frame in
    // Runs on AVFoundation / WebRTC capture queue (off UI thread).
    // Apply Metal, shared CIContext CoreImage, Vision, or CoreML transforms and return a new RTCVideoFrame.
    return frame
  }

  // Use `as AnyObject` (not `unsafeBitCast`) so Swift properly heap-copies the block under `-O`.
  _ = registry.perform(selector, with: trackId, with: block as AnyObject)
}
```

Pass `trackId = "*"` to process all local video tracks, or `block = nil` to detach.

### Android (Kotlin / OpenGL ES / MLKit)

Register a `(VideoFrame) -> VideoFrame` lambda into `WebRTCEngine`. When rendering into a GPU texture on `SurfaceTextureHelper`'s EGL thread, synchronize with `glFenceSync` (rather than blocking `glFinish()`) before handing the output texture to downstream encoders:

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

## 2. Custom Audio DSP Processor & PCM Metering

`NitroWebRTCTrackRegistry.setAudioProcessorForTrackId:block:` (iOS) and `WebRTCEngine.setAudioProcessor(trackId, ...)` (Android) expose audio sample hooks. Always inspect `AudioProcessor.isInPlaceAudioProcessingSupported` at runtime:

- **Stock Chromium ADM (`isInPlaceAudioProcessingSupported === false`):**
  - On **Android**, `JavaAudioDeviceModule`'s sample callback delivers captured PCM16 buffers for real-time monitoring (which powers real PCM16 RMS metering in `useAudioLevel`), but does not mutate outbound PCM in-place before Opus encoding.
  - On **iOS**, `processAudioSamples` is not invoked by the default CoreAudio ADM.
- **Custom ADM (`isInPlaceAudioProcessingSupported === true`):** Linking a Chromium engine wired with `CustomProcessing` / custom `RTCAudioDevice` invokes registered DSP blocks in-place before Opus encoding.

### iOS (Swift / C++)

```swift
guard let registry = NSClassFromString("NitroWebRTCTrackRegistry") as? NSObject.Type else { return }
let selector = NSSelectorFromString("setAudioProcessorForTrackId:block:")
guard registry.responds(to: selector) else { return }

let block: @convention(block) (UnsafeMutablePointer<Int16>, Int32, Int32, Int32) -> Void = {
  samples, frameCount, sampleRate, channels in
  // Invoked when a custom RTCAudioDevice forwards captured PCM16 buffers here.
}
// Use `as AnyObject` (not `unsafeBitCast`) so Swift properly heap-copies the block under `-O`.
_ = registry.perform(selector, with: "*", with: block as AnyObject)
```

### Android (Kotlin / C++ JNI)

```kotlin
import com.margelo.nitro.webrtc.WebRTCEngine

WebRTCEngine.setAudioProcessor("*") { pcm16Bytes, sampleRate, channels ->
  // Receives captured PCM16 buffers (monitoring copy on stock JavaAudioDeviceModule;
  // in-place pre-Opus DSP only when a custom ADM is linked).
}
```

---

## 3. Custom End-to-End Encryption (Signal Protocol, MLS, BoringSSL, libsodium, Rust)

### Which language do you write a custom Frame Encryptor in?

- **Recommended: C, C++, or Rust (with `extern "C"` FFI)** exposed through a tiny Nitro v1 C++ `HybridObject` (`@iOS({ language: 'c++' }) @Android({ language: 'c++' })`). You write it **once** and it runs natively on both iOS and Android. Signal Protocol (`libsignal`), MLS (`openmls`), `libsodium`, BoringSSL, and OpenSSL are all C/C++/Rust libraries.
- **Also possible: Swift (`@convention(c)`) or Kotlin (JNI)** if you need OS-native keystores (Apple CryptoKit / Android Keystore) behind the same pure-C bridge.
- **Why NOT JavaScript / TypeScript?** In NitroUI, JS executes synchronously on the **Main (UI) thread**, while WebRTC media packets arrive 30 to 100 times per second on Chromium's C++ RTP worker thread. Calling JS per video/audio packet would block UI rendering and cause frame drops.

### Why you NEVER have to recompile Chromium to build a custom E2EE plugin

Normally, attaching a custom `webrtc::FrameEncryptorInterface` or `webrtc::FrameDecryptorInterface` in WebRTC forces every plugin author to compile against Chromium's multi-gigabyte C++ header tree and match the exact Chromium milestone ABI.

`nitro-ui-webrtc` solves this once at the engine layer:
1. Our precompiled upstream Chromium binaries (built in [`engine/`](../engine/README.md)) include a lightweight adapter on `RTCRtpSender` / `RTCRtpReceiver` that recognizes an **ABI-stable pure-C struct** (`NitroFrameCryptorBridge`, magic `0x4E574331` / `'NWC1'`).
2. **`NitroFrameCryptorBridge` v2** extends v1 while keeping fields 1..7 at identical byte offsets (100% backward-compatible with v1 engines and v1 plugins):
   - `retain(ctx)` / `release(ctx)`: called by Chromium's native encryptor/decryptor constructor and destructor so `context` stays alive safely even if the JS wrapper is GC'd mid-call.
   - `encryptV2(...)` / `decryptV2(...)`: forwards Chromium's `additional_data` (AAD) buffer and `csrcs` list alongside `mediaType` (`0 = AUDIO`, `1 = VIDEO`, `2 = DATA`) and `ssrc`.
3. Plugin authors **never compile Chromium and never include a single Chromium header**. Just copy [`NitroFrameCryptorBridge.h`](../packages/nitro-ui-webrtc-e2ee/cpp/include/NitroWebRTCE2EE/NitroFrameCryptorBridge.h), register your native bridge pointer with core's opaque handle registry via `nitro_webrtc_register_frame_cryptor_bridge(rawPtr)` (and unregister on teardown with `nitro_webrtc_unregister_frame_cryptor_bridge(token)`), and pass the returned opaque `Int64` token into `RtpSender.setNativeFrameEncryptor(...)` / `RtpReceiver.setNativeFrameDecryptor(...)`.

**Opaque Handle Registry & Bridge Contract Notes:**
- **No raw JS pointer dereferencing:** `RtpSender.setNativeFrameEncryptor` and `RtpReceiver.setNativeFrameDecryptor` **reject** arbitrary `Int64` integers from JS. Only `0n` (detach) or a live opaque token issued by `nitro_webrtc_register_frame_cryptor_bridge` is resolved to a native `NitroFrameCryptorBridge*` pointer inside core (`NitroWebRTCTrackRegistry` on iOS, `NitroCryptorHandleRegistry.cpp` + `WebRTCEngine.resolveCryptorBridge` on Android).
- Look up the C registry symbols dynamically via `dlsym(RTLD_DEFAULT, "nitro_webrtc_register_frame_cryptor_bridge")` and `dlsym(RTLD_DEFAULT, "nitro_webrtc_unregister_frame_cryptor_bridge")` (zero link-time coupling to `NitroWebRTC`), register your `&bridge` once in your native cryptor constructor, and unregister the token in its destructor.
- Always check `sender.supportsNativeFrameEncryption` / `receiver.supportsNativeFrameDecryption` before calling `setNativeFrameEncryptor` / `setNativeFrameDecryptor`.
- Populate both v1 (`encrypt`/`decrypt`) and v2 (`retain`/`release`/`encryptV2`/`decryptV2`) fields when setting `version = 2` so your plugin works identically across both v1 and v2 engine builds.

### Step 1: Implement & Register the Pure-C Bridge (`NitroFrameCryptorBridge` v2) in Your Nitro Plugin

```cpp
#include <cstdint>
#include <cstring>
#include <dlfcn.h>

// Pure-C ABI-stable contract (zero Chromium headers required)
static constexpr uint32_t NITRO_FRAME_CRYPTOR_BRIDGE_MAGIC = 0x4E574331u; // 'NWC1'
static constexpr uint32_t NITRO_FRAME_CRYPTOR_BRIDGE_VERSION = 2u;

using RegisterBridgeFn = int64_t (*)(int64_t rawPtr);
using UnregisterBridgeFn = void (*)(int64_t token);

inline int64_t registerBridgeHandle(const void* bridgePtr) {
  auto fn = reinterpret_cast<RegisterBridgeFn>(
      dlsym(RTLD_DEFAULT, "nitro_webrtc_register_frame_cryptor_bridge"));
  return fn ? fn(reinterpret_cast<int64_t>(bridgePtr)) : 0;
}

inline void unregisterBridgeHandle(int64_t token) {
  if (token == 0) return;
  auto fn = reinterpret_cast<UnregisterBridgeFn>(
      dlsym(RTLD_DEFAULT, "nitro_webrtc_unregister_frame_cryptor_bridge"));
  if (fn) fn(token);
}

struct NitroFrameCryptorBridge {
  // --- v1 ABI (fields 1..7, fixed layout) ---
  uint32_t magic;
  uint32_t version;
  void* context;
  int (*encrypt)(void* ctx, int mediaType, uint32_t ssrc,
                 const uint8_t* inData, size_t inSize,
                 uint8_t* outData, size_t outCapacity, size_t* outWritten);
  int (*decrypt)(void* ctx, int mediaType, uint32_t ssrc,
                 const uint8_t* inData, size_t inSize,
                 uint8_t* outData, size_t outCapacity, size_t* outWritten);
  size_t (*maxCiphertextByteSize)(void* ctx, size_t plaintextSize);
  size_t (*maxPlaintextByteSize)(void* ctx, size_t ciphertextSize);

  // --- v2 ABI (valid when version >= 2) ---
  void (*retain)(void* ctx);
  void (*release)(void* ctx);
  int (*encryptV2)(void* ctx, int mediaType, uint32_t ssrc,
                   const uint8_t* aad, size_t aadSize,
                   const uint8_t* inData, size_t inSize,
                   uint8_t* outData, size_t outCapacity, size_t* outWritten);
  int (*decryptV2)(void* ctx, int mediaType, uint32_t ssrc,
                   const uint32_t* csrcs, size_t csrcCount,
                   const uint8_t* aad, size_t aadSize,
                   const uint8_t* inData, size_t inSize,
                   uint8_t* outData, size_t outCapacity, size_t* outWritten);
};
```

See [`packages/nitro-ui-webrtc-e2ee/cpp/HybridFrameCryptor.cpp`](../packages/nitro-ui-webrtc-e2ee/cpp/HybridFrameCryptor.cpp) for the full production reference implementing IETF RFC 9605 (`SFrame 1.0`: `AES_256_GCM_SHA512_128` / `AES_128_GCM_SHA256_128`), opaque handle registration, `retain`/`release` strong refcounting, replay protection, AAD binding, and H.264 Annex-B framing.

### Step 2: Attach Your Custom Cryptor to Any `PeerConnection`

```ts
import { PeerConnection } from 'nitro-ui-webrtc'
import { SignalFrameCryptor } from 'my-signal-webrtc-plugin'

const pc = new PeerConnection({ iceServers: [{ urls: ['stun:stun.l.google.com:19302'] }] })
const signalCryptor = new SignalFrameCryptor(sessionSecret)

// Outbound track encryption (runs post-encode, pre-SRTP)
const sender = pc.addTrack(videoTrack, ['local'])
if (sender.supportsNativeFrameEncryption) {
  sender.setNativeFrameEncryptor(signalCryptor.getNativeEncryptorHandle())
}

const receiverHandles: Array<() => void> = []

// Inbound track decryption (runs post-SRTP, pre-decode)
const sub = pc.addOnTrackListener((event) => {
  if (event.receiver.supportsNativeFrameDecryption) {
    event.receiver.setNativeFrameDecryptor(signalCryptor.getNativeDecryptorHandle())
    receiverHandles.push(() => event.receiver.setNativeFrameDecryptor(0n))
  }
})

// Later, on call teardown (ALWAYS detach with 0n before closing pc):
function cleanup() {
  sub.remove()
  sender.setNativeFrameEncryptor(0n)
  receiverHandles.forEach((detach) => detach())
  pc.close()
}
```

> **Note:** Even with v2 `retain`/`release` protecting native lifetime, detaching with `0n` before `pc.close()` ensures deterministic cleanup on teardown. See [`packages/nitro-ui-webrtc-e2ee/src/MediaFrameCryptor.ts`](../packages/nitro-ui-webrtc-e2ee/src/MediaFrameCryptor.ts) for the reference attachment helper.

---

## 4. Custom Video Sources & Screen Capture Tracks

Any native plugin (screen share, virtual camera, replay/file source) can register a Chromium `RTCVideoTrack` / `org.webrtc.VideoTrack` into core's track registry and expose its `trackId` to JavaScript. Consumers then call:

```ts
const track = MediaDevices.getVideoTrack(trackId)
if (track) {
  pc.addTrack(track, ['custom-source'])
}
```

That returns a first-class `VideoTrack` HybridObject usable everywhere (`PeerConnection.addTrack`, `RtpSender.replaceTrack`, and `<RTCVideoView track={track} />`). `nitro-ui-webrtc-screen` uses this exact mechanism for both iOS ReplayKit (in-app and Broadcast Extension App Group receiver) and Android `MediaProjection`.

---

## 5. Custom Video Renderer (Skia, Custom Metal Shaders, AR / 3D)

You can build your own NitroUI view plugin without depending on `nitro-ui-webrtc-view`'s renderer:

- **iOS:** Look up the live `RTCVideoTrack` using `NitroWebRTCTrackRegistry.trackForId:(NSString *)trackId` and attach your own `RTCVideoRenderer`.
- **Android:** Look up the live `org.webrtc.VideoTrack` using `WebRTCEngine.findVideoTrack(trackId)` and reuse the process-wide shared `WebRTCEngine.eglBase` OpenGL context to prevent multi-context OOM crashes.

---

## 6. CallKit, Android Telecom & VoIP Push Plugins

`nitro-ui-webrtc` intentionally leaves OS call UI (`CXProvider`, PushKit, Android `ConnectionService`, ringtones) to standalone libraries. See the **CallKit & Android Telecom Handoff** section in [`packages/nitro-ui-webrtc/README.md`](../packages/nitro-ui-webrtc/README.md#callkit--android-telecom-handoff) for `manualAudioSession: true` setup.
