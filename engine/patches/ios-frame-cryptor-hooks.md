# iOS `sdk/objc` C++ FrameCryptor / FrameTransformer Hook Blueprint

Upstream Chromium WebRTC's Android SDK (`sdk/android`) already exposes:
- `RtpSender.setFrameEncryptor(FrameEncryptor)` (`long getNativeFrameEncryptor()`)
- `RtpReceiver.setFrameDecryptor(FrameDecryptor)` (`long getNativeFrameDecryptor()`)

On iOS (`sdk/objc`), `RTCRtpSender` and `RTCRtpReceiver` wrap `rtc::scoped_refptr<webrtc::RtpSenderInterface>` and `rtc::scoped_refptr<webrtc::RtpReceiverInterface>`, which already support `SetFrameEncryptor` / `SetFrameDecryptor` / `SetEncoderToPacketizerFrameTransformer` / `SetDepacketizerToDecoderFrameTransformer` in C++—they just lack Objective-C setter methods.

`HybridRtpSender.swift` and `HybridRtpReceiver.swift` already check for these selectors at runtime:
- `setNativeFrameEncryptorPointer:(NSNumber *)pointer` on `RTCRtpSender`
- `setNativeFrameDecryptorPointer:(NSNumber *)pointer` on `RTCRtpReceiver`

## Minimal Patch Scope (~50 lines in `sdk/objc/api/peerconnection/`)

1. **`RTCRtpSender.h` / `RTCRtpSender.mm`:**
   ```objc
   - (void)setNativeFrameEncryptorPointer:(NSNumber *)pointer {
     auto *raw = reinterpret_cast<webrtc::FrameEncryptorInterface *>(pointer.longLongValue);
     _nativeRtpSender->SetFrameEncryptor(
         raw ? webrtc::scoped_refptr<webrtc::FrameEncryptorInterface>(raw) : nullptr);
   }
   ```
2. **`RTCRtpReceiver.h` / `RTCRtpReceiver.mm`:**
   ```objc
   - (void)setNativeFrameDecryptorPointer:(NSNumber *)pointer {
     auto *raw = reinterpret_cast<webrtc::FrameDecryptorInterface *>(pointer.longLongValue);
     _nativeRtpReceiver->SetFrameDecryptor(
         raw ? webrtc::scoped_refptr<webrtc::FrameDecryptorInterface>(raw) : nullptr);
   }
   ```

With this tiny hook in place, our shared C++ E2EE module (`nitro-ui-webrtc-e2ee`) implements `webrtc::FrameEncryptorInterface` and `webrtc::FrameDecryptorInterface` **once in C++** (using Chromium's built-in BoringSSL AES-GCM / SFrame) and attaches identically on both iOS and Android via `sender.setNativeFrameEncryptor(ptr)` / `receiver.setNativeFrameDecryptor(ptr)`.
