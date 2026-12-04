#!/usr/bin/env python3
"""
Applies minimal, ABI-stable C++ FrameEncryptorInterface / FrameDecryptorInterface hooks
to upstream Chromium WebRTC's iOS ObjC SDK (`sdk/objc/api/peerconnection/RTCRtpSender.{h,mm}`
and `RTCRtpReceiver.{h,mm}`).

Supports both:
  1. ABI-stable pure-C `NitroFrameCryptorBridge` pointers (magic 0x4E574331 / 'NWC1') —
     zero Chromium C++ header coupling for `nitro-ui-webrtc-e2ee` and community E2EE plugins.
  2. Direct `webrtc::FrameEncryptorInterface*` / `webrtc::FrameDecryptorInterface*` pointers.
"""

from pathlib import Path
import sys

SENDER_HEADER_DECL = """
/** Attaches a native C++ FrameEncryptorInterface* or NitroFrameCryptorBridge* (0 to detach). */
- (void)setNativeFrameEncryptorPointer:(NSNumber *)pointer;
"""

RECEIVER_HEADER_DECL = """
/** Attaches a native C++ FrameDecryptorInterface* or NitroFrameCryptorBridge* (0 to detach). */
- (void)setNativeFrameDecryptorPointer:(NSNumber *)pointer;
"""

BRIDGE_COMMON_CPP = r"""
// --- nitro-ui-webrtc ABI-stable FrameCryptor bridge ---
#include <cstdint>
#include <cstring>
#include "api/array_view.h"
#include "api/crypto/frame_encryptor_interface.h"
#include "api/crypto/frame_decryptor_interface.h"
#include "api/make_ref_counted.h"

namespace {
constexpr uint32_t kNitroFrameCryptorBridgeMagic = 0x4E574331u; // 'NWC1'

struct NitroFrameCryptorBridgeC {
  uint32_t magic;
  uint32_t version;
  void* context;
  int (*encrypt)(void* ctx,
                 int media_type,
                 uint32_t ssrc,
                 const uint8_t* in_data,
                 size_t in_size,
                 uint8_t* out_data,
                 size_t out_capacity,
                 size_t* out_written);
  int (*decrypt)(void* ctx,
                 int media_type,
                 uint32_t ssrc,
                 const uint8_t* in_data,
                 size_t in_size,
                 uint8_t* out_data,
                 size_t out_capacity,
                 size_t* out_written);
  size_t (*max_ciphertext_byte_size)(void* ctx, size_t plaintext_size);
  size_t (*max_plaintext_byte_size)(void* ctx, size_t ciphertext_size);
};
"""

SENDER_BRIDGE_CPP = BRIDGE_COMMON_CPP + r"""
class NitroBridgeFrameEncryptor : public webrtc::FrameEncryptorInterface {
 public:
  explicit NitroBridgeFrameEncryptor(const NitroFrameCryptorBridgeC* bridge)
      : bridge_(bridge) {}

  int Encrypt(webrtc::MediaType media_type,
              uint32_t ssrc,
              webrtc::ArrayView<const uint8_t> additional_data,
              webrtc::ArrayView<const uint8_t> frame,
              webrtc::ArrayView<uint8_t> encrypted_frame,
              size_t* bytes_written) override {
    if (!bridge_ || !bridge_->encrypt) return -1;
    (void)additional_data;
    return bridge_->encrypt(
        bridge_->context,
        static_cast<int>(media_type),
        ssrc,
        frame.data(),
        frame.size(),
        encrypted_frame.data(),
        encrypted_frame.size(),
        bytes_written);
  }

  size_t GetMaxCiphertextByteSize(webrtc::MediaType media_type,
                                  size_t frame_size) override {
    (void)media_type;
    if (!bridge_ || !bridge_->max_ciphertext_byte_size) return frame_size + 64;
    return bridge_->max_ciphertext_byte_size(bridge_->context, frame_size);
  }

 private:
  const NitroFrameCryptorBridgeC* bridge_;
};
}  // namespace
// --- end nitro-ui-webrtc bridge ---
"""

RECEIVER_BRIDGE_CPP = BRIDGE_COMMON_CPP + r"""
class NitroBridgeFrameDecryptor : public webrtc::FrameDecryptorInterface {
 public:
  explicit NitroBridgeFrameDecryptor(const NitroFrameCryptorBridgeC* bridge)
      : bridge_(bridge) {}

  Result Decrypt(webrtc::MediaType media_type,
                 const std::vector<uint32_t>& csrcs,
                 webrtc::ArrayView<const uint8_t> additional_data,
                 webrtc::ArrayView<const uint8_t> encrypted_frame,
                 webrtc::ArrayView<uint8_t> frame) override {
    (void)csrcs;
    (void)additional_data;
    if (!bridge_ || !bridge_->decrypt) {
      return Result(Status::kFailedToDecrypt, 0);
    }
    size_t written = 0;
    int rc = bridge_->decrypt(
        bridge_->context,
        static_cast<int>(media_type),
        0,
        encrypted_frame.data(),
        encrypted_frame.size(),
        frame.data(),
        frame.size(),
        &written);
    if (rc == 0) {
      return Result(Status::kOk, written);
    }
    return Result(Status::kFailedToDecrypt, 0);
  }

  size_t GetMaxPlaintextByteSize(webrtc::MediaType media_type,
                                 size_t encrypted_frame_size) override {
    (void)media_type;
    if (!bridge_ || !bridge_->max_plaintext_byte_size) return encrypted_frame_size;
    return bridge_->max_plaintext_byte_size(bridge_->context, encrypted_frame_size);
  }

 private:
  const NitroFrameCryptorBridgeC* bridge_;
};
}  // namespace
// --- end nitro-ui-webrtc bridge ---
"""

