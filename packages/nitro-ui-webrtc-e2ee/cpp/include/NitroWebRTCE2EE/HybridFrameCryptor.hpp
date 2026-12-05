#pragma once

#include <NitroWebRTCE2EE/HybridFrameCryptorSpec.hpp>
#include <NitroWebRTCE2EE/HybridKeyProvider.hpp>
#include <NitroWebRTCE2EE/NitroFrameCryptorBridge.h>
#include <NitroWebRTCSPI/NitroWebRTCSPI.h>

#include <cstddef>
#include <cstdint>
#include <memory>
#include <string>

namespace margelo::nitro::webrtce2ee {

class HybridFrameCryptor final : public HybridFrameCryptorSpec {
public:
  struct CryptorCore;

  HybridFrameCryptor(
      const std::string& participantId,
      const std::shared_ptr<HybridKeyProviderSpec>& keyProvider);
  ~HybridFrameCryptor() override;

  std::string getParticipantId() override;
  bool getEnabled() override;
  void setEnabled(bool enabled) override;
  double getKeyIndex() override;
  void setKeyIndex(double keyIndex) override;

  ArrayBuffer encryptFrame(const ArrayBuffer& plaintext, double frameCounter) override;
  ArrayBuffer decryptFrame(const ArrayBuffer& ciphertext) override;
  Promise<ArrayBuffer> encryptFrameAsync(const ArrayBuffer& plaintext, double frameCounter) override;
  Promise<ArrayBuffer> decryptFrameAsync(const ArrayBuffer& ciphertext) override;
  int64_t getNativeEncryptorHandle() override;
  int64_t getNativeDecryptorHandle() override;
  int64_t getNativeEncryptorTransformerHandle() override;
  int64_t getNativeDecryptorTransformerHandle() override;
  FrameCryptorStats getStats() override;
  void resetStats() override;

  // Native RTP media-packet callbacks invoked off the UI thread by Chromium's media worker.
  int encryptRawPacket(
      int mediaType,
      const uint8_t* inData,
      size_t inSize,
      uint8_t* outData,
      size_t outCapacity,
      size_t* outWritten,
      const uint8_t* aad = nullptr,
      size_t aadSize = 0);

  int decryptRawPacket(
      int mediaType,
      const uint8_t* inData,
      size_t inSize,
      uint8_t* outData,
      size_t outCapacity,
      size_t* outWritten,
      const uint8_t* aad = nullptr,
      size_t aadSize = 0,
      uint32_t ssrc = 0);

  /**
   * Returns the ABI-stable v1 `NitroEncodedFrameTransformerBridge` (magic `0x4E575431`)
   * for Chromium M159+ `webrtc::FrameTransformerInterface` outbound encryption.
   * Callers retaining this pointer across threads must call `bridge->retain(bridge->context)`
   * and match it with `bridge->release(bridge->context)`.
   */
  const NitroEncodedFrameTransformerBridge* getEncryptorTransformerBridge() const noexcept;

  /**
   * Returns the ABI-stable v1 `NitroEncodedFrameTransformerBridge` (magic `0x4E575431`)
   * for Chromium M159+ `webrtc::FrameTransformerInterface` inbound decryption.
   */
  const NitroEncodedFrameTransformerBridge* getDecryptorTransformerBridge() const noexcept;

private:
  std::shared_ptr<CryptorCore> _core;
};

} // namespace margelo::nitro::webrtce2ee
