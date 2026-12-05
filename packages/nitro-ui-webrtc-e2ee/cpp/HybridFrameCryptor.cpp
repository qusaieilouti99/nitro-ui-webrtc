#include <NitroWebRTCE2EE/HybridFrameCryptor.hpp>
#include <NitroWebRTCSPI/NitroWebRTCSPI.h>

#include <algorithm>
#include <array>
#include <atomic>
#include <chrono>
#include <cmath>
#include <cstring>
#include <limits>
#include <mutex>
#include <stdexcept>
#include <unordered_map>
#include <vector>

namespace margelo::nitro::webrtce2ee {

namespace {

constexpr int kMediaTypeVideo = 1;
constexpr int kMediaTypeData = 2;
constexpr uint8_t kEncryptedNalMarker = 0xEE;
constexpr uint64_t kMaxSafeCounter = (1ULL << 53) - 1ULL;
constexpr uint64_t kSharedCounterSubspaceMask = (1ULL << 29) - 1ULL;
constexpr size_t kReplayWindowWords = 16;
constexpr size_t kReplayWindowBits = kReplayWindowWords * 64; // 1024-frame sliding window
constexpr size_t kMaxReplayWindowsPerMediaType = 16;
constexpr size_t kMaxReplayWindows = 64;
// Sliding-window ratchet DoS budget: max 8 ratchet searches per 5,000 ms window.
// NEVER cleared by ordinary successful decrypts.
constexpr size_t kRatchetSearchBudget = 8;
constexpr int64_t kRatchetSearchWindowMs = 5000;
constexpr int64_t kUnsealGraceMs = 500;

int64_t steadyNowMs() noexcept {
  return std::chrono::duration_cast<std::chrono::milliseconds>(
             std::chrono::steady_clock::now().time_since_epoch())
      .count();
}

bool readStartCode(const uint8_t* data, size_t size, size_t pos, size_t& outLen) noexcept {
  if (pos + 4 <= size && data[pos] == 0x00 && data[pos + 1] == 0x00 &&
      data[pos + 2] == 0x00 && data[pos + 3] == 0x01) {
    outLen = 4;
    return true;
  }
  if (pos + 3 <= size && data[pos] == 0x00 && data[pos + 1] == 0x00 && data[pos + 2] == 0x01) {
    outLen = 3;
    return true;
  }
  return false;
}

bool isAnnexB(const uint8_t* data, size_t size) noexcept {
  size_t scLen = 0;
  return readStartCode(data, size, 0, scLen);
}

size_t findNextStartCode(const uint8_t* data, size_t size, size_t from) noexcept {
  for (size_t i = from; i + 3 <= size; ++i) {
    if (data[i] == 0x00 && data[i + 1] == 0x00) {
      if (data[i + 2] == 0x01 || (i + 3 < size && data[i + 2] == 0x00 && data[i + 3] == 0x01)) {
        return i;
      }
    }
  }
  return size;
}

bool looksLikeHevcNal(const uint8_t* data, size_t size, size_t nalPos) noexcept {
  if (nalPos + 2 > size) return false;
  const uint8_t b0 = data[nalPos];
  const uint8_t b1 = data[nalPos + 1];
  if ((b0 & 0x80) != 0) return false;
  const uint8_t hevcType = static_cast<uint8_t>((b0 >> 1) & 0x3F);
  // Single-layer HEVC (nuh_layer_id == 0, temporal_id_plus1 >= 1):
  // - VPS (32 -> 0x40), SPS (33 -> 0x42), PPS (34 -> 0x44)
  // - TRAIL_N (0 -> 0x00), TRAIL_R (1 -> 0x02), IDR_W_RADL (19 -> 0x26), CRA_NUT (21 -> 0x2A)
  // None of these collide with valid WebRTC H.264 NAL headers (0x67, 0x68, 0x65, 0x41, 0x21, 0x01, 0x06, 0x09).
  const bool isHevcType =
      hevcType == 0 || hevcType == 1 || hevcType == 19 || hevcType == 21 ||
      (hevcType >= 32 && hevcType <= 34);
  if (isHevcType && (b0 & 0x01) == 0 && (b1 & 0xF8) == 0 && (b1 & 0x07) >= 1) {
    return true;
  }
  return false;
}

// Distinguishes genuine H.264 Annex-B frames from H.265/HEVC or non-Annex-B codecs (VP8/VP9/AV1).
// Used only by legacy M150 FrameEncryptorInterface paths where codec metadata is unavailable.
bool isH264AnnexB(const uint8_t* data, size_t size) noexcept {
  size_t scLen = 0;
  if (!readStartCode(data, size, 0, scLen)) {
    return false;
  }
  size_t pos = 0;
  bool sawAnyValidH264Nal = false;
  while (pos < size) {
    if (!readStartCode(data, size, pos, scLen)) {
      break;
    }
    const size_t nalPos = pos + scLen;
    if (nalPos >= size) {
      return false;
    }
    const uint8_t nal0 = data[nalPos];
    if ((nal0 & 0x80) != 0) {
      return false; // forbidden_zero_bit must be 0 in H.264
    }
    if (looksLikeHevcNal(data, size, nalPos)) {
      return false;
    }
    const uint8_t nalType = nal0 & 0x1F;
    // Valid H.264 NAL unit types (1..15, 19, 20); rejects reserved/invalid types (0, 16..18, 21..31).
    const bool validType =
        (nalType >= 1 && nalType <= 15) || nalType == 19 || nalType == 20;
    if (!validType) {
      return false;
    }
    if ((nalType == 7 || nalType == 8) && (nal0 & 0x60) == 0) {
      return false; // H.264 SPS/PPS always have nal_ref_idc != 0
    }
    sawAnyValidH264Nal = true;
    if (nalType == 1 || nalType == 5) {
      return true;
    }
    pos = findNextStartCode(data, size, nalPos + 1);
  }
  return sawAnyValidH264Nal;
}

// Writes ONLY leading H.264 SPS (NAL 7) and PPS (NAL 8) parameter sets directly into `outData`
// (zero heap allocation) so Chromium's H264SpsPpsTracker initializes on keyframes, even when
// hardware encoders (e.g. VideoToolbox) emit AUD (NAL 9) or SEI (NAL 6) ahead of SPS/PPS.
// SEI and AUD are NEVER emitted in cleartext.
bool writeLeadingH264SpsPps(
    const uint8_t* data,
    size_t size,
    uint8_t* outData,
    size_t outCapacity,
    size_t& outWritten) noexcept {
  outWritten = 0;
  size_t pos = 0;
  while (pos < size) {
    size_t scLen = 0;
    if (!readStartCode(data, size, pos, scLen)) {
      break;
    }
    const size_t nalPos = pos + scLen;
    if (nalPos >= size) break;
    const uint8_t nal0 = data[nalPos];
    if ((nal0 & 0x80) != 0) break;
    const uint8_t nalType = nal0 & 0x1F;
    // Stop once we reach a VCL slice NAL (1..5).
    if (nalType >= 1 && nalType <= 5) {
      break;
    }
    const size_t next = findNextStartCode(data, size, nalPos + 1);
    if ((nalType == 7 || nalType == 8) && (nal0 & 0x60) != 0) {
      const size_t nalLen = next - nalPos;
      if (outWritten > outCapacity || nalLen + 4 > outCapacity - outWritten) {
        return false;
      }
      outData[outWritten + 0] = 0x00;
      outData[outWritten + 1] = 0x00;
      outData[outWritten + 2] = 0x00;
      outData[outWritten + 3] = 0x01;
      std::memcpy(outData + outWritten + 4, data + nalPos, nalLen);
      outWritten += 4 + nalLen;
    }
    pos = next;
  }
  return true;
}

// Scans Annex-B NAL units to determine whether this H.264 frame contains an IDR slice (NAL 5).
bool frameHasH264Idr(const uint8_t* data, size_t size) noexcept {
  size_t pos = 0;
  while (pos < size) {
    size_t scLen = 0;
    if (!readStartCode(data, size, pos, scLen)) {
      break;
    }
    const size_t nalPos = pos + scLen;
    if (nalPos >= size) break;
    const uint8_t nal0 = data[nalPos];
    if ((nal0 & 0x80) == 0 && (nal0 & 0x1F) == 5) {
      return true;
    }
    pos = findNextStartCode(data, size, nalPos + 1);
  }
  return false;
}

struct EncryptedNalLocation {
  bool found = false;
  size_t prefixLen = 0;
  size_t payloadOffset = 0;
};

// NAL-boundary-aware search for our encrypted H.264 NAL `[00 00 (00) 01 <65|41> 0xEE]`
// preceded only by optional leading SPS/PPS (NAL 7/8) parameter sets.
EncryptedNalLocation findEncryptedH264Nal(const uint8_t* data, size_t size) noexcept {
  if (!isAnnexB(data, size)) {
    return {};
  }
  size_t pos = 0;
  while (pos < size) {
    size_t scLen = 0;
    if (!readStartCode(data, size, pos, scLen)) {
      break;
    }
    const size_t nalPos = pos + scLen;
    if (nalPos >= size) {
      break;
    }
    const uint8_t nal0 = data[nalPos];
    if ((nal0 & 0x80) != 0) {
      break;
    }
    const uint8_t nalType = nal0 & 0x1F;
    if ((nalType == 1 || nalType == 5) && nalPos + 1 < size &&
        data[nalPos + 1] == kEncryptedNalMarker) {
      return EncryptedNalLocation{true, pos, nalPos + 2};
    }
    if (nalType < 6 || nalType > 15) {
      break;
    }
    pos = findNextStartCode(data, size, nalPos + 1);
  }
  return {};
}

// ITU-T H.264 Annex-B RBSP emulation prevention written directly into `outData` (zero heap alloc):
// guarantees no 00 00 00 or 00 00 01 start code can appear inside encrypted ciphertext bytes.
bool rbspEscapeInto(
    const uint8_t* data,
    size_t size,
    uint8_t* outData,
    size_t outCapacity,
    size_t& outWritten) noexcept {
  size_t pos = 0;
  int zeros = 0;
  for (size_t i = 0; i < size; ++i) {
    const uint8_t b = data[i];
    if (zeros >= 2 && b <= 0x03) {
      if (pos >= outCapacity) return false;
      outData[pos++] = 0x03;
      zeros = 0;
    }
    if (pos >= outCapacity) return false;
    outData[pos++] = b;
    zeros = (b == 0x00) ? (zeros + 1) : 0;
  }
  if (zeros >= 2) {
    if (pos >= outCapacity) return false;
    outData[pos++] = 0x03;
  }
  outWritten = pos;
  return true;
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

// Binds mediaType into AES-GCM AAD so audio<->video cross-media substitution fails auth.
std::array<uint8_t, 3> buildMediaExtraAad(int mediaType) noexcept {
  return {
      0x4E, // 'N'
      0x57, // 'W'
      static_cast<uint8_t>(mediaType & 0xFF),
  };
}

// Replay windows are keyed strictly on cryptographically authenticated SFrame metadata
// (key epoch generation, keyId, mediaType bound in AAD, and the authenticated 24-bit
// counter prefix `counter >> 29`), NEVER on unauthenticated RTP SSRC headers.
// Keying by `counterPrefix` prevents receiver blackouts when a sender cryptor is recreated
// with a fresh CSPRNG prefix while keeping a 1024-frame window per stream for simulcast.
struct ReplayKey {
  uint64_t generation;
  uint64_t keyId;
  uint32_t counterPrefix;
  uint8_t mediaType;

  bool operator==(const ReplayKey& o) const noexcept = default;
};

struct ReplayKeyHash {
  size_t operator()(const ReplayKey& k) const noexcept {
    size_t h = std::hash<uint64_t>{}(k.generation);
    h ^= std::hash<uint64_t>{}(k.keyId) + 0x9e3779b97f4a7c15ULL + (h << 6) + (h >> 2);
    h ^= std::hash<uint32_t>{}(k.counterPrefix) + 0x9e3779b97f4a7c15ULL + (h << 6) + (h >> 2);
    h ^= static_cast<size_t>(k.mediaType) + 0x9e3779b97f4a7c15ULL + (h << 6) + (h >> 2);
    return h;
  }
};

struct ReplayWindow {
  bool initialized = false;
  uint64_t maxCounter = 0;
  // bit `d` (word `d / 64`, bit `d % 64`) = whether `(maxCounter - d)` has been seen, 0 <= d < 1024.
  std::array<uint64_t, kReplayWindowWords> words{};
  uint64_t lastUsedSeq = 0;

  bool isReplay(uint64_t counter) const noexcept {
    if (!initialized) {
      return false;
    }
    if (counter > maxCounter) {
      return false;
    }
    const uint64_t diff = maxCounter - counter;
    if (diff >= kReplayWindowBits) {
      return true;
    }
    const size_t wordIdx = static_cast<size_t>(diff / 64);
    const size_t bitIdx = static_cast<size_t>(diff % 64);
    return ((words[wordIdx] >> bitIdx) & 1ULL) != 0;
  }

  // Returns false if `counter` was already seen or too old; otherwise marks it seen and returns true.
  bool accept(uint64_t counter, uint64_t accessSeq) noexcept {
    if (!initialized) {
      initialized = true;
      maxCounter = counter;
      words.fill(0ULL);
      words[0] = 1ULL;
      lastUsedSeq = accessSeq;
      return true;
    }
    if (counter > maxCounter) {
      const uint64_t shift = counter - maxCounter;
      if (shift >= kReplayWindowBits) {
        words.fill(0ULL);
        words[0] = 1ULL;
      } else {
        const size_t wordShift = static_cast<size_t>(shift / 64);
        const size_t bitShift = static_cast<size_t>(shift % 64);
        for (size_t i = kReplayWindowWords; i-- > 0;) {
          uint64_t val = 0ULL;
          if (i >= wordShift) {
            val = words[i - wordShift] << bitShift;
            if (bitShift != 0 && i > wordShift) {
              val |= words[i - wordShift - 1] >> (64 - bitShift);
            }
          }
          words[i] = val;
        }
        words[0] |= 1ULL;
      }
      maxCounter = counter;
      lastUsedSeq = accessSeq;
      return true;
    }
    const uint64_t diff = maxCounter - counter;
    if (diff >= kReplayWindowBits) {
      return false;
    }
    const size_t wordIdx = static_cast<size_t>(diff / 64);
    const size_t bitIdx = static_cast<size_t>(diff % 64);
    const uint64_t bit = 1ULL << bitIdx;
    if ((words[wordIdx] & bit) != 0) {
      return false;
    }
    words[wordIdx] |= bit;
    lastUsedSeq = accessSeq;
    return true;
  }
};

uint64_t validateKeyIndex(double keyIndex) {
  if (!std::isfinite(keyIndex) || keyIndex < 0.0 ||
      keyIndex > static_cast<double>(HybridKeyProvider::kMaxSafeKeyIndex) ||
      std::floor(keyIndex) != keyIndex) {
    throw std::invalid_argument(
        "keyIndex must be a safe non-negative integer in [0, 9007199254740991].");
  }
  return static_cast<uint64_t>(keyIndex);
}

uint64_t validateRequestedCounter(double frameCounter) {
  if (!std::isfinite(frameCounter) || frameCounter < 0.0 ||
      frameCounter >= static_cast<double>(1ULL << 53)) {
    throw std::invalid_argument("frameCounter must be a finite number in [0, 2^53).");
  }
  return static_cast<uint64_t>(frameCounter);
}

// Atomically allocates the next strictly monotonic counter strictly inside `[counterBase, maxNatural]`.
// Clamps any out-of-subspace JS `minRequested` hint so `encryptFrame()` can never escape past
// `maxNatural` and poison subsequent media frames. Returns false on exhaustion (never wraps!).
bool allocateAtomicCounter(
    std::atomic<uint64_t>& counter,
    uint64_t minRequested,
    uint64_t counterBase,
    uint64_t maxNatural,
    uint64_t& outCounter) noexcept {
  const uint64_t upperBound = std::min(maxNatural, kMaxSafeCounter);
  uint64_t effectiveMin = 0;
  if (minRequested > 0) {
    if (minRequested >= counterBase && minRequested <= upperBound) {
      effectiveMin = minRequested;
    } else if (minRequested <= (upperBound - counterBase)) {
      effectiveMin = counterBase + minRequested;
    }
    // Out-of-subspace hints (> upperBound) are ignored rather than escaping the subspace.
  }

  uint64_t current = counter.load(std::memory_order_relaxed);
  while (true) {
    uint64_t next = 0;
    if (effectiveMin > current) {
      next = effectiveMin;
      if (next > upperBound) {
        return false;
      }
    } else {
      if (current >= upperBound) {
        return false;
      }
      next = current + 1;
    }
    if (counter.compare_exchange_weak(
            current, next, std::memory_order_acq_rel, std::memory_order_relaxed)) {
      outCounter = next;
      return true;
    }
  }
}

} // namespace

// Heap-allocated ref-counted core shared by HybridFrameCryptor AND Chromium's native
// NitroBridgeFrame{En,De}cryptor / NitroEncodedFrameTransformerBridge. Holding the bridge
// structs inside `CryptorCore` guarantees that both vtables and `context` remain valid
// even if the JS FrameCryptor wrapper is GC'd while Chromium's media worker is still active.
struct HybridFrameCryptor::CryptorCore : std::enable_shared_from_this<CryptorCore> {
  const std::string participantId;
  const std::shared_ptr<HybridKeyProvider> keyProvider;
  const bool sharedKeyMode;
  const uint64_t sharedCounterBase;
  const uint64_t sharedCounterMax;

