#pragma once

#include <NitroWebRTCE2EE/HybridKeyProviderSpec.hpp>
#include <NitroWebRTCE2EE/SFrameCrypto.hpp>

#include <cstdint>
#include <mutex>
#include <optional>
#include <string>
#include <unordered_map>

namespace margelo::nitro::webrtce2ee {

class HybridKeyProvider final : public HybridKeyProviderSpec {
public:
  static constexpr const char* kSharedParticipantId = "__shared__";

  explicit HybridKeyProvider(const KeyProviderOptions& options);

  void setSharedKey(const ArrayBuffer& key, double keyIndex) override;
  void setKey(const std::string& participantId, const ArrayBuffer& key, double keyIndex) override;
  ArrayBuffer ratchetSharedKey(double keyIndex) override;
  ArrayBuffer ratchetKey(const std::string& participantId, double keyIndex) override;
  std::optional<ArrayBuffer> exportKey(const std::string& participantId, double keyIndex) override;
  bool hasKey(const std::string& participantId, double keyIndex) override;
  void clearKeys() override;

  // Internal C++ API consumed directly by HybridFrameCryptor (zero JS/JNI/ObjC overhead).
  std::optional<crypto::DerivedKeyMaterial> getDerivedKey(
      const std::string& participantId,
      uint32_t keyIndex) const;
  bool commitRatchetedKey(
      const std::string& participantId,
      uint32_t keyIndex,
      const crypto::DerivedKeyMaterial& nextMaterial);
  const std::string& ratchetSalt() const { return _ratchetSalt; }
  size_t ratchetWindowSize() const { return _ratchetWindowSize; }

private:
  std::string resolveParticipantKey(const std::string& participantId) const;

  const std::string _ratchetSalt;
  const size_t _ratchetWindowSize;
  const bool _sharedKeyMode;
  mutable std::mutex _mutex;
  std::unordered_map<std::string, std::unordered_map<uint32_t, crypto::DerivedKeyMaterial>> _rings;
};

} // namespace margelo::nitro::webrtce2ee
