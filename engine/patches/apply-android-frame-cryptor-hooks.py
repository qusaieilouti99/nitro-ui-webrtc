#!/usr/bin/env python3
"""
Applies minimal, ABI-stable C++ FrameEncryptorInterface / FrameDecryptorInterface hooks
to upstream Chromium WebRTC's Android SDK:
  - sdk/android/api/org/webrtc/RtpSender.java
  - sdk/android/src/jni/pc/rtp_sender.cc
  - sdk/android/api/org/webrtc/RtpReceiver.java
  - sdk/android/src/jni/pc/rtp_receiver.cc

Exposes `setNitroFrameEncryptorBridge(long bridgePtr)` on `org.webrtc.RtpSender` and
`setNitroFrameDecryptorBridge(long bridgePtr)` on `org.webrtc.RtpReceiver`, accepting
our pure-C `NitroFrameCryptorBridge` pointer (magic 0x4E574331 / 'NWC1') with zero
Chromium C++ header coupling for `nitro-ui-webrtc-e2ee` or custom Signal/MLS plugins.
"""

from pathlib import Path
import sys

BRIDGE_INCLUDES_CPP = r"""// --- nitro-ui-webrtc ABI-stable FrameCryptor bridge includes ---
#include <cstdint>
#include <cstring>
#include <vector>
#include "api/array_view.h"
#include "api/crypto/frame_decryptor_interface.h"
#include "api/crypto/frame_encryptor_interface.h"
#include "api/make_ref_counted.h"
#include "api/media_types.h"
// --- end nitro-ui-webrtc bridge includes ---
"""

BRIDGE_COMMON_CPP = r"""
// --- nitro-ui-webrtc ABI-stable FrameCryptor bridge ---
namespace {
constexpr uint32_t kNitroFrameCryptorBridgeMagic = 0x4E574331u;  // 'NWC1'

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
class NitroBridgeFrameEncryptor : public ::webrtc::FrameEncryptorInterface {
 public:
  explicit NitroBridgeFrameEncryptor(const NitroFrameCryptorBridgeC* bridge)
      : bridge_(bridge) {}

  int Encrypt(::webrtc::MediaType media_type,
              uint32_t ssrc,
              ::webrtc::ArrayView<const uint8_t> additional_data,
              ::webrtc::ArrayView<const uint8_t> frame,
              ::webrtc::ArrayView<uint8_t> encrypted_frame,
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

  size_t GetMaxCiphertextByteSize(::webrtc::MediaType media_type,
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
class NitroBridgeFrameDecryptor : public ::webrtc::FrameDecryptorInterface {
 public:
  explicit NitroBridgeFrameDecryptor(const NitroFrameCryptorBridgeC* bridge)
      : bridge_(bridge) {}

  Result Decrypt(::webrtc::MediaType media_type,
                 const std::vector<uint32_t>& csrcs,
                 ::webrtc::ArrayView<const uint8_t> additional_data,
                 ::webrtc::ArrayView<const uint8_t> encrypted_frame,
                 ::webrtc::ArrayView<uint8_t> frame) override {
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

  size_t GetMaxPlaintextByteSize(::webrtc::MediaType media_type,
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

SENDER_JAVA_METHODS = """
  public void setNitroFrameEncryptorBridge(long bridgePointer) {
    nativeSetNitroFrameEncryptorBridge(nativeRtpSender, bridgePointer);
  }

  private static native void nativeSetNitroFrameEncryptorBridge(
      long rtpSender, long bridgePointer);
"""

RECEIVER_JAVA_METHODS = """
  public void setNitroFrameDecryptorBridge(long bridgePointer) {
    nativeSetNitroFrameDecryptorBridge(nativeRtpReceiver, bridgePointer);
  }

  private static native void nativeSetNitroFrameDecryptorBridge(
      long rtpReceiver, long bridgePointer);
