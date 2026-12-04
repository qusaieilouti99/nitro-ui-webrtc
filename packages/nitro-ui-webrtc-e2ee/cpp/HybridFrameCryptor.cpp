#include <NitroWebRTCE2EE/HybridFrameCryptor.hpp>

#include <stdexcept>

namespace margelo::nitro::webrtce2ee {

HybridFrameCryptor::HybridFrameCryptor(
    const std::string& participantId,
    const std::shared_ptr<HybridKeyProviderSpec>& keyProvider)
    : _participantId(participantId),
      _keyProvider(std::dynamic_pointer_cast<HybridKeyProvider>(keyProvider)) {
  if (!_keyProvider) {
    throw std::invalid_argument("FrameCryptor requires a valid KeyProvider instance.");
  }
}

std::string HybridFrameCryptor::getParticipantId() {
  return _participantId;
}

bool HybridFrameCryptor::getEnabled() {
  return _enabled.load();
}

void HybridFrameCryptor::setEnabled(bool enabled) {
  _enabled.store(enabled);
}

double HybridFrameCryptor::getKeyIndex() {
  return static_cast<double>(_keyIndex.load());
}

void HybridFrameCryptor::setKeyIndex(double keyIndex) {
  if (keyIndex < 0 || keyIndex > 255) {
    throw std::invalid_argument("keyIndex must be between 0 and 255.");
  }
  _keyIndex.store(static_cast<uint32_t>(keyIndex));
}

ArrayBuffer HybridFrameCryptor::encryptFrame(const ArrayBuffer& plaintext, double frameCounter) {
  const uint8_t* ptr = plaintext.data();
  const size_t size = plaintext.size();
  if (!_enabled.load()) {
    return ArrayBuffer::copy(ptr, size);
  }
  const uint32_t idx = _keyIndex.load();
  auto material = _keyProvider->getDerivedKey(_participantId, idx);
  if (!material) {
    throw std::runtime_error("No E2EE key set for participant '" + _participantId + "'.");
  }
  const uint64_t ctr = static_cast<uint64_t>(frameCounter < 0 ? 0 : frameCounter);
  auto packet = crypto::sframeEncrypt(
      *material,
      idx,
      ctr,
      std::span<const uint8_t>(ptr, size));
  _encryptedFrames.fetch_add(1);
  return ArrayBuffer::move(std::move(packet));
}

ArrayBuffer HybridFrameCryptor::decryptFrame(const ArrayBuffer& ciphertext) {
  const uint8_t* ptr = ciphertext.data();
  const size_t size = ciphertext.size();
  if (!_enabled.load()) {
    return ArrayBuffer::copy(ptr, size);
  }
  const std::span<const uint8_t> packet(ptr, size);
  crypto::SFrameHeader header{};
  if (!crypto::parseSFrameHeader(packet, header)) {
    _decryptionFailures.fetch_add(1);
    throw std::runtime_error("Invalid SFrame header.");
  }

  auto material = _keyProvider->getDerivedKey(_participantId, header.keyId);
  if (!material) {
    _decryptionFailures.fetch_add(1);
    throw std::runtime_error("No E2EE key available for SFrame keyId.");
  }

  std::vector<uint8_t> outPlaintext;
  if (crypto::sframeDecrypt(*material, header, packet, outPlaintext)) {
    _decryptedFrames.fetch_add(1);
    return ArrayBuffer::move(std::move(outPlaintext));
  }

  // Forward-ratchet window fallback: handles seamless key rotation across peers.
  const size_t maxSteps = _keyProvider->ratchetWindowSize();
  auto candidate = *material;
  for (size_t step = 1; step <= maxSteps; ++step) {
    auto nextRaw = crypto::ratchetRawKey(candidate.rawKey, _keyProvider->ratchetSalt());
    candidate = crypto::deriveSFrameMaterial(nextRaw, _keyProvider->ratchetSalt());
    if (crypto::sframeDecrypt(candidate, header, packet, outPlaintext)) {
      _keyProvider->commitRatchetedKey(_participantId, header.keyId, candidate);
      _keyRatchets.fetch_add(step);
      _decryptedFrames.fetch_add(1);
      return ArrayBuffer::move(std::move(outPlaintext));
    }
  }

  _decryptionFailures.fetch_add(1);
  throw std::runtime_error("SFrame AES-256-GCM authentication failed (tampered frame or wrong key).");
}

int64_t HybridFrameCryptor::getNativeEncryptorHandle() {
  return reinterpret_cast<int64_t>(this);
}

int64_t HybridFrameCryptor::getNativeDecryptorHandle() {
  return reinterpret_cast<int64_t>(this);
}

FrameCryptorStats HybridFrameCryptor::getStats() {
  return FrameCryptorStats(
      static_cast<double>(_encryptedFrames.load()),
      static_cast<double>(_decryptedFrames.load()),
      static_cast<double>(_decryptionFailures.load()),
      static_cast<double>(_keyRatchets.load()));
}

void HybridFrameCryptor::resetStats() {
  _encryptedFrames.store(0);
  _decryptedFrames.store(0);
  _decryptionFailures.store(0);
  _keyRatchets.store(0);
}

} // namespace margelo::nitro::webrtce2ee