  std::atomic<bool> enabled{true};
  std::atomic<uint64_t> keyIndex{0};
  // Used in `sharedKeyMode == true` (24-bit SHA-256(participantId || CSPRNG) prefix in bits 29..52).
  // In `sharedKeyMode == false`, monotonic per-key counters live in `HybridKeyProvider::KeySlot`.
  std::atomic<uint64_t> sharedSessionCounter{0};
  std::atomic<uint64_t> encryptedFrames{0};
  std::atomic<uint64_t> decryptedFrames{0};
  std::atomic<uint64_t> decryptionFailures{0};
  std::atomic<uint64_t> keyRatchets{0};

  // Authenticated-prefix replay protection state (1024-frame sliding window per
  // (generation, keyId, counterPrefix, mediaType), bounded to <= kMaxReplayWindowsPerMediaType
  // per mediaType and <= kMaxReplayWindows globally; never keyed on unauthenticated SSRCs).
  std::mutex replayMutex;
  std::unordered_map<ReplayKey, ReplayWindow, ReplayKeyHash> replayWindows;
  uint64_t replayAccessSeq{0};

  // Ratchet DoS protection: sliding window of max `kRatchetSearchBudget` searches per
  // `kRatchetSearchWindowMs`. NEVER reset by ordinary successful decrypts.
  std::mutex ratchetStateMutex;
  std::array<int64_t, kRatchetSearchBudget> ratchetSearchTimestampsMs{};
  size_t ratchetSearchHead{0};
  size_t ratchetSearchCount{0};

