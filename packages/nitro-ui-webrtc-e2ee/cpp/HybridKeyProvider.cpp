#include <NitroWebRTCE2EE/HybridKeyProvider.hpp>

#include <algorithm>
#include <cmath>
#include <stdexcept>

namespace margelo::nitro::webrtce2ee {

namespace {

uint64_t validateKeyIndex(double keyIndex) {
  if (!std::isfinite(keyIndex) || keyIndex < 0.0 || keyIndex > 255.0 ||
      std::floor(keyIndex) != keyIndex) {
    throw std::invalid_argument("keyIndex must be an integer between 0 and 255.");
  }
  return static_cast<uint64_t>(keyIndex);
}

crypto::CipherSuiteId resolveCipherSuite(const std::optional<SFrameCipherSuite>& suite) {
  if (!suite.has_value()) {
    return crypto::CipherSuiteId::AES_256_GCM_SHA512_128;
  }
  switch (*suite) {
    case SFrameCipherSuite::AES_256_GCM_SHA512_128:
      return crypto::CipherSuiteId::AES_256_GCM_SHA512_128;
    case SFrameCipherSuite::AES_128_GCM_SHA256_128:
      return crypto::CipherSuiteId::AES_128_GCM_SHA256_128;
  }
  throw std::invalid_argument("Unsupported SFrame cipherSuite.");
}

size_t validateRatchetWindowSize(const std::optional<double>& window) {
  if (!window.has_value()) {
    return 8;
  }
  const double v = *window;
  if (!std::isfinite(v) || v < 0.0) {
    throw std::invalid_argument("ratchetWindowSize must be a non-negative finite number.");
  }
  if (v >= static_cast<double>(HybridKeyProvider::kMaxRatchetWindowSize)) {
    return HybridKeyProvider::kMaxRatchetWindowSize;
  }
  return static_cast<size_t>(std::floor(v));
}

} // namespace

HybridKeyProvider::HybridKeyProvider(const KeyProviderOptions& options)
    : _ratchetSalt(options.ratchetSalt),
      _ratchetWindowSize(validateRatchetWindowSize(options.ratchetWindowSize)),
      _sharedKeyMode(options.sharedKeyMode.value_or(false)),
      _cipherSuite(resolveCipherSuite(options.cipherSuite)) {}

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
  const uint64_t idx = validateKeyIndex(keyIndex);
  const size_t size = key.size();
  const uint8_t* ptr = key.data();
  if (ptr == nullptr || size < kMinKeyBytes) {
    throw std::invalid_argument("E2EE key material must be at least 16 bytes.");
  }

  const auto keyOwner = resolveParticipantKey(participantId);
  std::lock_guard<std::mutex> lock(_mutex);
  auto& slot = _rings[keyOwner][idx];
  const uint64_t nextGen = slot.current ? (slot.current->generation + 1) : 1;
  auto derived = std::make_shared<crypto::DerivedKeyMaterial>(
      crypto::deriveSFrameMaterial(std::span<const uint8_t>(ptr, size), idx, _cipherSuite, nextGen));
  slot.current = std::move(derived);
  slot.previous.clear();
}

ArrayBuffer HybridKeyProvider::ratchetSharedKey(double keyIndex) {
  return ratchetKey(kSharedParticipantId, keyIndex);
}

ArrayBuffer HybridKeyProvider::ratchetKey(const std::string& participantId, double keyIndex) {
  const uint64_t idx = validateKeyIndex(keyIndex);
  std::lock_guard<std::mutex> lock(_mutex);
  const auto keyOwner = resolveParticipantKey(participantId);
  auto ringIt = _rings.find(keyOwner);
  if (ringIt == _rings.end()) {
    throw std::runtime_error("No E2EE key ring found for participant.");
  }
  auto keyIt = ringIt->second.find(idx);
  if (keyIt == ringIt->second.end() || !keyIt->second.current) {
    throw std::runtime_error("No E2EE key found at requested keyIndex.");
  }

  auto& slot = keyIt->second;
  auto nextRaw = crypto::ratchetRawKey(slot.current->rawKey, _ratchetSalt, _cipherSuite);
  const uint64_t nextGen = slot.current->generation + 1;
  auto nextDerived = std::make_shared<crypto::DerivedKeyMaterial>(
      crypto::deriveSFrameMaterial(nextRaw, idx, _cipherSuite, nextGen));

  slot.previous.insert(slot.previous.begin(), slot.current);
  if (slot.previous.size() > kMaxPreviousEpochs) {
    slot.previous.resize(kMaxPreviousEpochs);
  }
  slot.current = std::move(nextDerived);
  return ArrayBuffer::move(std::move(nextRaw));
}

