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
our pure-C `NitroFrameCryptorBridge` pointer (magic 0x4E574331 / 'NWC1', v1 and v2 with
native retain/release ref-counting and AAD/CSRC forwarding) with zero Chromium C++ header
coupling for `nitro-ui-webrtc-e2ee` or custom Signal/MLS plugins.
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
// --- nitro-ui-webrtc ABI-stable FrameCryptor bridge (v1 + v2) ---
namespace {
constexpr uint32_t kNitroFrameCryptorBridgeMagic = 0x4E574331u;  // 'NWC1'

inline int mapNitroMediaType(::webrtc::MediaType media_type) {
  switch (media_type) {
    case ::webrtc::MediaType::AUDIO:
      return 0;
    case ::webrtc::MediaType::VIDEO:
      return 1;
    case ::webrtc::MediaType::DATA:
      return 2;
    default:
      return -1;
  }
}

struct NitroFrameCryptorBridgeC {
  // v1 ABI (fields 1..7)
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

  // v2 ABI (only read when version >= 2)
  void (*retain)(void* ctx);
  void (*release)(void* ctx);
  int (*encrypt_v2)(void* ctx,
                    int media_type,
                    uint32_t ssrc,
                    const uint8_t* aad,
                    size_t aad_size,
                    const uint8_t* in_data,
                    size_t in_size,
                    uint8_t* out_data,
                    size_t out_capacity,
                    size_t* out_written);
  int (*decrypt_v2)(void* ctx,
                    int media_type,
                    uint32_t ssrc,
                    const uint32_t* csrcs,
                    size_t csrc_count,
                    const uint8_t* aad,
                    size_t aad_size,
                    const uint8_t* in_data,
                    size_t in_size,
                    uint8_t* out_data,
                    size_t out_capacity,
                    size_t* out_written);
};
"""

SENDER_BRIDGE_CPP = BRIDGE_COMMON_CPP + r"""
class NitroBridgeFrameEncryptor : public ::webrtc::FrameEncryptorInterface {
 public:
  explicit NitroBridgeFrameEncryptor(const NitroFrameCryptorBridgeC* bridge)
      : bridge_(bridge) {
    if (bridge_ && bridge_->version >= 2 && bridge_->retain) {
      bridge_->retain(bridge_->context);
    }
  }

  ~NitroBridgeFrameEncryptor() override {
    if (bridge_ && bridge_->version >= 2 && bridge_->release) {
      bridge_->release(bridge_->context);
    }
  }

  int Encrypt(::webrtc::MediaType media_type,
              uint32_t ssrc,
              ::webrtc::ArrayView<const uint8_t> additional_data,
              ::webrtc::ArrayView<const uint8_t> frame,
              ::webrtc::ArrayView<uint8_t> encrypted_frame,
              size_t* bytes_written) override {
    if (!bridge_) return -1;
    const int mapped_media = mapNitroMediaType(media_type);
    if (bridge_->version >= 2 && bridge_->encrypt_v2) {
      return bridge_->encrypt_v2(
          bridge_->context,
          mapped_media,
          ssrc,
          additional_data.data(),
          additional_data.size(),
          frame.data(),
          frame.size(),
          encrypted_frame.data(),
          encrypted_frame.size(),
          bytes_written);
    }
    if (!bridge_->encrypt) return -1;
    return bridge_->encrypt(
        bridge_->context,
        mapped_media,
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
    if (!bridge_ || !bridge_->max_ciphertext_byte_size) return frame_size * 3 + 128;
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
      : bridge_(bridge) {
    if (bridge_ && bridge_->version >= 2 && bridge_->retain) {
      bridge_->retain(bridge_->context);
    }
  }

  ~NitroBridgeFrameDecryptor() override {
    if (bridge_ && bridge_->version >= 2 && bridge_->release) {
      bridge_->release(bridge_->context);
    }
  }

  Result Decrypt(::webrtc::MediaType media_type,
                 const std::vector<uint32_t>& csrcs,
                 ::webrtc::ArrayView<const uint8_t> additional_data,
                 ::webrtc::ArrayView<const uint8_t> encrypted_frame,
                 ::webrtc::ArrayView<uint8_t> frame) override {
    if (!bridge_) {
      return Result(Status::kFailedToDecrypt, 0);
    }
    const int mapped_media = mapNitroMediaType(media_type);
    size_t written = 0;
    int rc = -1;
    if (bridge_->version >= 2 && bridge_->decrypt_v2) {
      rc = bridge_->decrypt_v2(
          bridge_->context,
          mapped_media,
          0,
          csrcs.empty() ? nullptr : csrcs.data(),
          csrcs.size(),
          additional_data.data(),
          additional_data.size(),
          encrypted_frame.data(),
          encrypted_frame.size(),
          frame.data(),
          frame.size(),
          &written);
    } else if (bridge_->decrypt) {
      rc = bridge_->decrypt(
          bridge_->context,
          mapped_media,
          0,
          encrypted_frame.data(),
          encrypted_frame.size(),
          frame.data(),
          frame.size(),
          &written);
    }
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
    checkRtpSenderExists();
    nativeSetNitroFrameEncryptorBridge(nativeRtpSender, bridgePointer);
  }

  private static native void nativeSetNitroFrameEncryptorBridge(
      long rtpSender, long bridgePointer);
"""

RECEIVER_JAVA_METHODS = """
  public void setNitroFrameDecryptorBridge(long bridgePointer) {
    checkRtpReceiverExists();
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
  if (!sender) {
    return;
  }
  if (j_bridge_pointer == 0) {
    sender->SetFrameEncryptor(nullptr);
    return;
  }
  uint32_t magic = 0;
  std::memcpy(&magic, reinterpret_cast<const void*>(j_bridge_pointer), sizeof(magic));
  if (magic == kNitroFrameCryptorBridgeMagic) {
    auto* bridge = reinterpret_cast<const NitroFrameCryptorBridgeC*>(j_bridge_pointer);
    if (bridge->version < 1) {
      return;
    }
    sender->SetFrameEncryptor(::webrtc::make_ref_counted<NitroBridgeFrameEncryptor>(bridge));
  } else {
    // Direct webrtc::FrameEncryptorInterface* fallback: caller must pass a valid
    // RefCountInterface-backed instance; scoped_refptr acquires its own AddRef().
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
  if (!receiver) {
    return;
  }
  if (j_bridge_pointer == 0) {
    receiver->SetFrameDecryptor(nullptr);
    return;
  }
  uint32_t magic = 0;
  std::memcpy(&magic, reinterpret_cast<const void*>(j_bridge_pointer), sizeof(magic));
  if (magic == kNitroFrameCryptorBridgeMagic) {
    auto* bridge = reinterpret_cast<const NitroFrameCryptorBridgeC*>(j_bridge_pointer);
    if (bridge->version < 1) {
      return;
    }
    receiver->SetFrameDecryptor(::webrtc::make_ref_counted<NitroBridgeFrameDecryptor>(bridge));
  } else {
    // Direct webrtc::FrameDecryptorInterface* fallback: caller must pass a valid
    // RefCountInterface-backed instance; scoped_refptr acquires its own AddRef().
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
    print("Successfully applied nitro-ui-webrtc Android FrameCryptor v2 hooks!")


if __name__ == "__main__":
    main()
