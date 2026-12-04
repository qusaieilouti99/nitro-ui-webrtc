#include <NitroWebRTCE2EE/HybridFrameCryptor.hpp>

#include <cstring>
#include <stdexcept>
#include <vector>

namespace margelo::nitro::webrtce2ee {

namespace {

constexpr int kMediaTypeVideo = 1;
constexpr uint8_t kEncryptedNalMarker = 0xEE;

bool isAnnexB(const uint8_t* data, size_t size) {
  if (size >= 4 && data[0] == 0x00 && data[1] == 0x00 && data[2] == 0x00 && data[3] == 0x01) {
    return true;
  }
  if (size >= 3 && data[0] == 0x00 && data[1] == 0x00 && data[2] == 0x01) {
    return true;
  }
  return false;
}

// Extracts leading H.264 non-VCL parameter-set NAL units (SPS=7, PPS=8, SEI=6, AUD=9) so
// Chromium's H264SpsPpsTracker caches codec parameters on Frame #1 before decrypting.
// Contains zero pixel data; the entire original frame is still authenticated & encrypted in SFrame.
size_t leadingParameterSetsLength(const uint8_t* data, size_t size) {
  size_t pos = 0;
  size_t paramEnd = 0;
  while (pos + 4 < size) {
    size_t startCodeLen = 0;
    if (data[pos] == 0x00 && data[pos + 1] == 0x00 && data[pos + 2] == 0x00 && data[pos + 3] == 0x01) {
      startCodeLen = 4;
    } else if (data[pos] == 0x00 && data[pos + 1] == 0x00 && data[pos + 2] == 0x01) {
      startCodeLen = 3;
    } else {
      break;
    }
    const size_t nalPos = pos + startCodeLen;
    if (nalPos >= size) break;
    const uint8_t nalType = data[nalPos] & 0x1F;
    if (nalType != 6 && nalType != 7 && nalType != 8 && nalType != 9) {
      break;
    }
    // Advance to next start code
    size_t next = nalPos + 1;
    while (next + 3 < size) {
      if (data[next] == 0x00 && data[next + 1] == 0x00 &&
          (data[next + 2] == 0x01 || (data[next + 2] == 0x00 && data[next + 3] == 0x01))) {
        break;
      }
      ++next;
    }
    if (next + 3 >= size) {
      // Frame only has parameter sets
      paramEnd = size;
      break;
    }
    paramEnd = next;
    pos = next;
  }
  return paramEnd;
}

// Finds our encrypted Annex-B NAL marker `[00 00 (00) 01 <65|41> 0xEE]` anywhere after
// optional leading SPS/PPS NAL units, returning the byte offset of the RBSP payload (or 0 if absent).
size_t findEncryptedNalPayloadOffset(const uint8_t* data, size_t size) {
  for (size_t i = 0; i + 5 < size; ++i) {
    if (data[i] == 0x00 && data[i + 1] == 0x00) {
      if (data[i + 2] == 0x00 && data[i + 3] == 0x01 && i + 6 <= size) {
        const uint8_t nalType = data[i + 4] & 0x1F;
        if ((nalType == 1 || nalType == 5) && data[i + 5] == kEncryptedNalMarker) {
          return i + 6;
        }
      } else if (data[i + 2] == 0x01 && i + 5 <= size) {
        const uint8_t nalType = data[i + 3] & 0x1F;
        if ((nalType == 1 || nalType == 5) && data[i + 4] == kEncryptedNalMarker) {
          return i + 5;
        }
      }
    }
  }
  return 0;
}

// ITU-T H.264 Annex-B RBSP emulation prevention: guarantees no 00 00 00 or 00 00 01 start code
// can ever appear inside encrypted ciphertext bytes when passed through RtpPacketizerH264.
std::vector<uint8_t> rbspEscape(const uint8_t* data, size_t size) {
  std::vector<uint8_t> out;
  out.reserve(size + (size / 64) + 8);
  int zeros = 0;
  for (size_t i = 0; i < size; ++i) {
    const uint8_t b = data[i];
    if (zeros >= 2 && b <= 0x03) {
      out.push_back(0x03);
      zeros = 0;
    }
    out.push_back(b);
    zeros = (b == 0x00) ? (zeros + 1) : 0;
  }
  if (zeros >= 2) {
    // Trailing emulation prevention byte so trailing 00 00 never forms a start code.
    out.push_back(0x03);
  }
  return out;
}

std::vector<uint8_t> rbspUnescape(const uint8_t* data, size_t size) {
  std::vector<uint8_t> out;
  out.reserve(size);
  int zeros = 0;
  for (size_t i = 0; i < size; ++i) {
    const uint8_t b = data[i];
    if (zeros >= 2 && b == 0x03 && (i + 1 == size || data[i + 1] <= 0x03)) {
      zeros = 0;
      continue;
    }
    out.push_back(b);
    zeros = (b == 0x00) ? (zeros + 1) : 0;
  }
  return out;
}

int bridgeEncryptThunk(
    void* context,
    int mediaType,
    uint32_t /*ssrc*/,
    const uint8_t* inData,
    size_t inSize,
    uint8_t* outData,
    size_t outCapacity,
    size_t* outWritten) {
  auto* self = static_cast<HybridFrameCryptor*>(context);
  if (!self) return -1;
  return self->encryptRawPacket(mediaType, inData, inSize, outData, outCapacity, outWritten);
}

int bridgeDecryptThunk(
    void* context,
    int mediaType,
    uint32_t /*ssrc*/,
    const uint8_t* inData,
    size_t inSize,
    uint8_t* outData,
    size_t outCapacity,
    size_t* outWritten) {
  auto* self = static_cast<HybridFrameCryptor*>(context);
  if (!self) return -1;
  return self->decryptRawPacket(mediaType, inData, inSize, outData, outCapacity, outWritten);
}

size_t bridgeMaxCiphertextThunk(void* /*context*/, size_t plaintextSize) {
  // Worst-case SFrame header (17B) + GCM tag (16B) + Annex-B NAL wrapper (6B) + RBSP expansion (up to 1.5x).
  return plaintextSize * 2 + 128;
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
    int mediaType,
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

  if (mediaType == kMediaTypeVideo && isAnnexB(inData, inSize)) {
    // Preserve leading non-VCL parameter sets (SPS=7, PPS=8, zero pixel data) so Chromium's
    // H264SpsPpsTracker caches codec parameters on Frame #1, followed by our RBSP-escaped
    // SFrame AES-256-GCM ciphertext wrapped inside a valid H.264 NAL unit.
    const size_t paramLen = leadingParameterSetsLength(inData, inSize);
    const uint8_t nalHeader = paramLen > 0 ? 0x65 : 0x41;
    auto escaped = rbspEscape(packet.data(), packet.size());
    const size_t total = paramLen + 6 + escaped.size();
    if (total > outCapacity) return -4;
    if (paramLen > 0) {
      std::memcpy(outData, inData, paramLen);
    }
    outData[paramLen + 0] = 0x00;
    outData[paramLen + 1] = 0x00;
    outData[paramLen + 2] = 0x00;
    outData[paramLen + 3] = 0x01;
    outData[paramLen + 4] = nalHeader;
    outData[paramLen + 5] = kEncryptedNalMarker;
    std::memcpy(outData + paramLen + 6, escaped.data(), escaped.size());
    *outWritten = total;
  } else {
    if (packet.size() > outCapacity) return -4;
    std::memcpy(outData, packet.data(), packet.size());
    *outWritten = packet.size();
  }

  _encryptedFrames.fetch_add(1);
  return 0;
}

int HybridFrameCryptor::decryptRawPacket(
    int mediaType,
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

  std::vector<uint8_t> unescaped;
  std::span<const uint8_t> packet(inData, inSize);

  if (mediaType == kMediaTypeVideo) {
    const size_t payloadOffset = findEncryptedNalPayloadOffset(inData, inSize);
    if (payloadOffset > 0 && payloadOffset < inSize) {
      unescaped = rbspUnescape(inData + payloadOffset, inSize - payloadOffset);
      packet = std::span<const uint8_t>(unescaped.data(), unescaped.size());
    }
  }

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