"""

SENDER_JNI_METHOD = r"""
static void JNI_RtpSender_SetNitroFrameEncryptorBridge(
    JNIEnv* jni,
    jlong j_rtp_sender_pointer,
    jlong j_bridge_pointer) {
  auto* sender = reinterpret_cast<::webrtc::RtpSenderInterface*>(j_rtp_sender_pointer);
  if (j_bridge_pointer == 0) {
    sender->SetFrameEncryptor(nullptr);
    return;
  }
  uint32_t magic = 0;
  std::memcpy(&magic, reinterpret_cast<const void*>(j_bridge_pointer), sizeof(magic));
  if (magic == kNitroFrameCryptorBridgeMagic) {
    auto* bridge = reinterpret_cast<const NitroFrameCryptorBridgeC*>(j_bridge_pointer);
    sender->SetFrameEncryptor(::webrtc::make_ref_counted<NitroBridgeFrameEncryptor>(bridge));
  } else {
    auto* raw = reinterpret_cast<::webrtc::FrameEncryptorInterface*>(j_bridge_pointer);
    sender->SetFrameEncryptor(::webrtc::scoped_refptr<::webrtc::FrameEncryptorInterface>(raw));
  }
}
"""

RECEIVER_JNI_METHOD = r"""
static void JNI_RtpReceiver_SetNitroFrameDecryptorBridge(
    JNIEnv* jni,
    jlong j_rtp_receiver_pointer,
    jlong j_bridge_pointer) {
  auto* receiver = reinterpret_cast<::webrtc::RtpReceiverInterface*>(j_rtp_receiver_pointer);
  if (j_bridge_pointer == 0) {
    receiver->SetFrameDecryptor(nullptr);
    return;
  }
  uint32_t magic = 0;
  std::memcpy(&magic, reinterpret_cast<const void*>(j_bridge_pointer), sizeof(magic));
  if (magic == kNitroFrameCryptorBridgeMagic) {
    auto* bridge = reinterpret_cast<const NitroFrameCryptorBridgeC*>(j_bridge_pointer);
    receiver->SetFrameDecryptor(::webrtc::make_ref_counted<NitroBridgeFrameDecryptor>(bridge));
  } else {
    auto* raw = reinterpret_cast<::webrtc::FrameDecryptorInterface*>(j_bridge_pointer);
    receiver->SetFrameDecryptor(::webrtc::scoped_refptr<::webrtc::FrameDecryptorInterface>(raw));
  }
}
"""


def patch_java(path: Path, marker: str, snippet: str) -> None:
    text = path.read_text(encoding="utf-8")
    if marker in text:
        print(f"Already patched: {path}")
        return
    idx = text.rfind("}")
    if idx == -1:
        raise RuntimeError(f"Could not find closing brace in {path}")
    path.write_text(text[:idx] + snippet + "\n" + text[idx:], encoding="utf-8")
    print(f"Patched Java: {path}")


def patch_cc(path: Path, marker: str, preamble: str, fn_impl: str) -> None:
    text = path.read_text(encoding="utf-8")
    if marker in text:
        print(f"Already patched: {path}")
        return
    # Always insert #includes at file scope BEFORE `namespace webrtc {` so included
    # headers never get nested inside `namespace webrtc::webrtc`.
    webrtc_ns_idx = text.find("namespace webrtc {")
    if webrtc_ns_idx == -1:
        raise RuntimeError(f"Could not find namespace webrtc in {path}")
    text = text[:webrtc_ns_idx] + BRIDGE_INCLUDES_CPP + "\n" + text[webrtc_ns_idx:]

    ns_idx = text.find("namespace jni {")
    if ns_idx == -1:
        raise RuntimeError(f"Could not find namespace jni in {path}")
    text = text[:ns_idx] + preamble + "\n" + text[ns_idx:]
    end_idx = text.rfind("}  // namespace jni")
    if end_idx == -1:
        end_idx = text.rfind("} // namespace jni")
    if end_idx == -1:
        raise RuntimeError(f"Could not find closing namespace jni in {path}")
    path.write_text(text[:end_idx] + fn_impl + "\n" + text[end_idx:], encoding="utf-8")
    print(f"Patched JNI C++: {path}")


def main() -> None:
    if len(sys.argv) != 2:
        print("Usage: apply-android-frame-cryptor-hooks.py <chromium-webrtc-src-dir>", file=sys.stderr)
        sys.exit(1)

    src = Path(sys.argv[1])
    sender_java = src / "sdk/android/api/org/webrtc/RtpSender.java"
    sender_cc = src / "sdk/android/src/jni/pc/rtp_sender.cc"
    receiver_java = src / "sdk/android/api/org/webrtc/RtpReceiver.java"
    receiver_cc = src / "sdk/android/src/jni/pc/rtp_receiver.cc"

    for p in (sender_java, sender_cc, receiver_java, receiver_cc):
        if not p.exists():
            raise FileNotFoundError(f"Expected upstream WebRTC file not found: {p}")

    patch_java(sender_java, "setNitroFrameEncryptorBridge", SENDER_JAVA_METHODS)
    patch_cc(sender_cc, "JNI_RtpSender_SetNitroFrameEncryptorBridge", SENDER_BRIDGE_CPP, SENDER_JNI_METHOD)
    patch_java(receiver_java, "setNitroFrameDecryptorBridge", RECEIVER_JAVA_METHODS)
    patch_cc(receiver_cc, "JNI_RtpReceiver_SetNitroFrameDecryptorBridge", RECEIVER_BRIDGE_CPP, RECEIVER_JNI_METHOD)
    print("Successfully applied nitro-ui-webrtc Android FrameCryptor hooks!")


if __name__ == "__main__":
    main()
