#pragma once

#include <NitroWebRTCE2EE/HybridKeyProviderSpec.hpp>
#include <NitroWebRTCE2EE/SFrameCrypto.hpp>

#include <cstdint>
#include <deque>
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
  static constexpr size_t kMaxPreviousEpochs = 4;
  static constexpr uint64_t kMaxSafeKeyIndex = (1ULL << 53) - 1ULL;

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
  std::optional<ArrayBuffer> exportSharedKey(const std::optional<double>& keyIndex) override;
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
   * Atomically commits a ratcheted epoch chain `[baseGen+1, ..., targetGen]` only if the slot
   * has not already advanced past `targetGen` (prevents concurrent multi-track backwards
   * regression) and retains up to `kMaxPreviousEpochs` intermediate/prior epochs (newest first).
   * Returns the number of epochs actually advanced (0 if commit was skipped).
   */
  uint64_t commitRatchetedKey(
      const std::string& participantId,
      uint64_t keyIndex,
      uint64_t expectedBaseGeneration,
      const std::vector<std::shared_ptr<const crypto::DerivedKeyMaterial>>& ratchetedChain);

  const std::string& ratchetSalt() const { return _ratchetSalt; }
  size_t ratchetWindowSize() const { return _ratchetWindowSize; }
  crypto::CipherSuiteId cipherSuite() const { return _cipherSuite; }

private:
  struct KeySlot {
    std::shared_ptr<const crypto::DerivedKeyMaterial> current;
    std::deque<std::shared_ptr<const crypto::DerivedKeyMaterial>> previous;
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
