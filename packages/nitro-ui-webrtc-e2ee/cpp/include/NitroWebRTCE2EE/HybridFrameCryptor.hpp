#pragma once

#include <NitroWebRTCE2EE/HybridFrameCryptorSpec.hpp>
#include <NitroWebRTCE2EE/HybridKeyProvider.hpp>
#include <NitroWebRTCE2EE/NitroFrameCryptorBridge.h>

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
  ~HybridFrameCryptor() override = default;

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
      size_t aadSize = 0);

private:
  std::shared_ptr<CryptorCore> _core;
};

} // namespace margelo::nitro::webrtce2ee
