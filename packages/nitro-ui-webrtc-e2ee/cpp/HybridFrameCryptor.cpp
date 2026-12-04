#include <NitroWebRTCE2EE/HybridFrameCryptor.hpp>

#include <cstring>
#include <stdexcept>

namespace margelo::nitro::webrtce2ee {

namespace {

int bridgeEncryptThunk(
    void* context,
    int /*mediaType*/,
    uint32_t /*ssrc*/,
    const uint8_t* inData,
    size_t inSize,
    uint8_t* outData,
    size_t outCapacity,
    size_t* outWritten) {
  auto* self = static_cast<HybridFrameCryptor*>(context);
  if (!self) return -1;
  return self->encryptRawPacket(inData, inSize, outData, outCapacity, outWritten);
}

int bridgeDecryptThunk(
    void* context,
    int /*mediaType*/,
    uint32_t /*ssrc*/,
    const uint8_t* inData,
    size_t inSize,
    uint8_t* outData,
    size_t outCapacity,
    size_t* outWritten) {
  auto* self = static_cast<HybridFrameCryptor*>(context);
  if (!self) return -1;
  return self->decryptRawPacket(inData, inSize, outData, outCapacity, outWritten);
}

size_t bridgeMaxCiphertextThunk(void* /*context*/, size_t plaintextSize) {
  // Max SFrame header (17 bytes) + 16-byte AES-256-GCM tag + safety margin.
  return plaintextSize + 48;
}

size_t bridgeMaxPlaintextThunk(void* /*context*/, size_t ciphertextSize) {
  return ciphertextSize;
}

} // namespace

HybridFrameCryptor::HybridFrameCryptor(
    const std::string& participantId,
    const std::shared_ptr<HybridKeyProviderSpec>& keyProvider)
    : _participantId(participantId),
      _keyProvider(std::dynamic_pointer_cast<HybridKeyProvider>(keyProvider)) {
  if (!_keyProvider) {
    throw std::invalid_argument("FrameCryptor requires a valid KeyProvider instance.");
  }
  _bridge.magic = NITRO_FRAME_CRYPTOR_BRIDGE_MAGIC;
  _bridge.version = NITRO_FRAME_CRYPTOR_BRIDGE_VERSION;
  _bridge.context = this;
  _bridge.encrypt = &bridgeEncryptThunk;
  _bridge.decrypt = &bridgeDecryptThunk;
  _bridge.maxCiphertextByteSize = &bridgeMaxCiphertextThunk;
  _bridge.maxPlaintextByteSize = &bridgeMaxPlaintextThunk;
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

int HybridFrameCryptor::encryptRawPacket(
    const uint8_t* inData,
    size_t inSize,
    uint8_t* outData,
    size_t outCapacity,
    size_t* outWritten) {
  if (!inData || !outData || !outWritten) return -1;
  if (!_enabled.load()) {
    if (inSize > outCapacity) return -2;
    std::memcpy(outData, inData, inSize);
    *outWritten = inSize;
    return 0;
  }
  const uint32_t idx = _keyIndex.load();
  auto material = _keyProvider->getDerivedKey(_participantId, idx);
  if (!material) return -3;

  const uint64_t ctr = _mediaFrameCounter.fetch_add(1);
  auto packet = crypto::sframeEncrypt(
      *material,
      idx,
      ctr,
      std::span<const uint8_t>(inData, inSize));
  if (packet.size() > outCapacity) return -4;
  std::memcpy(outData, packet.data(), packet.size());
  *outWritten = packet.size();
  _encryptedFrames.fetch_add(1);
  return 0;
}

int HybridFrameCryptor::decryptRawPacket(
    const uint8_t* inData,
    size_t inSize,
    uint8_t* outData,
    size_t outCapacity,
    size_t* outWritten) {
  if (!inData || !outData || !outWritten) return -1;
  if (!_enabled.load()) {
    if (inSize > outCapacity) return -2;
    std::memcpy(outData, inData, inSize);
    *outWritten = inSize;
    return 0;
  }
  const std::span<const uint8_t> packet(inData, inSize);
  crypto::SFrameHeader header{};
  if (!crypto::parseSFrameHeader(packet, header)) {
    _decryptionFailures.fetch_add(1);
    return -3;
  }

  auto material = _keyProvider->getDerivedKey(_participantId, header.keyId);
  if (!material) {
    _decryptionFailures.fetch_add(1);
    return -4;
  }

  std::vector<uint8_t> outPlaintext;
  if (crypto::sframeDecrypt(*material, header, packet, outPlaintext)) {
    if (outPlaintext.size() > outCapacity) return -5;
    std::memcpy(outData, outPlaintext.data(), outPlaintext.size());
    *outWritten = outPlaintext.size();
    _decryptedFrames.fetch_add(1);
    return 0;
  }

  const size_t maxSteps = _keyProvider->ratchetWindowSize();
  auto candidate = *material;
  for (size_t step = 1; step <= maxSteps; ++step) {
    auto nextRaw = crypto::ratchetRawKey(candidate.rawKey, _keyProvider->ratchetSalt());
    candidate = crypto::deriveSFrameMaterial(nextRaw, _keyProvider->ratchetSalt());
    if (crypto::sframeDecrypt(candidate, header, packet, outPlaintext)) {
      _keyProvider->commitRatchetedKey(_participantId, header.keyId, candidate);
      _keyRatchets.fetch_add(step);
      if (outPlaintext.size() > outCapacity) return -5;
      std::memcpy(outData, outPlaintext.data(), outPlaintext.size());
      *outWritten = outPlaintext.size();
      _decryptedFrames.fetch_add(1);
      return 0;
    }
  }

  _decryptionFailures.fetch_add(1);
  return -6;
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
  // Never reuse an AES-256-GCM nonce on the same FrameCryptor instance even if a caller
  // mixes manual encryptFrame() calls with native RTP encryptRawPacket() calls.
  uint64_t requested = static_cast<uint64_t>(frameCounter < 0 ? 0 : frameCounter);
  uint64_t ctr = _mediaFrameCounter.load();
  while (true) {
    uint64_t next = (requested > ctr ? requested : ctr + 1);
    if (_mediaFrameCounter.compare_exchange_weak(ctr, next)) {
      ctr = next;
      break;
    }
  }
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
  return reinterpret_cast<int64_t>(&_bridge);
}

int64_t HybridFrameCryptor::getNativeDecryptorHandle() {
  return reinterpret_cast<int64_t>(&_bridge);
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
