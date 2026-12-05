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
 * Version 2 extends Version 1 by appending `retain`, `release`, `encryptV2`, and `decryptV2`
 * while keeping fields 1..7 at identical byte offsets so v2 providers remain 100% backward-
 * compatible with v1 Chromium engine binaries and v2 engines remain compatible with v1 plugins.
 *
 * Media type mapping (consistent across iOS and Android):
 *   0 = AUDIO, 1 = VIDEO, 2 = DATA
 */
#define NITRO_FRAME_CRYPTOR_BRIDGE_MAGIC 0x4E574331u /* 'NWC1' */
#define NITRO_FRAME_CRYPTOR_BRIDGE_VERSION_1 1u
#define NITRO_FRAME_CRYPTOR_BRIDGE_VERSION 2u
#define NITRO_FRAME_CRYPTOR_BRIDGE_VERSION_3 3u

typedef struct NitroFrameCryptorBridge {
  /* --- v1 ABI (fields 1..7, fixed layout) --- */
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

  /* --- v2 ABI (valid only when version >= 2) --- */

  /**
   * Acquires a native strong reference to the bridge & context.
   * Called by Chromium's `NitroBridgeFrame{En,De}cryptor` constructor so `context` and this
   * bridge struct remain valid even if the JS wrapper is garbage-collected mid-call.
   */
  void (*retain)(void* context);

  /**
   * Releases a native strong reference acquired by `retain`.
   * Called by Chromium's `NitroBridgeFrame{En,De}cryptor` destructor after media workers stop.
   */
  void (*release)(void* context);

  /** v2 encrypt callback forwarding Chromium's `additional_data` buffer (may be null/0). */
  int (*encryptV2)(
      void* context,
      int mediaType,
      uint32_t ssrc,
      const uint8_t* aad,
      size_t aadSize,
      const uint8_t* inData,
      size_t inSize,
      uint8_t* outData,
      size_t outCapacity,
      size_t* outWritten);

  /** v2 decrypt callback forwarding Chromium's `csrcs` and `additional_data` (may be null/0). */
  int (*decryptV2)(
      void* context,
      int mediaType,
      uint32_t ssrc,
      const uint32_t* csrcs,
      size_t csrcCount,
      const uint8_t* aad,
      size_t aadSize,
      const uint8_t* inData,
      size_t inSize,
      uint8_t* outData,
      size_t outCapacity,
      size_t* outWritten);
} NitroFrameCryptorBridge;

/**
 * Optional v3 extension keeping v1/v2 `NitroFrameCryptorBridge` ABI byte-identical.
 * Providers setting `base.version >= NITRO_FRAME_CRYPTOR_BRIDGE_VERSION_3` may supply
 * `try_retain` (returning non-zero on success, 0 if tearing down) for atomic retain.
 */
typedef struct NitroFrameCryptorBridgeV3 {
  NitroFrameCryptorBridge base;
  int (*try_retain)(void* context);
} NitroFrameCryptorBridgeV3;

#ifdef __cplusplus
}
#endif