SENDER_METHOD_MM = r"""
- (void)setNativeFrameEncryptorPointer:(NSNumber *)pointer {
  int64_t addr = pointer.longLongValue;
  if (addr == 0) {
    _nativeRtpSender->SetFrameEncryptor(nullptr);
    return;
  }
  uint32_t magic = 0;
  std::memcpy(&magic, reinterpret_cast<const void *>(addr), sizeof(magic));
  if (magic == kNitroFrameCryptorBridgeMagic) {
    auto *bridge = reinterpret_cast<const NitroFrameCryptorBridgeC *>(addr);
    _nativeRtpSender->SetFrameEncryptor(
        webrtc::make_ref_counted<NitroBridgeFrameEncryptor>(bridge));
  } else {
    auto *raw = reinterpret_cast<webrtc::FrameEncryptorInterface *>(addr);
    _nativeRtpSender->SetFrameEncryptor(
        webrtc::scoped_refptr<webrtc::FrameEncryptorInterface>(raw));
  }
}
"""

RECEIVER_METHOD_MM = r"""
- (void)setNativeFrameDecryptorPointer:(NSNumber *)pointer {
  int64_t addr = pointer.longLongValue;
  if (addr == 0) {
    _nativeRtpReceiver->SetFrameDecryptor(nullptr);
    return;
  }
  uint32_t magic = 0;
  std::memcpy(&magic, reinterpret_cast<const void *>(addr), sizeof(magic));
  if (magic == kNitroFrameCryptorBridgeMagic) {
    auto *bridge = reinterpret_cast<const NitroFrameCryptorBridgeC *>(addr);
    _nativeRtpReceiver->SetFrameDecryptor(
        webrtc::make_ref_counted<NitroBridgeFrameDecryptor>(bridge));
  } else {
    auto *raw = reinterpret_cast<webrtc::FrameDecryptorInterface *>(addr);
    _nativeRtpReceiver->SetFrameDecryptor(
        webrtc::scoped_refptr<webrtc::FrameDecryptorInterface>(raw));
  }
}
"""


def patch_header(path: Path, marker: str, declaration: str) -> None:
    text = path.read_text(encoding="utf-8")
    if marker in text:
        print(f"Already patched: {path}")
        return
    idx = text.rfind("@end")
    if idx == -1:
        raise RuntimeError(f"Could not find @end in {path}")
    patched = text[:idx] + declaration + "\n" + text[idx:]
    path.write_text(patched, encoding="utf-8")
    print(f"Patched header: {path}")


def patch_mm(path: Path, marker: str, preamble: str, method_impl: str) -> None:
    text = path.read_text(encoding="utf-8")
    if marker in text:
        print(f"Already patched: {path}")
        return
    impl_idx = text.find("@implementation")
    if impl_idx == -1:
        raise RuntimeError(f"Could not find @implementation in {path}")
    text = text[:impl_idx] + preamble + "\n" + text[impl_idx:]
    end_idx = text.rfind("@end")
    if end_idx == -1:
        raise RuntimeError(f"Could not find @end in {path}")
    text = text[:end_idx] + method_impl + "\n" + text[end_idx:]
    path.write_text(text, encoding="utf-8")
    print(f"Patched implementation: {path}")


def main() -> None:
    if len(sys.argv) != 2:
        print("Usage: apply-ios-frame-cryptor-hooks.py <chromium-webrtc-src-dir>", file=sys.stderr)
        sys.exit(1)

    src = Path(sys.argv[1])
    pc_dir = src / "sdk/objc/api/peerconnection"
    sender_h = pc_dir / "RTCRtpSender.h"
    sender_mm = pc_dir / "RTCRtpSender.mm"
    receiver_h = pc_dir / "RTCRtpReceiver.h"
    receiver_mm = pc_dir / "RTCRtpReceiver.mm"

    for p in (sender_h, sender_mm, receiver_h, receiver_mm):
        if not p.exists():
            raise FileNotFoundError(f"Expected upstream WebRTC file not found: {p}")

    patch_header(sender_h, "setNativeFrameEncryptorPointer:", SENDER_HEADER_DECL)
    patch_mm(sender_mm, "setNativeFrameEncryptorPointer:", SENDER_BRIDGE_CPP, SENDER_METHOD_MM)
    patch_header(receiver_h, "setNativeFrameDecryptorPointer:", RECEIVER_HEADER_DECL)
    patch_mm(receiver_mm, "setNativeFrameDecryptorPointer:", RECEIVER_BRIDGE_CPP, RECEIVER_METHOD_MM)
    print("Successfully applied nitro-ui-webrtc iOS FrameCryptor hooks!")


if __name__ == "__main__":
    main()
