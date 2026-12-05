#include <NitroWebRTCE2EE/HybridKeyProvider.hpp>

#include <algorithm>
#include <array>
#include <chrono>
#include <cmath>
#include <cstring>
#include <random>
#include <stdexcept>

#if defined(__APPLE__) || defined(__ANDROID__)
#include <stdlib.h>
#elif defined(__linux__)
#include <sys/random.h>
#endif

namespace margelo::nitro::webrtce2ee {

namespace {

uint64_t validateKeyIndex(double keyIndex) {
  if (!std::isfinite(keyIndex) || keyIndex < 0.0 ||
      keyIndex > static_cast<double>(HybridKeyProvider::kMaxSafeKeyIndex) ||
      std::floor(keyIndex) != keyIndex) {
    throw std::invalid_argument(
        "keyIndex must be a safe non-negative integer in [0, 9007199254740991].");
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

void fillCsprngBytes(uint8_t* out, size_t len) noexcept {
  bool ok = false;
#if defined(__APPLE__) || defined(__ANDROID__)
  ::arc4random_buf(out, len);
  ok = true;
#elif defined(__linux__)
  size_t filled = 0;
  ok = true;
  while (filled < len) {
    const ssize_t n = ::getrandom(out + filled, len - filled, 0);
    if (n <= 0) {
      ok = false;
      break;
    }
    filled += static_cast<size_t>(n);
  }
#endif
  if (!ok) {
    try {
      std::random_device rd;
      for (size_t i = 0; i < len; i += sizeof(uint32_t)) {
        const uint32_t v = rd();
        const size_t chunk = std::min(sizeof(uint32_t), len - i);
        std::memcpy(out + i, &v, chunk);
      }
    } catch (...) {
      const uint64_t seed =
          static_cast<uint64_t>(
              std::chrono::steady_clock::now().time_since_epoch().count()) ^
          reinterpret_cast<uintptr_t>(out);
      for (size_t i = 0; i < len; ++i) {
        out[i] = static_cast<uint8_t>((seed >> ((i % 8) * 8)) ^ (i * 0x9Du));
      }
    }
  }
}

uint32_t derivePrefix24(const std::string& participantId, uint32_t attempt) {
  std::array<uint8_t, 16> randBytes{};
  fillCsprngBytes(randBytes.data(), randBytes.size());

  std::vector<uint8_t> seed;
  seed.reserve(participantId.size() + randBytes.size() + sizeof(attempt));
  seed.insert(
      seed.end(),
      reinterpret_cast<const uint8_t*>(participantId.data()),
      reinterpret_cast<const uint8_t*>(participantId.data()) + participantId.size());
  seed.insert(seed.end(), randBytes.begin(), randBytes.end());
  for (int i = 0; i < 4; ++i) {
    seed.push_back(static_cast<uint8_t>((attempt >> (i * 8)) & 0xFF));
  }

  const auto digest = crypto::sha256(seed);
  uint32_t prefix = (static_cast<uint32_t>(digest[0]) << 16) |
                    (static_cast<uint32_t>(digest[1]) << 8) |
                    static_cast<uint32_t>(digest[2]);
  prefix &= 0xFFFFFFu;
  if (prefix == 0) {
    prefix = 1;
  }
  return prefix;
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
  // Allocate a fresh CSPRNG 24-bit counter prefix (deduplicated within this provider across
  // `clearKeys()` reloads) so rejoin, relaunch, or reloading an unchanged key avoids
  // restarting from frame 0 (cross-process collision risk follows the 24-bit birthday bound).
  const uint32_t prefix24 = allocateSessionPrefix24Locked(keyOwner);
  const uint64_t counterBase = static_cast<uint64_t>(prefix24) << 29;
  slot.counterBase = counterBase;
  slot.counterMax = counterBase | kCounterSubspaceMask;
  slot.counter = std::make_shared<std::atomic<uint64_t>>(counterBase);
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

  slot.previous.push_front(slot.current);
  while (slot.previous.size() > kMaxPreviousEpochs) {
    slot.previous.pop_back();
  }
  slot.current = std::move(nextDerived);
  return ArrayBuffer::move(std::move(nextRaw));
}

std::optional<ArrayBuffer> HybridKeyProvider::exportSharedKey(
    const std::optional<double>& keyIndex) {
  return exportKey(kSharedParticipantId, keyIndex.value_or(0.0));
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

HybridKeyProvider::DerivedKeyWithCounter HybridKeyProvider::getDerivedKeyWithCounter(
    const std::string& participantId,
    uint64_t keyIndex) const {
  std::lock_guard<std::mutex> lock(_mutex);
  auto ringIt = _rings.find(resolveParticipantKey(participantId));
  if (ringIt == _rings.end()) return {};
  auto keyIt = ringIt->second.find(keyIndex);
  if (keyIt == ringIt->second.end() || !keyIt->second.current) return {};
  return DerivedKeyWithCounter{
      keyIt->second.current,
      keyIt->second.counter,
      keyIt->second.counterBase,
      keyIt->second.counterMax};
}

uint32_t HybridKeyProvider::allocateSessionPrefix24Locked(const std::string& participantId) {
  constexpr size_t kMaxTrackedLocalPrefixes = 4096;
  if (_usedSharedPrefixes.size() >= kMaxTrackedLocalPrefixes) {
    _usedSharedPrefixes.clear();
  }
  for (uint32_t attempt = 0; attempt < 16; ++attempt) {
    const uint32_t prefix = derivePrefix24(participantId, attempt);
    if (_usedSharedPrefixes.insert(prefix).second) {
      return prefix;
    }
  }
  return derivePrefix24(participantId, 0xFFFFu);
}

uint32_t HybridKeyProvider::allocateSharedSessionPrefix24(const std::string& participantId) {
  std::lock_guard<std::mutex> lock(_mutex);
  return allocateSessionPrefix24Locked(participantId);
}

HybridKeyProvider::KeyEpochSnapshot HybridKeyProvider::getKeyEpochSnapshot(
    const std::string& participantId,
    uint64_t keyIndex) const {
  std::lock_guard<std::mutex> lock(_mutex);
  auto ringIt = _rings.find(resolveParticipantKey(participantId));
  if (ringIt == _rings.end()) return {};
  auto keyIt = ringIt->second.find(keyIndex);
  if (keyIt == ringIt->second.end() || !keyIt->second.current) return {};
  return KeyEpochSnapshot{
      keyIt->second.current,
      std::vector<std::shared_ptr<const crypto::DerivedKeyMaterial>>(
          keyIt->second.previous.begin(), keyIt->second.previous.end())};
}

uint64_t HybridKeyProvider::commitRatchetedKey(
    const std::string& participantId,
    uint64_t keyIndex,
    uint64_t expectedBaseGeneration,
    const std::vector<std::shared_ptr<const crypto::DerivedKeyMaterial>>& ratchetedChain) {
  if (ratchetedChain.empty() || !ratchetedChain.back()) {
    return 0;
  }
  const auto& target = ratchetedChain.back();

  std::lock_guard<std::mutex> lock(_mutex);
  auto ringIt = _rings.find(resolveParticipantKey(participantId));
  if (ringIt == _rings.end()) return 0;
  auto keyIt = ringIt->second.find(keyIndex);
  if (keyIt == ringIt->second.end() || !keyIt->second.current) return 0;

  auto& slot = keyIt->second;
  const uint64_t currentGen = slot.current->generation;
  // Reject backwards, stale, or duplicate commits from slower concurrent media tracks.
  if (currentGen >= target->generation || currentGen < expectedBaseGeneration) {
    return 0;
  }
  // If another track already advanced this slot, ensure it is on the same ratchet chain
  // rather than an unrelated key installed via `setKey()`.
  if (currentGen > expectedBaseGeneration) {
    const uint64_t offset = currentGen - expectedBaseGeneration - 1;
    if (offset >= ratchetedChain.size() || !ratchetedChain[offset] ||
        !crypto::constTimeEqual(slot.current->rawKey, ratchetedChain[offset]->rawKey)) {
      return 0;
    }
  }

  // Retain the previous current epoch plus any skipped intermediate epochs (newest first)
  // so in-flight frames from epochs between `currentGen` and `target->generation` still decrypt.
  slot.previous.push_front(slot.current);
  for (size_t i = 0; i + 1 < ratchetedChain.size(); ++i) {
    const auto& stepMat = ratchetedChain[i];
    if (stepMat && stepMat->generation > currentGen && stepMat->generation < target->generation) {
      slot.previous.push_front(stepMat);
    }
  }
  while (slot.previous.size() > kMaxPreviousEpochs) {
    slot.previous.pop_back();
  }
  slot.current = target;
  return target->generation - currentGen;
}

} // namespace margelo::nitro::webrtce2ee
