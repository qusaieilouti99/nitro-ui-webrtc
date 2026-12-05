# iOS `sdk/objc` C++ FrameCryptor / `NitroFrameCryptorBridge` Hook Blueprint

Upstream Chromium WebRTC's Android SDK (`sdk/android`) exposes `RtpSender.setFrameEncryptor` and `RtpReceiver.setFrameDecryptor`, while on iOS (`sdk/objc`), `RTCRtpSender` and `RTCRtpReceiver` wrap `webrtc::scoped_refptr<webrtc::RtpSenderInterface>` and `webrtc::scoped_refptr<webrtc::RtpReceiverInterface>` without exposing Objective-C setters.

`HybridRtpSender.swift` and `HybridRtpReceiver.swift` check for these selectors at runtime:
- `setNativeFrameEncryptorPointer:(NSNumber *)pointer` on `RTCRtpSender`
- `setNativeFrameDecryptorPointer:(NSNumber *)pointer` on `RTCRtpReceiver`

## Patch Scope (`engine/patches/apply-ios-frame-cryptor-hooks.py`)

The patch adds both Objective-C methods and an ABI-stable `NitroFrameCryptorBridge` adapter supporting **v1 and v2**:

1. **Pure-C `NitroFrameCryptorBridge` (magic `0x4E574331` / `'NWC1'`):**
   - **v1 (`version == 1`):** `encrypt`, `decrypt`, `maxCiphertextByteSize`, `maxPlaintextByteSize`.
   - **v2 (`version >= 2`):** adds `retain(ctx)` (called in `NitroBridgeFrame{En,De}cryptor` constructor), `release(ctx)` (called in destructor so native ref-counting eliminates GC use-after-free), `encryptV2` (forwards `additional_data`), and `decryptV2` (forwards `csrcs` and `additional_data`).
   - Explicit `webrtc::MediaType` mapping (`AUDIO -> 0`, `VIDEO -> 1`, `DATA -> 2`).
2. **Direct `webrtc::FrameEncryptorInterface*` / `webrtc::FrameDecryptorInterface*` fallback:**
   - When the pointer's leading 4 bytes do not match `'NWC1'`, it is wrapped with `webrtc::scoped_refptr<...>(raw)` (caller must pass a valid `RefCountInterface`-backed instance).

With this hook in place, our shared C++20 E2EE module (`nitro-ui-webrtc-e2ee`) or any third-party Signal/MLS/libsodium plugin attaches identically on iOS and Android via `sender.setNativeFrameEncryptor(ptr)` / `receiver.setNativeFrameDecryptor(ptr)` with zero Chromium C++ header coupling.
