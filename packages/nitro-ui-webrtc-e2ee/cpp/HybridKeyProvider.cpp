#include <NitroWebRTCE2EE/HybridKeyProvider.hpp>

#include <stdexcept>

namespace margelo::nitro::webrtce2ee {

namespace {
uint32_t validateKeyIndex(double keyIndex) {
  if (keyIndex < 0 || keyIndex > 255) {
    throw std::invalid_argument("keyIndex must be between 0 and 255.");
  }
  return static_cast<uint32_t>(keyIndex);
}
} // namespace

HybridKeyProvider::HybridKeyProvider(const KeyProviderOptions& options)
    : _ratchetSalt(options.ratchetSalt),
      _ratchetWindowSize(options.ratchetWindowSize ? static_cast<size_t>(*options.ratchetWindowSize) : 8),
      _sharedKeyMode(options.sharedKeyMode.value_or(false)) {}

std::string HybridKeyProvider::resolveParticipantKey(const std::string& participantId) const {
  return _sharedKeyMode ? std::string(kSharedParticipantId) : participantId;
}

void HybridKeyProvider::setSharedKey(const ArrayBuffer& key, double keyIndex) {
  setKey(kSharedParticipantId, key, keyIndex);
}

void HybridKeyProvider::setKey(
    const std::string& participantId,
    const ArrayBuffer& key,
    double keyIndex) {
  const uint32_t idx = validateKeyIndex(keyIndex);
  const size_t size = key.size();
  const uint8_t* ptr = key.data();
  if (size == 0 || ptr == nullptr) {
    throw std::invalid_argument("E2EE key material must be non-empty.");
  }
  auto derived = crypto::deriveSFrameMaterial(std::span<const uint8_t>(ptr, size), _ratchetSalt);
  std::lock_guard<std::mutex> lock(_mutex);
  _rings[resolveParticipantKey(participantId)][idx] = std::move(derived);
}

ArrayBuffer HybridKeyProvider::ratchetSharedKey(double keyIndex) {
  return ratchetKey(kSharedParticipantId, keyIndex);
}

ArrayBuffer HybridKeyProvider::ratchetKey(const std::string& participantId, double keyIndex) {
  const uint32_t idx = validateKeyIndex(keyIndex);
  std::lock_guard<std::mutex> lock(_mutex);
  const auto keyOwner = resolveParticipantKey(participantId);
  auto ringIt = _rings.find(keyOwner);
  if (ringIt == _rings.end()) {
    throw std::runtime_error("No E2EE key ring found for participant.");
  }
  auto keyIt = ringIt->second.find(idx);
  if (keyIt == ringIt->second.end()) {
    throw std::runtime_error("No E2EE key found at requested keyIndex.");
  }
  auto nextRaw = crypto::ratchetRawKey(keyIt->second.rawKey, _ratchetSalt);
  auto nextDerived = crypto::deriveSFrameMaterial(nextRaw, _ratchetSalt);
  keyIt->second = nextDerived;
  return ArrayBuffer::move(std::move(nextRaw));
}

std::optional<ArrayBuffer> HybridKeyProvider::exportKey(
    const std::string& participantId,
    double keyIndex) {
  const uint32_t idx = validateKeyIndex(keyIndex);
  std::lock_guard<std::mutex> lock(_mutex);
  auto ringIt = _rings.find(resolveParticipantKey(participantId));
  if (ringIt == _rings.end()) return std::nullopt;
  auto keyIt = ringIt->second.find(idx);
  if (keyIt == ringIt->second.end()) return std::nullopt;
  return ArrayBuffer::copy(keyIt->second.rawKey);
}

bool HybridKeyProvider::hasKey(const std::string& participantId, double keyIndex) {
  const uint32_t idx = validateKeyIndex(keyIndex);
  std::lock_guard<std::mutex> lock(_mutex);
  auto ringIt = _rings.find(resolveParticipantKey(participantId));
  if (ringIt == _rings.end()) return false;
  return ringIt->second.contains(idx);
}

void HybridKeyProvider::clearKeys() {
  std::lock_guard<std::mutex> lock(_mutex);
  _rings.clear();
}

std::optional<crypto::DerivedKeyMaterial> HybridKeyProvider::getDerivedKey(
    const std::string& participantId,
    uint32_t keyIndex) const {
  std::lock_guard<std::mutex> lock(_mutex);
  auto ringIt = _rings.find(resolveParticipantKey(participantId));
  if (ringIt == _rings.end()) return std::nullopt;
  auto keyIt = ringIt->second.find(keyIndex);
  if (keyIt == ringIt->second.end()) return std::nullopt;
  return keyIt->second;
}

bool HybridKeyProvider::commitRatchetedKey(
    const std::string& participantId,
    uint32_t keyIndex,
    const crypto::DerivedKeyMaterial& nextMaterial) {
  std::lock_guard<std::mutex> lock(_mutex);
  _rings[resolveParticipantKey(participantId)][keyIndex] = nextMaterial;
  return true;
}

} // namespace margelo::nitro::webrtce2ee