  // Brief transition window after enabled flips true -> false so late in-flight
  // encrypted RTP frames are still decrypted cleanly while new plaintext passes through.
  std::atomic<int64_t> unsealGraceUntilMs{0};

  // Native bridge external reference count (v2 retain/release)
  std::mutex pinMutex;
  std::shared_ptr<CryptorCore> selfPin;
  size_t externalRefs{0};
  NitroFrameCryptorBridge bridge{};
  NitroEncodedFrameTransformerBridge encryptTransformerBridge{};
  NitroEncodedFrameTransformerBridge decryptTransformerBridge{};
  std::atomic<int64_t> opaqueHandle{0};
  std::atomic<int64_t> encryptTransformerHandle{0};
  std::atomic<int64_t> decryptTransformerHandle{0};

  static int bridgeEncryptThunk(
      void* context,
      int mediaType,
      uint32_t /*ssrc*/,
      const uint8_t* inData,
      size_t inSize,
      uint8_t* outData,
      size_t outCapacity,
      size_t* outWritten) {
    try {
      auto* core = static_cast<CryptorCore*>(context);
      if (!core) return -1;
      return core->encryptRaw(
          mediaType, inData, inSize, outData, outCapacity, outWritten, nullptr, 0);
    } catch (...) {
      if (outWritten) *outWritten = 0;
      return -99;
    }
  }

  static int bridgeDecryptThunk(
      void* context,
      int mediaType,
      uint32_t ssrc,
      const uint8_t* inData,
      size_t inSize,
      uint8_t* outData,
      size_t outCapacity,
      size_t* outWritten) {
    try {
      auto* core = static_cast<CryptorCore*>(context);
      if (!core) return -1;
      return core->decryptRaw(
          mediaType, inData, inSize, outData, outCapacity, outWritten, nullptr, 0, ssrc);
    } catch (...) {
      if (outWritten) *outWritten = 0;
      return -99;
    }
  }

  static int bridgeEncryptV2Thunk(
      void* context,
      int mediaType,
      uint32_t /*ssrc*/,
      const uint8_t* aad,
      size_t aadSize,
      const uint8_t* inData,
      size_t inSize,
      uint8_t* outData,
      size_t outCapacity,
      size_t* outWritten) {
    try {
      auto* core = static_cast<CryptorCore*>(context);
      if (!core) return -1;
      return core->encryptRaw(
          mediaType, inData, inSize, outData, outCapacity, outWritten, aad, aadSize);
    } catch (...) {
      if (outWritten) *outWritten = 0;
      return -99;
    }
  }

  static int bridgeDecryptV2Thunk(
      void* context,
      int mediaType,
      uint32_t ssrc,
      const uint32_t* /*csrcs*/,
      size_t /*csrcCount*/,
      const uint8_t* aad,
      size_t aadSize,
      const uint8_t* inData,
      size_t inSize,
      uint8_t* outData,
      size_t outCapacity,
      size_t* outWritten) {
    try {
      auto* core = static_cast<CryptorCore*>(context);
      if (!core) return -1;
      return core->decryptRaw(
          mediaType, inData, inSize, outData, outCapacity, outWritten, aad, aadSize, ssrc);
    } catch (...) {
      if (outWritten) *outWritten = 0;
      return -99;
    }
  }

  static int transformerEncryptThunk(
      void* context,
      const NitroEncodedFrameMetadata* metadata,
      const uint8_t* inData,
      size_t inSize,
      uint8_t* outData,
      size_t outCapacity,
      size_t* outWritten) {
    try {
      auto* core = static_cast<CryptorCore*>(context);
      if (!core || !metadata) return -1;
      return core->transformEncrypt(*metadata, inData, inSize, outData, outCapacity, outWritten);
    } catch (...) {
      if (outWritten) *outWritten = 0;
      return -99;
    }
  }

  static int transformerDecryptThunk(
      void* context,
      const NitroEncodedFrameMetadata* metadata,
      const uint8_t* inData,
      size_t inSize,
      uint8_t* outData,
      size_t outCapacity,
      size_t* outWritten) {
    try {
      auto* core = static_cast<CryptorCore*>(context);
      if (!core || !metadata) return -1;
      return core->transformDecrypt(*metadata, inData, inSize, outData, outCapacity, outWritten);
    } catch (...) {
      if (outWritten) *outWritten = 0;
      return -99;
    }
  }

  static void bridgeRetainThunk(void* context) {
    try {
      auto* core = static_cast<CryptorCore*>(context);
      if (core) core->retainExternal();
    } catch (...) {
    }
  }

  static int bridgeTryRetainThunk(void* context) {
    try {
      auto* core = static_cast<CryptorCore*>(context);
      return (core && core->tryRetainExternal()) ? 1 : 0;
    } catch (...) {
      return 0;
    }
  }

  static void bridgeReleaseThunk(void* context) {
    try {
      auto* core = static_cast<CryptorCore*>(context);
      if (core) core->releaseExternal();
    } catch (...) {
    }
  }

  static size_t bridgeMaxCiphertextThunk(void* /*context*/, size_t plaintextSize) {
    // Worst-case: cleartext SPS/PPS prefix (<= plaintextSize) + Annex-B NAL wrapper (6B) +
    // RFC 9605 SFrame header (up to 17B) + GCM tag (16B) + RBSP expansion (up to 1.5x)
    // <= 3 * plaintextSize + 128.
    constexpr size_t kOverhead = 128;
    if (plaintextSize > (std::numeric_limits<size_t>::max() - kOverhead) / 3) {
      return std::numeric_limits<size_t>::max();
    }
    return plaintextSize * 3 + kOverhead;
  }