std::optional<ArrayBuffer> HybridKeyProvider::exportKey(
    const std::string& participantId,
    double keyIndex) {
  const uint64_t idx = validateKeyIndex(keyIndex);
  std::lock_guard<std::mutex> lock(_mutex);
  auto ringIt = _rings.find(resolveParticipantKey(participantId));
  if (ringIt == _rings.end()) return std::nullopt;
  auto keyIt = ringIt->second.find(idx);
  if (keyIt == ringIt->second.end() || !keyIt->second.current) return std::nullopt;
  return ArrayBuffer::copy(keyIt->second.current->rawKey);
}

bool HybridKeyProvider::hasKey(const std::string& participantId, double keyIndex) {
  const uint64_t idx = validateKeyIndex(keyIndex);
  std::lock_guard<std::mutex> lock(_mutex);
  auto ringIt = _rings.find(resolveParticipantKey(participantId));
  if (ringIt == _rings.end()) return false;
  auto keyIt = ringIt->second.find(idx);
  return keyIt != ringIt->second.end() && static_cast<bool>(keyIt->second.current);
}

void HybridKeyProvider::clearKeys() {
  std::lock_guard<std::mutex> lock(_mutex);
  _rings.clear();
}

std::shared_ptr<const crypto::DerivedKeyMaterial> HybridKeyProvider::getDerivedKey(
    const std::string& participantId,
    uint64_t keyIndex) const {
  std::lock_guard<std::mutex> lock(_mutex);
  auto ringIt = _rings.find(resolveParticipantKey(participantId));
  if (ringIt == _rings.end()) return nullptr;
  auto keyIt = ringIt->second.find(keyIndex);
  if (keyIt == ringIt->second.end()) return nullptr;
  return keyIt->second.current;
}

HybridKeyProvider::KeyEpochSnapshot HybridKeyProvider::getKeyEpochSnapshot(
    const std::string& participantId,
    uint64_t keyIndex) const {
  std::lock_guard<std::mutex> lock(_mutex);
  auto ringIt = _rings.find(resolveParticipantKey(participantId));
  if (ringIt == _rings.end()) return {};
  auto keyIt = ringIt->second.find(keyIndex);
  if (keyIt == ringIt->second.end() || !keyIt->second.current) return {};
  return KeyEpochSnapshot{keyIt->second.current, keyIt->second.previous};
}

bool HybridKeyProvider::commitRatchetedKey(
    const std::string& participantId,
    uint64_t keyIndex,
    uint64_t expectedBaseGeneration,
    std::shared_ptr<const crypto::DerivedKeyMaterial> nextMaterial) {
  if (!nextMaterial) {
    return false;
  }
  std::lock_guard<std::mutex> lock(_mutex);
  auto ringIt = _rings.find(resolveParticipantKey(participantId));
  if (ringIt == _rings.end()) return false;
  auto keyIt = ringIt->second.find(keyIndex);
  if (keyIt == ringIt->second.end() || !keyIt->second.current) return false;

  auto& slot = keyIt->second;
  // Reject backwards or duplicate commits from slower concurrent media tracks.
  if (slot.current->generation >= nextMaterial->generation) {
    return false;
  }
  if (slot.current->generation != expectedBaseGeneration &&
      nextMaterial->generation <= slot.current->generation) {
    return false;
  }

  slot.previous.insert(slot.previous.begin(), slot.current);
  if (slot.previous.size() > kMaxPreviousEpochs) {
    slot.previous.resize(kMaxPreviousEpochs);
  }
  slot.current = std::move(nextMaterial);
  return true;
}

} // namespace margelo::nitro::webrtce2ee
