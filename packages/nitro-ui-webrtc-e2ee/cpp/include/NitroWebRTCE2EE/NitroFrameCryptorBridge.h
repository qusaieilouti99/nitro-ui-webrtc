#pragma once

#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

/**
 * ABI-stable pure-C vtable for plugging ANY native E2EE / SFrame / custom packet cryptor
 * into Chromium's `webrtc::FrameEncryptorInterface` / `FrameDecryptorInterface` without
 * coupling to Chromium's internal C++ headers or ABI.
 *
 * Community plugins can populate this struct and pass its address as an `Int64` to
 * `RtpSender.setNativeFrameEncryptor(ptr)` and `RtpReceiver.setNativeFrameDecryptor(ptr)`.
 */
#define NITRO_FRAME_CRYPTOR_BRIDGE_MAGIC 0x4E574331u /* 'NWC1' */
#define NITRO_FRAME_CRYPTOR_BRIDGE_VERSION 1u

typedef struct NitroFrameCryptorBridge {
  uint32_t magic;
  uint32_t version;
  void* context;

  /** Returns 0 on success and sets `*outWritten`. Non-zero indicates failure. */
  int (*encrypt)(
      void* context,
      int mediaType,
      uint32_t ssrc,
      const uint8_t* inData,
      size_t inSize,
      uint8_t* outData,
      size_t outCapacity,
      size_t* outWritten);

  /** Returns 0 on success and sets `*outWritten`. Non-zero indicates auth/decrypt failure. */
  int (*decrypt)(
      void* context,
      int mediaType,
      uint32_t ssrc,
      const uint8_t* inData,
      size_t inSize,
      uint8_t* outData,
      size_t outCapacity,
      size_t* outWritten);

  size_t (*maxCiphertextByteSize)(void* context, size_t plaintextSize);
  size_t (*maxPlaintextByteSize)(void* context, size_t ciphertextSize);
} NitroFrameCryptorBridge;

#ifdef __cplusplus
}
#endif