  static size_t bridgeMaxPlaintextThunk(void* /*context*/, size_t ciphertextSize) {
    return ciphertextSize;
  }

  CryptorCore(std::string pid, std::shared_ptr<HybridKeyProvider> kp)
      : participantId(std::move(pid)),
        keyProvider(std::move(kp)),
        sharedKeyMode(keyProvider->sharedKeyMode()),
        sharedCounterBase(
            sharedKeyMode
                ? (static_cast<uint64_t>(keyProvider->allocateSharedSessionPrefix24(participantId))
                   << 29)
                : 0ULL),
        sharedCounterMax(
            sharedKeyMode ? (sharedCounterBase | kSharedCounterSubspaceMask) : kMaxSafeCounter),
        sharedSessionCounter(sharedCounterBase) {
    bridge.magic = NITRO_FRAME_CRYPTOR_BRIDGE_MAGIC;
    bridge.version = NITRO_FRAME_CRYPTOR_BRIDGE_VERSION;
    bridge.context = this;
    bridge.encrypt = &bridgeEncryptThunk;
    bridge.decrypt = &bridgeDecryptThunk;
    bridge.maxCiphertextByteSize = &bridgeMaxCiphertextThunk;
    bridge.maxPlaintextByteSize = &bridgeMaxPlaintextThunk;
    bridge.retain = &bridgeRetainThunk;
    bridge.release = &bridgeReleaseThunk;
    bridge.encryptV2 = &bridgeEncryptV2Thunk;
    bridge.decryptV2 = &bridgeDecryptV2Thunk;

    encryptTransformerBridge.magic = NITRO_ENCODED_FRAME_TRANSFORMER_BRIDGE_MAGIC;
    encryptTransformerBridge.struct_size = sizeof(NitroEncodedFrameTransformerBridge);
    encryptTransformerBridge.version = NITRO_ENCODED_FRAME_TRANSFORMER_BRIDGE_VERSION;
    encryptTransformerBridge.reserved = 0;
    encryptTransformerBridge.context = this;
    encryptTransformerBridge.retain = &bridgeRetainThunk;
    encryptTransformerBridge.release = &bridgeReleaseThunk;
    encryptTransformerBridge.transform = &transformerEncryptThunk;
    encryptTransformerBridge.max_output_byte_size = &bridgeMaxCiphertextThunk;
    encryptTransformerBridge.try_retain = &bridgeTryRetainThunk;

    decryptTransformerBridge.magic = NITRO_ENCODED_FRAME_TRANSFORMER_BRIDGE_MAGIC;
    decryptTransformerBridge.struct_size = sizeof(NitroEncodedFrameTransformerBridge);
    decryptTransformerBridge.version = NITRO_ENCODED_FRAME_TRANSFORMER_BRIDGE_VERSION;
    decryptTransformerBridge.reserved = 0;
    decryptTransformerBridge.context = this;
    decryptTransformerBridge.retain = &bridgeRetainThunk;
    decryptTransformerBridge.release = &bridgeReleaseThunk;
    decryptTransformerBridge.transform = &transformerDecryptThunk;
    decryptTransformerBridge.max_output_byte_size = &bridgeMaxPlaintextThunk;
    decryptTransformerBridge.try_retain = &bridgeTryRetainThunk;

    opaqueHandle.store(
        nitro_webrtc_register_frame_cryptor_bridge(reinterpret_cast<int64_t>(&bridge)),
        std::memory_order_release);
    encryptTransformerHandle.store(
        nitro_webrtc_register_frame_transformer_bridge(
            reinterpret_cast<int64_t>(&encryptTransformerBridge)),
        std::memory_order_release);
    decryptTransformerHandle.store(
        nitro_webrtc_register_frame_transformer_bridge(
            reinterpret_cast<int64_t>(&decryptTransformerBridge)),
        std::memory_order_release);
  }

  ~CryptorCore() {
    // Safety net in case handles were not already unregistered by ~HybridFrameCryptor().
    unregisterHandle();
  }

  void unregisterHandle() noexcept {
    const int64_t handle = opaqueHandle.exchange(0, std::memory_order_acq_rel);
    if (handle != 0) {
      nitro_webrtc_unregister_frame_cryptor_bridge(handle);
    }
    const int64_t encTx = encryptTransformerHandle.exchange(0, std::memory_order_acq_rel);
    if (encTx != 0) {
      nitro_webrtc_unregister_frame_transformer_bridge(encTx);
    }
    const int64_t decTx = decryptTransformerHandle.exchange(0, std::memory_order_acq_rel);
    if (decTx != 0) {
      nitro_webrtc_unregister_frame_transformer_bridge(decTx);
    }
  }

  bool tryRetainExternal() {
    std::lock_guard<std::mutex> lock(pinMutex);
    if (externalRefs == 0) {
      // Use weak_from_this().lock() rather than shared_from_this() so if refcount has
      // already hit 0, this safely returns false instead of throwing std::bad_weak_ptr.
      auto pinned = weak_from_this().lock();
      if (!pinned) {
        return false;
      }
      selfPin = std::move(pinned);
    }
    ++externalRefs;
    return true;
  }

  void retainExternal() {
    (void)tryRetainExternal();
  }

  void releaseExternal() {
    std::shared_ptr<CryptorCore> dropped;
    {
      std::lock_guard<std::mutex> lock(pinMutex);
      if (externalRefs == 0) return;
      --externalRefs;
      if (externalRefs == 0) {
        dropped = std::move(selfPin);
      }
    }
    // `dropped` destructs strictly outside `pinMutex`.
  }

  bool allocateCounter(
      const HybridKeyProvider::DerivedKeyWithCounter& keyEntry,
      uint64_t minRequested,
      uint64_t& outCounter) noexcept {
    if (!sharedKeyMode && keyEntry.counter) {
      return allocateAtomicCounter(
          *keyEntry.counter, minRequested, keyEntry.counterBase, keyEntry.counterMax, outCounter);
    }
    return allocateAtomicCounter(
        sharedSessionCounter, minRequested, sharedCounterBase, sharedCounterMax, outCounter);
  }

  static uint32_t replayPrefixForCounter(uint64_t counter) noexcept {
    return static_cast<uint32_t>(counter >> 29);
  }

  bool isReplayCandidate(
      uint64_t generation,
      uint64_t kid,
      uint8_t mediaType,
      uint64_t counter) {
    std::lock_guard<std::mutex> lock(replayMutex);
    auto it = replayWindows.find(
        ReplayKey{generation, kid, replayPrefixForCounter(counter), mediaType});
    if (it == replayWindows.end()) {
      return false;
    }
    return it->second.isReplay(counter);
  }

  bool acceptReplayCounter(
      uint64_t generation,
      uint64_t kid,
      uint8_t mediaType,
      uint64_t counter) {
    std::lock_guard<std::mutex> lock(replayMutex);
    const ReplayKey key{generation, kid, replayPrefixForCounter(counter), mediaType};
    auto it = replayWindows.find(key);
    if (it == replayWindows.end()) {
      // Enforce per-mediaType window cap (kMaxReplayWindowsPerMediaType = 16) so churn on one
      // media type never evicts replay windows from another media type.
      size_t sameMediaCount = 0;
      auto oldestSameMedia = replayWindows.end();
      for (auto cur = replayWindows.begin(); cur != replayWindows.end(); ++cur) {
        if (cur->first.mediaType == mediaType) {
          ++sameMediaCount;
          if (oldestSameMedia == replayWindows.end() ||
              cur->first.generation < oldestSameMedia->first.generation ||
              (cur->first.generation == oldestSameMedia->first.generation &&
               cur->second.lastUsedSeq < oldestSameMedia->second.lastUsedSeq)) {
            oldestSameMedia = cur;
          }
        }
      }
      if (sameMediaCount >= kMaxReplayWindowsPerMediaType && oldestSameMedia != replayWindows.end()) {
        replayWindows.erase(oldestSameMedia);
      }

      if (replayWindows.size() >= kMaxReplayWindows) {
        auto oldest = replayWindows.begin();
        for (auto cur = replayWindows.begin(); cur != replayWindows.end(); ++cur) {
          if (cur->first.generation < oldest->first.generation ||
              (cur->first.generation == oldest->first.generation &&
               cur->second.lastUsedSeq < oldest->second.lastUsedSeq)) {
            oldest = cur;
          }
        }
        replayWindows.erase(oldest);
      }
      it = replayWindows.emplace(key, ReplayWindow{}).first;
    }
    const uint64_t seq = ++replayAccessSeq;
    return it->second.accept(counter, seq);
  }

