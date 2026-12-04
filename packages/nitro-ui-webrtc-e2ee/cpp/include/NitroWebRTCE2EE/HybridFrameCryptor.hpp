#pragma once

#include <NitroWebRTCE2EE/HybridFrameCryptorSpec.hpp>
#include <NitroWebRTCE2EE/HybridKeyProvider.hpp>

#include <atomic>
#include <cstdint>
#include <memory>
#include <string>

namespace margelo::nitro::webrtce2ee {

class HybridFrameCryptor final : public HybridFrameCryptorSpec {
public:
  HybridFrameCryptor(
      const std::string& participantId,
      const std::shared_ptr<HybridKeyProviderSpec>& keyProvider);

  std::string getParticipantId() override;
  bool getEnabled() override;
  void setEnabled(bool enabled) override;
  double getKeyIndex() override;
  void setKeyIndex(double keyIndex) override;

  ArrayBuffer encryptFrame(const ArrayBuffer& plaintext, double frameCounter) override;
  ArrayBuffer decryptFrame(const ArrayBuffer& ciphertext) override;
  int64_t getNativeEncryptorHandle() override;
  int64_t getNativeDecryptorHandle() override;
  FrameCryptorStats getStats() override;
  void resetStats() override;

private:
  const std::string _participantId;
  std::shared_ptr<HybridKeyProvider> _keyProvider;
  std::atomic<bool> _enabled{true};
  std::atomic<uint32_t> _keyIndex{0};
  std::atomic<uint64_t> _encryptedFrames{0};
  std::atomic<uint64_t> _decryptedFrames{0};
  std::atomic<uint64_t> _decryptionFailures{0};
  std::atomic<uint64_t> _keyRatchets{0};
};

} // namespace margelo::nitro::webrtce2ee
