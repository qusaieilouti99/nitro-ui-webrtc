# Plugin Authoring Guide

`nitro-ui-webrtc` exposes clean native extension hooks on its core engine. Every companion module in this repository (`view`, `e2ee`, `processors`, `screen`) is built on top of these exact hooks, so you can replace any of them or build your own native plugins without forking core.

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

## 2. Custom Audio DSP Processor (No-Op on Outbound Audio Today)

`NitroWebRTCTrackRegistry.setAudioProcessorForTrackId:block:` (iOS) and `WebRTCEngine.setAudioProcessor(trackId, ...)` (Android) exist as registry hooks, **but have no audible effect on outbound call audio today**:
- `nitro-ui-webrtc` currently constructs Chromium's default ADM with no ADM injection API.
- On Android, `JavaAudioDeviceModule`'s sample callback receives a copy for monitoring/recording rather than mutating outbound PCM before Opus encoding.
- On iOS, `processAudioSamples` is not invoked by the default CoreAudio ADM.

### iOS (Swift / C++)

```swift
guard let registry = NSClassFromString("NitroWebRTCTrackRegistry") as? NSObject.Type else { return }
let selector = NSSelectorFromString("setAudioProcessorForTrackId:block:")
guard registry.responds(to: selector) else { return }

let block: @convention(block) (UnsafeMutablePointer<Int16>, Int32, Int32, Int32) -> Void = {
  samples, frameCount, sampleRate, channels in
  // Invoked only if a custom RTCAudioDevice forwards captured PCM16 buffers here.
}
let blockObj = unsafeBitCast(block, to: AnyObject.self)
_ = registry.perform(selector, with: "*", with: blockObj)
```

### Android (Kotlin / C++ JNI)

```kotlin
import com.margelo.nitro.webrtc.WebRTCEngine

WebRTCEngine.setAudioProcessor("*") { pcm16Bytes, sampleRate, channels ->
  // Monitoring copy only on stock JavaAudioDeviceModule (does not alter outbound Opus audio).
}
```

---

## 3. Custom End-to-End Encryption (Signal Protocol, MLS, BoringSSL, libsodium, Rust)

### Which language do you write a custom Frame Encryptor in?

- **Recommended: C, C++, or Rust (with `extern "C"` FFI)** exposed through a tiny Nitro v1 C++ `HybridObject` (`@iOS({ language: 'c++' }) @Android({ language: 'c++' })`). You write it **once** and it runs natively on both iOS and Android. Signal Protocol (`libsignal`), MLS (`openmls`), `libsodium`, BoringSSL, and OpenSSL are all C/C++/Rust libraries.
- **Also possible: Swift (`@convention(c)`) or Kotlin (JNI)** if you need OS-native keystores (Apple CryptoKit / Android Keystore) behind the same 4-function-pointer pure-C bridge.
- **Why NOT JavaScript / TypeScript?** In NitroUI, JS executes synchronously on the **Main (UI) thread**, while WebRTC media packets arrive 30 to 100 times per second on Chromium's C++ RTP worker thread. Calling JS per video/audio packet would block UI rendering and cause frame drops.

### Why you NEVER have to recompile Chromium to build a custom E2EE plugin

Normally, attaching a custom `webrtc::FrameEncryptorInterface` or `webrtc::FrameDecryptorInterface` in WebRTC forces every plugin author to compile against Chromium's multi-gigabyte C++ header tree and match the exact Chromium milestone ABI.

`nitro-ui-webrtc` solves this once at the engine layer:
1. Our precompiled upstream Chromium binaries (built in [`engine/`](../engine/README.md)) include a tiny 60-line adapter on `RTCRtpSender` / `RTCRtpReceiver` that recognizes an **ABI-stable pure-C struct** (`NitroFrameCryptorBridge`, magic `0x4E574331` / `'NWC1'`).
2. Plugin authors **never compile Chromium and never include a single Chromium header**.
3. You only copy the small pure-C header [`NitroFrameCryptorBridge.h`](../packages/nitro-ui-webrtc-e2ee/cpp/include/NitroWebRTCE2EE/NitroFrameCryptorBridge.h), fill in 4 C function pointers backed by Signal Protocol (`libsignal`), MLS (`openmls`), `libsodium`, BoringSSL, or a hardware enclave, and pass its `Int64` address into `RtpSender.setNativeFrameEncryptor(...)` / `RtpReceiver.setNativeFrameDecryptor(...)`.