  bool tryConsumeRatchetSearchBudget(int64_t nowMs) {
    std::lock_guard<std::mutex> lock(ratchetStateMutex);
    while (ratchetSearchCount > 0 &&
           (nowMs - ratchetSearchTimestampsMs[ratchetSearchHead]) >= kRatchetSearchWindowMs) {
      ratchetSearchHead = (ratchetSearchHead + 1) % kRatchetSearchBudget;
      --ratchetSearchCount;
    }
    if (ratchetSearchCount >= kRatchetSearchBudget) {
      return false;
    }
    const size_t tail = (ratchetSearchHead + ratchetSearchCount) % kRatchetSearchBudget;
    ratchetSearchTimestampsMs[tail] = nowMs;
    ++ratchetSearchCount;
    return true;
  }

  // Side-effect-free decrypt attempt used only during the brief unseal grace window
  // after enabled transitions true -> false: tries current + previous epochs without
  // mutating failure counters, triggering ratchets, or consuming ratchet search budget.
  bool tryDecryptInUnsealGraceInto(
      uint8_t mediaType,
      const crypto::SFrameHeader& header,
      std::span<const uint8_t> packet,
      std::span<const uint8_t> extraAad,
      uint8_t* outData,
      size_t outCapacity,
      size_t& outWritten) {
    auto snapshot = keyProvider->getKeyEpochSnapshot(participantId, header.keyId);
    if (!snapshot.current) {
      return false;
    }

    auto tryMaterial = [&](const std::shared_ptr<const crypto::DerivedKeyMaterial>& mat) -> bool {
      if (!mat) return false;
      if (isReplayCandidate(mat->generation, header.keyId, mediaType, header.frameCounter)) {
        return false;
      }
      size_t written = 0;
      if (!crypto::sframeDecryptInto(*mat, header, packet, outData, outCapacity, written, extraAad)) {
        return false;
      }
      if (!acceptReplayCounter(
              mat->generation, header.keyId, mediaType, header.frameCounter)) {
        if (written > 0 && outData) {
          crypto::secureZero(outData, written);
        }
        return false;
      }
      outWritten = written;
      return true;
    };

    if (tryMaterial(snapshot.current)) {
      return true;
    }
    for (const auto& prev : snapshot.previous) {
      if (tryMaterial(prev)) {
        return true;
      }
    }
    return false;
  }

  // Shared zero-allocation decrypt helper with epoch grace window, authenticated-prefix replay
  // protection, and sliding-window ratchet DoS guard.
  bool decryptPacketInto(
      uint8_t mediaType,
      const crypto::SFrameHeader& header,
      std::span<const uint8_t> packet,
      std::span<const uint8_t> extraAad,
      uint8_t* outData,
      size_t outCapacity,
      size_t& outWritten,
      bool& outMissingKey,
      bool& outCapacityTooSmall) {
    outWritten = 0;
    outMissingKey = false;
    outCapacityTooSmall = false;

    if (header.headerLength == 0 || packet.size() < header.headerLength + crypto::kGcmTagSize) {
      return false;
    }
    const size_t plainLen = packet.size() - header.headerLength - crypto::kGcmTagSize;
    if (plainLen > outCapacity) {
      outCapacityTooSmall = true;
      return false;
    }

    auto snapshot = keyProvider->getKeyEpochSnapshot(participantId, header.keyId);
    if (!snapshot.current) {
      outMissingKey = true;
      return false;
    }

    auto tryMaterial = [&](const std::shared_ptr<const crypto::DerivedKeyMaterial>& mat) -> bool {
      if (!mat) return false;
      if (isReplayCandidate(mat->generation, header.keyId, mediaType, header.frameCounter)) {
        return false;
      }
      size_t written = 0;
      if (!crypto::sframeDecryptInto(*mat, header, packet, outData, outCapacity, written, extraAad)) {
        return false;
      }
      if (!acceptReplayCounter(
              mat->generation, header.keyId, mediaType, header.frameCounter)) {
        if (written > 0 && outData) {
          crypto::secureZero(outData, written);
        }
        return false;
      }
      outWritten = written;
      return true;
    };

    // 1. Fast path: current epoch (lock-free w.r.t. ratchetStateMutex; NEVER resets ratchet budget).
    if (tryMaterial(snapshot.current)) {
      return true;
    }

    // 2. Grace window: up to 4 previous epochs (in-flight frames across multi-step ratchets).
    for (const auto& prev : snapshot.previous) {
      if (tryMaterial(prev)) {
        return true;
      }
    }

    // 3. Forward-ratchet search (strictly rate-limited via sliding time window).
    const size_t maxSteps = keyProvider->ratchetWindowSize();
    if (maxSteps == 0) {
      return false;
    }

    if (!tryConsumeRatchetSearchBudget(steadyNowMs())) {
      return false;
    }

    const uint64_t baseGen = snapshot.current->generation;
    const auto suite = keyProvider->cipherSuite();
    std::shared_ptr<const crypto::DerivedKeyMaterial> candidate = snapshot.current;
    std::vector<std::shared_ptr<const crypto::DerivedKeyMaterial>> ratchetedChain;
    ratchetedChain.reserve(maxSteps);
    for (size_t step = 1; step <= maxSteps; ++step) {
      auto nextRaw = crypto::ratchetRawKey(candidate->rawKey, keyProvider->ratchetSalt(), suite);
      auto nextMat = std::make_shared<crypto::DerivedKeyMaterial>(
          crypto::deriveSFrameMaterial(nextRaw, header.keyId, suite, baseGen + step));
      crypto::secureZero(nextRaw.data(), nextRaw.size());
      candidate = nextMat;
      ratchetedChain.push_back(std::move(nextMat));

      size_t written = 0;
      if (crypto::sframeDecryptInto(
              *candidate, header, packet, outData, outCapacity, written, extraAad)) {
        if (!acceptReplayCounter(
                candidate->generation, header.keyId, mediaType, header.frameCounter)) {
          if (written > 0 && outData) {
            crypto::secureZero(outData, written);
          }
          return false;
        }
        if (const uint64_t advanced = keyProvider->commitRatchetedKey(
                participantId, header.keyId, baseGen, ratchetedChain);
            advanced > 0) {
          keyRatchets.fetch_add(advanced, std::memory_order_relaxed);
        }
        outWritten = written;
        return true;
      }
    }
    return false;
  }

