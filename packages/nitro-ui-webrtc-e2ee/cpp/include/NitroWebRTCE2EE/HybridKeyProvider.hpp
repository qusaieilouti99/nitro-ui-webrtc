#pragma once

#include <NitroWebRTCE2EE/HybridKeyProviderSpec.hpp>
#include <NitroWebRTCE2EE/SFrameCrypto.hpp>

#include <cstdint>
#include <memory>
#include <mutex>
#include <optional>
#include <string>
#include <unordered_map>
#include <vector>

namespace margelo::nitro::webrtce2ee {

class HybridKeyProvider final : public HybridKeyProviderSpec {
public:
  static constexpr const char* kSharedParticipantId = "__shared__";
  static constexpr size_t kMinKeyBytes = 16;
  static constexpr size_t kMaxRatchetWindowSize = 64;
  static constexpr size_t kMaxPreviousEpochs = 2;

  struct KeyEpochSnapshot {
    std::shared_ptr<const crypto::DerivedKeyMaterial> current;
    /** Up to `kMaxPreviousEpochs` prior epochs (newest first) for in-flight packet grace window. */
    std::vector<std::shared_ptr<const crypto::DerivedKeyMaterial>> previous;
  };

  explicit HybridKeyProvider(const KeyProviderOptions& options);

  void setSharedKey(const ArrayBuffer& key, double keyIndex) override;
  void setKey(const std::string& participantId, const ArrayBuffer& key, double keyIndex) override;
  ArrayBuffer ratchetSharedKey(double keyIndex) override;
  ArrayBuffer ratchetKey(const std::string& participantId, double keyIndex) override;
  std::optional<ArrayBuffer> exportKey(const std::string& participantId, double keyIndex) override;
  bool hasKey(const std::string& participantId, double keyIndex) override;
  void clearKeys() override;

  // Internal C++ API consumed directly by HybridFrameCryptor (zero copy, zero JS/JNI/ObjC overhead).
  std::shared_ptr<const crypto::DerivedKeyMaterial> getDerivedKey(
      const std::string& participantId,
      uint64_t keyIndex) const;

  KeyEpochSnapshot getKeyEpochSnapshot(
      const std::string& participantId,
      uint64_t keyIndex) const;

  /**
   * Atomically commits a ratcheted key only if the slot has not already advanced past
   * `nextMaterial->generation` (prevents concurrent multi-track backwards regression).
   */
  bool commitRatchetedKey(
      const std::string& participantId,
      uint64_t keyIndex,
      uint64_t expectedBaseGeneration,
      std::shared_ptr<const crypto::DerivedKeyMaterial> nextMaterial);

  const std::string& ratchetSalt() const { return _ratchetSalt; }
  size_t ratchetWindowSize() const { return _ratchetWindowSize; }
  crypto::CipherSuiteId cipherSuite() const { return _cipherSuite; }

private:
  struct KeySlot {
    std::shared_ptr<const crypto::DerivedKeyMaterial> current;
    std::vector<std::shared_ptr<const crypto::DerivedKeyMaterial>> previous;
  };

  std::string resolveParticipantKey(const std::string& participantId) const;

  const std::string _ratchetSalt;
  const size_t _ratchetWindowSize;
  const bool _sharedKeyMode;
  const crypto::CipherSuiteId _cipherSuite;
  mutable std::mutex _mutex;
  std::unordered_map<std::string, std::unordered_map<uint64_t, KeySlot>> _rings;
};

} // namespace margelo::nitro::webrtce2ee