**Bridge contract notes:**
- `mediaType` is `0` for audio and `1` for video.
- On iOS, `decrypt` currently receives `ssrc = 0` and Chromium's `additional_data` is not forwarded to the C callbacks.
- Always check `sender.supportsNativeFrameEncryption` / `receiver.supportsNativeFrameDecryption` before calling `setNativeFrameEncryptor` / `setNativeFrameDecryptor`. Calling the raw pointer setter directly on an Android build without the bridge hook passes your `NitroFrameCryptorBridge*` to Chromium expecting a `webrtc::FrameEncryptorInterface*`, which will crash.

### Step 1: Implement the Pure-C Bridge in Your Nitro Plugin (C / C++ / Rust FFI)

```cpp
#include <cstdint>
#include <cstring>

// Pure-C ABI-stable contract (zero Chromium headers required)
static constexpr uint32_t NITRO_FRAME_CRYPTOR_BRIDGE_MAGIC = 0x4E574331u; // 'NWC1'
static constexpr uint32_t NITRO_FRAME_CRYPTOR_BRIDGE_VERSION = 1u;

struct NitroFrameCryptorBridge {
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
};

// Example: wrap Signal Protocol, MLS, or libsodium inside your own Nitro HybridObject
class HybridSignalFrameCryptor : public HybridSignalFrameCryptorSpec {
public:
  HybridSignalFrameCryptor() {
    _bridge.magic = NITRO_FRAME_CRYPTOR_BRIDGE_MAGIC;
    _bridge.version = NITRO_FRAME_CRYPTOR_BRIDGE_VERSION;
    _bridge.context = this;
    _bridge.encrypt = [](void* ctx, int mediaType, uint32_t ssrc,
                         const uint8_t* inData, size_t inSize,
                         uint8_t* outData, size_t outCapacity, size_t* outWritten) -> int {
      auto* self = static_cast<HybridSignalFrameCryptor*>(ctx);
      // Runs on Chromium's RTP packetizer thread (never NitroUI's UI thread).
      // Return 0 on success and write encrypted length to *outWritten.
      return self->encryptWithSignal(inData, inSize, outData, outCapacity, outWritten);
    };
    _bridge.decrypt = [](void* ctx, int mediaType, uint32_t ssrc,
                         const uint8_t* inData, size_t inSize,
                         uint8_t* outData, size_t outCapacity, size_t* outWritten) -> int {
      auto* self = static_cast<HybridSignalFrameCryptor*>(ctx);
      // Runs on Chromium's RTP receiver thread before codec decoding.
      // Return 0 on success; any non-zero code drops the unauthenticated frame.
      return self->decryptWithSignal(inData, inSize, outData, outCapacity, outWritten);
    };
    _bridge.maxCiphertextByteSize = [](void*, size_t plainSize) { return plainSize + 64; };
    _bridge.maxPlaintextByteSize = [](void*, size_t cipherSize) { return cipherSize; };
  }

  int64_t getNativeEncryptorHandle() override { return reinterpret_cast<int64_t>(&_bridge); }
  int64_t getNativeDecryptorHandle() override { return reinterpret_cast<int64_t>(&_bridge); }

private:
  NitroFrameCryptorBridge _bridge{};
};
```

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

// Later, on call teardown (ALWAYS detach with 0n before closing pc or releasing signalCryptor):
function cleanup() {
  sub.remove()
  sender.setNativeFrameEncryptor(0n)
  receiverHandles.forEach((detach) => detach())
  pc.close()
}
```

> **Note:** Keep a strong JavaScript reference to your `HybridObject` cryptor for as long as it is attached, and call `setNativeFrameEncryptor(0n)` / `setNativeFrameDecryptor(0n)` before closing the `PeerConnection`. See `packages/nitro-ui-webrtc-e2ee/src/MediaFrameCryptor.ts` for a reference attachment helper.

---

## 4. Custom Video Renderer (Skia, Custom Metal Shaders, AR / 3D)

You can build your own NitroUI view plugin without depending on `nitro-ui-webrtc-view`'s renderer:

- **iOS:** Look up the live `RTCVideoTrack` using `NitroWebRTCTrackRegistry.trackForId:(NSString *)trackId` and attach your own `RTCVideoRenderer`.
- **Android:** Look up the live `org.webrtc.VideoTrack` using `WebRTCEngine.findVideoTrack(trackId)` and reuse the process-wide shared `WebRTCEngine.eglBase` OpenGL context to prevent multi-context OOM crashes.

---

## 5. CallKit, Android Telecom & VoIP Push Plugins

`nitro-ui-webrtc` intentionally leaves OS call UI (`CXProvider`, PushKit, Android `ConnectionService`, ringtones) to standalone libraries. See the **CallKit & Android Telecom Handoff** section in [`packages/nitro-ui-webrtc/README.md`](../packages/nitro-ui-webrtc/README.md#callkit--android-telecom-handoff) for `manualAudioSession: true` setup.