  // Encrypts an encoded media payload into `outData` with minimal allocations:
  // - Non-H.264: 0 heap allocations (writes SFrame header + AES-GCM ciphertext + tag directly into `outData`).
  // - H.264: writes SPS/PPS prefix directly into `outData`, encrypts into a single stack/pre-sized buffer,
  //   and RBSP-escapes directly into `outData`.
  int encryptPayloadCore(
      int mediaType,
      bool wrapH264,
      uint8_t h264NalHeader,
      const uint8_t* inData,
      size_t inSize,
      uint8_t* outData,
      size_t outCapacity,
      size_t* outWritten) {
    const uint64_t idx = keyIndex.load(std::memory_order_relaxed);
    auto keyEntry = keyProvider->getDerivedKeyWithCounter(participantId, idx);
    if (!keyEntry.material) return -3;

    uint64_t ctr = 0;
    if (!allocateCounter(keyEntry, 0, ctr)) {
      return -7; // Counter space exhausted; never reuse nonce.
    }

    const auto extraAad = buildMediaExtraAad(mediaType);
    const std::span<const uint8_t> ptSpan(inData, inSize);

    if (!wrapH264) {
      size_t written = 0;
      if (!crypto::sframeEncryptInto(
              *keyEntry.material, idx, ctr, ptSpan, outData, outCapacity, written, extraAad)) {
        return -4;
      }
      *outWritten = written;
      encryptedFrames.fetch_add(1, std::memory_order_relaxed);
      return 0;
    }

    // H.264 Annex-B wrapping: [optional leading SPS/PPS][00 00 00 01 <nalHeader> 0xEE][RBSP-escaped SFrame]
    size_t paramLen = 0;
    if (!writeLeadingH264SpsPps(inData, inSize, outData, outCapacity, paramLen)) {
      return -4;
    }
    if (paramLen > outCapacity || 6 > outCapacity - paramLen) {
      return -4;
    }

    if (inSize > std::numeric_limits<size_t>::max() - crypto::kMaxSFrameHeaderSize - crypto::kGcmTagSize) {
      return -4;
    }
    const size_t maxSFrameLen = crypto::kMaxSFrameHeaderSize + inSize + crypto::kGcmTagSize;

    // Fast path for small H.264 frames (<= 2KB): zero heap allocations!
    constexpr size_t kStackSFrameCap = 2048;
    uint8_t stackSFrame[kStackSFrameCap];
    std::vector<uint8_t> heapSFrame;
    uint8_t* sframePtr = stackSFrame;
    size_t sframeCap = kStackSFrameCap;
    if (maxSFrameLen > kStackSFrameCap) {
      heapSFrame.resize(maxSFrameLen);
      sframePtr = heapSFrame.data();
      sframeCap = heapSFrame.size();
    }

    size_t sframeWritten = 0;
    if (!crypto::sframeEncryptInto(
            *keyEntry.material, idx, ctr, ptSpan, sframePtr, sframeCap, sframeWritten, extraAad)) {
      return -4;
    }

    outData[paramLen + 0] = 0x00;
    outData[paramLen + 1] = 0x00;
    outData[paramLen + 2] = 0x00;
    outData[paramLen + 3] = 0x01;
    outData[paramLen + 4] = h264NalHeader;
    outData[paramLen + 5] = kEncryptedNalMarker;

    size_t escapedLen = 0;
    if (!rbspEscapeInto(
            sframePtr,
            sframeWritten,
            outData + paramLen + 6,
            outCapacity - (paramLen + 6),
            escapedLen)) {
      return -4;
    }
    *outWritten = paramLen + 6 + escapedLen;
    encryptedFrames.fetch_add(1, std::memory_order_relaxed);
    return 0;
  }

  int encryptRaw(
      int mediaType,
      const uint8_t* inData,
      size_t inSize,
      uint8_t* outData,
      size_t outCapacity,
      size_t* outWritten,
      const uint8_t* aad,
      size_t aadSize) {
    if ((!inData && inSize > 0) || !outData || !outWritten) return -1;
    (void)aad;
    (void)aadSize;

    if (!enabled.load(std::memory_order_acquire)) {
      if (inSize > outCapacity) return -2;
      if (inSize > 0) std::memcpy(outData, inData, inSize);
      *outWritten = inSize;
      return 0;
    }

    const bool wrapH264 = (mediaType == kMediaTypeVideo) && isH264AnnexB(inData, inSize);
    const uint8_t nalHeader = wrapH264 ? (frameHasH264Idr(inData, inSize) ? 0x65 : 0x41) : 0;
    return encryptPayloadCore(
        mediaType, wrapH264, nalHeader, inData, inSize, outData, outCapacity, outWritten);
  }

  int decryptRaw(
      int mediaType,
      const uint8_t* inData,
      size_t inSize,
      uint8_t* outData,
      size_t outCapacity,
      size_t* outWritten,
      const uint8_t* aad,
      size_t aadSize,
      uint32_t ssrc = 0) {
    if ((!inData && inSize > 0) || !outData || !outWritten) return -1;
    (void)aad;
    (void)aadSize;
    (void)ssrc;

    if (!enabled.load(std::memory_order_acquire)) {
      const int64_t graceUntil = unsealGraceUntilMs.load(std::memory_order_acquire);
      if (graceUntil > 0 && steadyNowMs() < graceUntil && inSize > 0) {
        std::vector<uint8_t> unescaped;
        std::span<const uint8_t> candidatePacket(inData, inSize);
        if (mediaType == kMediaTypeVideo) {
          const auto loc = findEncryptedH264Nal(inData, inSize);
          if (loc.found && loc.payloadOffset < inSize) {
            unescaped = rbspUnescape(inData + loc.payloadOffset, inSize - loc.payloadOffset);
            candidatePacket = std::span<const uint8_t>(unescaped.data(), unescaped.size());
          }
        }
        crypto::SFrameHeader graceHeader{};
        if (crypto::parseSFrameHeader(candidatePacket, graceHeader)) {
          const size_t plainLen = candidatePacket.size() - graceHeader.headerLength - crypto::kGcmTagSize;
          if (plainLen > outCapacity) return -5;
          size_t written = 0;
          if (tryDecryptInUnsealGraceInto(
                  static_cast<uint8_t>(mediaType & 0xFF),
                  graceHeader,
                  candidatePacket,
                  buildMediaExtraAad(mediaType),
                  outData,
                  outCapacity,
                  written)) {
            *outWritten = written;
            decryptedFrames.fetch_add(1, std::memory_order_relaxed);
            return 0;
          }
        }
      }
      if (inSize > outCapacity) return -2;
      if (inSize > 0) std::memcpy(outData, inData, inSize);
      *outWritten = inSize;
      return 0;
    }

    std::vector<uint8_t> unescaped;
    std::span<const uint8_t> packet(inData, inSize);

    if (mediaType == kMediaTypeVideo) {
      const auto loc = findEncryptedH264Nal(inData, inSize);
      if (loc.found && loc.payloadOffset < inSize) {
        unescaped = rbspUnescape(inData + loc.payloadOffset, inSize - loc.payloadOffset);
        packet = std::span<const uint8_t>(unescaped.data(), unescaped.size());
      }
    }

    crypto::SFrameHeader header{};
    if (!crypto::parseSFrameHeader(packet, header)) {
      decryptionFailures.fetch_add(1, std::memory_order_relaxed);
      return -3;
    }

    const auto extraAad = buildMediaExtraAad(mediaType);
    size_t written = 0;
    bool missingKey = false;
    bool capacityTooSmall = false;
    if (!decryptPacketInto(
            static_cast<uint8_t>(mediaType & 0xFF),
            header,
            packet,
            extraAad,
            outData,
            outCapacity,
            written,
            missingKey,
            capacityTooSmall)) {
      if (capacityTooSmall) {
        return -5;
      }
      decryptionFailures.fetch_add(1, std::memory_order_relaxed);
      return missingKey ? -4 : -6;
    }

    *outWritten = written;
    decryptedFrames.fetch_add(1, std::memory_order_relaxed);
    return 0;
  }

  // Chromium M159+ `webrtc::FrameTransformerInterface` outbound transform.
  // Used when `requireFrameEncryption` is false (standard RTP packetizers): supports H.264
  // (Annex-B SPS/PPS preservation + RBSP-escaped ciphertext) and Opus audio. Non-H.264 video
  // codecs (VP8, VP9, AV1, H.265) require `requireFrameEncryption: true` so Chromium switches
  // to generic frame packetization and routes through `FrameEncryptorInterface`; on this
  // transformer path they fail closed (DROP) rather than feeding ciphertext to codec parsers.
  int transformEncrypt(
      const NitroEncodedFrameMetadata& metadata,
      const uint8_t* inData,
      size_t inSize,
      uint8_t* outData,
      size_t outCapacity,
      size_t* outWritten) {
    if ((!inData && inSize > 0) || !outData || !outWritten) return -1;
    *outWritten = 0;

    if (!enabled.load(std::memory_order_acquire)) {
      return NITRO_ENCODED_TRANSFORM_PASSTHROUGH;
    }

    const int mediaType = metadata.media_type;
    bool wrapH264 = false;
    uint8_t nalHeader = 0;
    if (mediaType == NITRO_ENCODED_MEDIA_VIDEO) {
      if (metadata.video_codec == NITRO_VIDEO_CODEC_H264) {
        // Exact codec metadata: preserve SPS/PPS and keyframe type without heuristic byte-sniffing.
        wrapH264 = true;
        nalHeader = (metadata.is_keyframe != 0) ? 0x65 : 0x41;
      } else if (metadata.video_codec == NITRO_VIDEO_CODEC_UNKNOWN &&
                 isH264AnnexB(inData, inSize)) {
        wrapH264 = true;
        nalHeader = (metadata.is_keyframe != 0 || frameHasH264Idr(inData, inSize)) ? 0x65 : 0x41;
      } else {
        // Fail closed for non-H.264 video on standard RTP packetizers (VP8/VP9/AV1/H.265 require
        // `requireFrameEncryption: true`, which uses Chromium's generic packetizer + FrameEncryptor).
        return NITRO_ENCODED_TRANSFORM_DROP;
      }
    }

    const int rc = encryptPayloadCore(
        mediaType, wrapH264, nalHeader, inData, inSize, outData, outCapacity, outWritten);
    if (rc == 0) {
      return NITRO_ENCODED_TRANSFORM_MODIFIED;
    }
    if (rc == -3 || rc == -7) {
      return NITRO_ENCODED_TRANSFORM_DROP;
    }
    return rc;
  }

  // Chromium M159+ `webrtc::FrameTransformerInterface` inbound transform.
  int transformDecrypt(
      const NitroEncodedFrameMetadata& metadata,
      const uint8_t* inData,
      size_t inSize,
      uint8_t* outData,
      size_t outCapacity,
      size_t* outWritten) {
    if ((!inData && inSize > 0) || !outData || !outWritten) return -1;
    *outWritten = 0;

    const int mediaType = metadata.media_type;
    const bool isUnsupportedVideoCodec =
        (mediaType == NITRO_ENCODED_MEDIA_VIDEO) &&
        (metadata.video_codec != NITRO_VIDEO_CODEC_H264 &&
         metadata.video_codec != NITRO_VIDEO_CODEC_UNKNOWN);
    const bool unwrapH264 =
        (mediaType == NITRO_ENCODED_MEDIA_VIDEO) && !isUnsupportedVideoCodec;

    if (!enabled.load(std::memory_order_acquire)) {
      const int64_t graceUntil = unsealGraceUntilMs.load(std::memory_order_acquire);
      if (graceUntil > 0 && steadyNowMs() < graceUntil && inSize > 0 && !isUnsupportedVideoCodec) {
        std::vector<uint8_t> unescaped;
        std::span<const uint8_t> candidatePacket(inData, inSize);
        if (unwrapH264) {
          const auto loc = findEncryptedH264Nal(inData, inSize);
          if (loc.found && loc.payloadOffset < inSize) {
            unescaped = rbspUnescape(inData + loc.payloadOffset, inSize - loc.payloadOffset);
            candidatePacket = std::span<const uint8_t>(unescaped.data(), unescaped.size());
          }
        }
        crypto::SFrameHeader graceHeader{};
        if (crypto::parseSFrameHeader(candidatePacket, graceHeader)) {
          const size_t plainLen = candidatePacket.size() - graceHeader.headerLength - crypto::kGcmTagSize;
          if (plainLen > outCapacity) return -5;
          size_t written = 0;
          if (tryDecryptInUnsealGraceInto(
                  static_cast<uint8_t>(mediaType & 0xFF),
                  graceHeader,
                  candidatePacket,
                  buildMediaExtraAad(mediaType),
                  outData,
                  outCapacity,
                  written)) {
            *outWritten = written;
            decryptedFrames.fetch_add(1, std::memory_order_relaxed);
            return NITRO_ENCODED_TRANSFORM_MODIFIED;
          }
        }
      }
      return NITRO_ENCODED_TRANSFORM_PASSTHROUGH;
    }

    if (isUnsupportedVideoCodec) {
      decryptionFailures.fetch_add(1, std::memory_order_relaxed);
      return NITRO_ENCODED_TRANSFORM_DROP;
    }

    std::vector<uint8_t> unescaped;
    std::span<const uint8_t> packet(inData, inSize);
    if (unwrapH264) {
      const auto loc = findEncryptedH264Nal(inData, inSize);
      if (loc.found && loc.payloadOffset < inSize) {
        unescaped = rbspUnescape(inData + loc.payloadOffset, inSize - loc.payloadOffset);
        packet = std::span<const uint8_t>(unescaped.data(), unescaped.size());
      } else {
        decryptionFailures.fetch_add(1, std::memory_order_relaxed);
        return NITRO_ENCODED_TRANSFORM_DROP;
      }
    }

    crypto::SFrameHeader header{};
    if (!crypto::parseSFrameHeader(packet, header)) {
      decryptionFailures.fetch_add(1, std::memory_order_relaxed);
      return NITRO_ENCODED_TRANSFORM_DROP;
    }

    const auto extraAad = buildMediaExtraAad(mediaType);
    size_t written = 0;
    bool missingKey = false;
    bool capacityTooSmall = false;
    if (!decryptPacketInto(
            static_cast<uint8_t>(mediaType & 0xFF),
            header,
            packet,
            extraAad,
            outData,
            outCapacity,
            written,
            missingKey,
            capacityTooSmall)) {
      if (capacityTooSmall) {
        return -5;
      }
      decryptionFailures.fetch_add(1, std::memory_order_relaxed);
      return NITRO_ENCODED_TRANSFORM_DROP;
    }

    *outWritten = written;
    decryptedFrames.fetch_add(1, std::memory_order_relaxed);
    return NITRO_ENCODED_TRANSFORM_MODIFIED;
  }

  std::vector<uint8_t> encryptBuffer(std::span<const uint8_t> plaintext, uint64_t requestedCounter) {
    if (!enabled.load(std::memory_order_acquire)) {
      return std::vector<uint8_t>(plaintext.begin(), plaintext.end());
    }
    const uint64_t idx = keyIndex.load(std::memory_order_relaxed);
    auto keyEntry = keyProvider->getDerivedKeyWithCounter(participantId, idx);
    if (!keyEntry.material) {
      throw std::runtime_error("No E2EE key set for participant '" + participantId + "'.");
    }
    uint64_t ctr = 0;
    if (!allocateCounter(keyEntry, requestedCounter, ctr)) {
      throw std::overflow_error("FrameCryptor nonce counter exhausted; rotate key or recreate cryptor.");
    }
    auto packet = crypto::sframeEncrypt(*keyEntry.material, idx, ctr, plaintext);
    encryptedFrames.fetch_add(1, std::memory_order_relaxed);
    return packet;
  }

  std::vector<uint8_t> decryptBuffer(std::span<const uint8_t> packet) {
    if (!enabled.load(std::memory_order_acquire)) {
      return std::vector<uint8_t>(packet.begin(), packet.end());
    }
    crypto::SFrameHeader header{};
    if (!crypto::parseSFrameHeader(packet, header)) {
      decryptionFailures.fetch_add(1, std::memory_order_relaxed);
      throw std::runtime_error("Invalid SFrame header.");
    }

    const size_t plainLen = packet.size() - header.headerLength - crypto::kGcmTagSize;
    std::vector<uint8_t> outPlaintext(plainLen);
    size_t written = 0;
    bool missingKey = false;
    bool capacityTooSmall = false;
    if (!decryptPacketInto(
            static_cast<uint8_t>(kMediaTypeData),
            header,
            packet,
            {},
            outPlaintext.data(),
            outPlaintext.size(),
            written,
            missingKey,
            capacityTooSmall)) {
      decryptionFailures.fetch_add(1, std::memory_order_relaxed);
      if (missingKey) {
        throw std::runtime_error("No E2EE key available for SFrame keyId.");
      }
      throw std::runtime_error(
          "SFrame AES-GCM authentication failed (tampered frame, replay, or wrong key).");
    }
    outPlaintext.resize(written);
    decryptedFrames.fetch_add(1, std::memory_order_relaxed);
    return outPlaintext;
  }
};

HybridFrameCryptor::HybridFrameCryptor(
    const std::string& participantId,
    const std::shared_ptr<HybridKeyProviderSpec>& keyProvider) {
  auto kp = std::dynamic_pointer_cast<HybridKeyProvider>(keyProvider);
  if (!kp) {
    throw std::invalid_argument("FrameCryptor requires a valid KeyProvider instance.");
  }
  _core = std::make_shared<CryptorCore>(participantId, std::move(kp));
}

HybridFrameCryptor::~HybridFrameCryptor() {
  // Unregister the opaque bridge handle BEFORE `_core` is dropped (while strong refcount >= 1)
  // so no concurrent registry lookup can call `bridge->retain()` on a dying `CryptorCore`.
  if (_core) {
    _core->unregisterHandle();
  }
}

std::string HybridFrameCryptor::getParticipantId() {
  return _core->participantId;
}

bool HybridFrameCryptor::getEnabled() {
  return _core->enabled.load(std::memory_order_acquire);
}

void HybridFrameCryptor::setEnabled(bool enabled) {
  const bool prev = _core->enabled.exchange(enabled, std::memory_order_acq_rel);
  if (enabled) {
    _core->unsealGraceUntilMs.store(0, std::memory_order_release);
  } else if (prev) {
    _core->unsealGraceUntilMs.store(steadyNowMs() + kUnsealGraceMs, std::memory_order_release);
  }
}

double HybridFrameCryptor::getKeyIndex() {
  return static_cast<double>(_core->keyIndex.load(std::memory_order_relaxed));
}

void HybridFrameCryptor::setKeyIndex(double keyIndex) {
  _core->keyIndex.store(validateKeyIndex(keyIndex), std::memory_order_relaxed);
}

int HybridFrameCryptor::encryptRawPacket(
    int mediaType,
    const uint8_t* inData,
    size_t inSize,
    uint8_t* outData,
    size_t outCapacity,
    size_t* outWritten,
    const uint8_t* aad,
    size_t aadSize) {
  return _core->encryptRaw(mediaType, inData, inSize, outData, outCapacity, outWritten, aad, aadSize);
}

int HybridFrameCryptor::decryptRawPacket(
    int mediaType,
    const uint8_t* inData,
    size_t inSize,
    uint8_t* outData,
    size_t outCapacity,
    size_t* outWritten,
    const uint8_t* aad,
    size_t aadSize,
    uint32_t ssrc) {
  return _core->decryptRaw(
      mediaType, inData, inSize, outData, outCapacity, outWritten, aad, aadSize, ssrc);
}

const NitroEncodedFrameTransformerBridge*
HybridFrameCryptor::getEncryptorTransformerBridge() const noexcept {
  return _core ? &_core->encryptTransformerBridge : nullptr;
}

const NitroEncodedFrameTransformerBridge*
HybridFrameCryptor::getDecryptorTransformerBridge() const noexcept {
  return _core ? &_core->decryptTransformerBridge : nullptr;
}

ArrayBuffer HybridFrameCryptor::encryptFrame(const ArrayBuffer& plaintext, double frameCounter) {
  const uint8_t* ptr = plaintext.data();
  const size_t size = plaintext.size();
  if (size > 0 && ptr == nullptr) {
    throw std::invalid_argument("Plaintext ArrayBuffer backing memory is no longer valid.");
  }
  const uint64_t requested = validateRequestedCounter(frameCounter);
  auto packet = _core->encryptBuffer(std::span<const uint8_t>(ptr, size), requested);
  return ArrayBuffer::move(std::move(packet));
}

ArrayBuffer HybridFrameCryptor::decryptFrame(const ArrayBuffer& ciphertext) {
  const uint8_t* ptr = ciphertext.data();
  const size_t size = ciphertext.size();
  if (size > 0 && ptr == nullptr) {
    throw std::invalid_argument("Ciphertext ArrayBuffer backing memory is no longer valid.");
  }
  auto plain = _core->decryptBuffer(std::span<const uint8_t>(ptr, size));
  return ArrayBuffer::move(std::move(plain));
}

Promise<ArrayBuffer> HybridFrameCryptor::encryptFrameAsync(
    const ArrayBuffer& plaintext,
    double frameCounter) {
  // Synchronously copy borrowed JSArrayBuffer bytes on the JS thread before dispatching.
  const uint8_t* ptr = plaintext.data();
  const size_t size = plaintext.size();
  if (size > 0 && ptr == nullptr) {
    return Promise<ArrayBuffer>::rejected(
        std::make_exception_ptr(
            std::invalid_argument("Plaintext ArrayBuffer backing memory is no longer valid.")));
  }
  uint64_t requested = 0;
  try {
    requested = validateRequestedCounter(frameCounter);
  } catch (...) {
    return Promise<ArrayBuffer>::rejected(std::current_exception());
  }

  auto inputCopy = std::make_shared<std::vector<uint8_t>>(ptr, ptr + size);
  auto core = _core;
  return Promise<ArrayBuffer>::async([core = std::move(core),
                                      inputCopy = std::move(inputCopy),
                                      requested]() -> ArrayBuffer {
    auto packet = core->encryptBuffer(
        std::span<const uint8_t>(inputCopy->data(), inputCopy->size()), requested);
    if (!inputCopy->empty()) {
      crypto::secureZero(inputCopy->data(), inputCopy->size());
    }
    return ArrayBuffer::move(std::move(packet));
  });
}

Promise<ArrayBuffer> HybridFrameCryptor::decryptFrameAsync(const ArrayBuffer& ciphertext) {
  // Synchronously copy borrowed JSArrayBuffer bytes on the JS thread before dispatching.
  const uint8_t* ptr = ciphertext.data();
  const size_t size = ciphertext.size();
  if (size > 0 && ptr == nullptr) {
    return Promise<ArrayBuffer>::rejected(
        std::make_exception_ptr(
            std::invalid_argument("Ciphertext ArrayBuffer backing memory is no longer valid.")));
  }

  auto inputCopy = std::make_shared<std::vector<uint8_t>>(ptr, ptr + size);
  auto core = _core;
  return Promise<ArrayBuffer>::async([core = std::move(core),
                                      inputCopy = std::move(inputCopy)]() -> ArrayBuffer {
    auto plain = core->decryptBuffer(
        std::span<const uint8_t>(inputCopy->data(), inputCopy->size()));
    return ArrayBuffer::move(std::move(plain));
  });
}

int64_t HybridFrameCryptor::getNativeEncryptorHandle() {
  const int64_t handle = _core->opaqueHandle.load(std::memory_order_acquire);
  if (handle == 0) {
    throw std::runtime_error("FrameCryptor native bridge handle is not registered.");
  }
  return handle;
}

int64_t HybridFrameCryptor::getNativeDecryptorHandle() {
  const int64_t handle = _core->opaqueHandle.load(std::memory_order_acquire);
  if (handle == 0) {
    throw std::runtime_error("FrameCryptor native bridge handle is not registered.");
  }
  return handle;
}

int64_t HybridFrameCryptor::getNativeEncryptorTransformerHandle() {
  const int64_t handle = _core->encryptTransformerHandle.load(std::memory_order_acquire);
  if (handle == 0) {
    throw std::runtime_error("FrameCryptor native encrypt transformer handle is not registered.");
  }
  return handle;
}

int64_t HybridFrameCryptor::getNativeDecryptorTransformerHandle() {
  const int64_t handle = _core->decryptTransformerHandle.load(std::memory_order_acquire);
  if (handle == 0) {
    throw std::runtime_error("FrameCryptor native decrypt transformer handle is not registered.");
  }
  return handle;
}

FrameCryptorStats HybridFrameCryptor::getStats() {
  return FrameCryptorStats(
      static_cast<double>(_core->encryptedFrames.load(std::memory_order_relaxed)),
      static_cast<double>(_core->decryptedFrames.load(std::memory_order_relaxed)),
      static_cast<double>(_core->decryptionFailures.load(std::memory_order_relaxed)),
      static_cast<double>(_core->keyRatchets.load(std::memory_order_relaxed)));
}

void HybridFrameCryptor::resetStats() {
  _core->encryptedFrames.store(0, std::memory_order_relaxed);
  _core->decryptedFrames.store(0, std::memory_order_relaxed);
  _core->decryptionFailures.store(0, std::memory_order_relaxed);
  _core->keyRatchets.store(0, std::memory_order_relaxed);
}

} // namespace margelo::nitro::webrtce2ee
