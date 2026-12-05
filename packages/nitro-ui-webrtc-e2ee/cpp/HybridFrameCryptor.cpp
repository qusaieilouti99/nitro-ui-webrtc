#include <NitroWebRTCE2EE/HybridFrameCryptor.hpp>

#include <algorithm>
#include <array>
#include <atomic>
#include <chrono>
#include <cmath>
#include <cstring>
#include <limits>
#include <mutex>
#include <random>
#include <stdexcept>
#include <unordered_map>
#include <vector>

#if defined(__APPLE__) || defined(__linux__) || defined(__ANDROID__)
#include <dlfcn.h>
#endif

#if defined(__APPLE__) || defined(__ANDROID__)
#include <stdlib.h>
#elif defined(__linux__)
#include <sys/random.h>
#endif

namespace margelo::nitro::webrtce2ee {

namespace {

constexpr int kMediaTypeVideo = 1;
constexpr int kMediaTypeData = 2;
constexpr uint8_t kEncryptedNalMarker = 0xEE;
constexpr uint64_t kMaxSafeCounter = (1ULL << 53) - 1ULL;
constexpr size_t kReplayWindowBits = 128;
constexpr size_t kMaxReplayWindows = 64;
constexpr uint32_t kRatchetFailureBurstLimit = 4;
constexpr int64_t kRatchetCooldownMs = 1000;
constexpr int64_t kUnsealGraceMs = 500;

int64_t steadyNowMs() noexcept {
  return std::chrono::duration_cast<std::chrono::milliseconds>(
             std::chrono::steady_clock::now().time_since_epoch())
      .count();
}

// Generates a non-zero 20-bit cryptographically random session prefix (bits 32..51),
// leaving 2^32 (~4.29 billion) sequential frames per session while keeping the full
// 52-bit counter strictly within JS safe integer range (< 2^53).
uint64_t generateInitialSessionCounter() noexcept {
  uint32_t randVal = 0;
  bool ok = false;
#if defined(__APPLE__) || defined(__ANDROID__)
  ::arc4random_buf(&randVal, sizeof(randVal));
  ok = true;
#elif defined(__linux__)
  const ssize_t n = ::getrandom(&randVal, sizeof(randVal), 0);
  ok = (n == static_cast<ssize_t>(sizeof(randVal)));
#endif
  if (!ok) {
    try {
      std::random_device rd;
      randVal = rd();
    } catch (...) {
      randVal = static_cast<uint32_t>(steadyNowMs() ^ reinterpret_cast<uintptr_t>(&randVal));
    }
  }
  uint64_t prefix = static_cast<uint64_t>(randVal & 0xFFFFFu);
  if (prefix == 0) {
    prefix = 1;
  }
  return prefix << 32;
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
  // HEVC VPS (32 -> 0x40), SPS (33 -> 0x42), PPS (34 -> 0x44) with layer_id=0, tid>=1 (b1 in 0x01..0x07).
  if ((hevcType == 32 || hevcType == 33 || hevcType == 34) && (b0 & 0x01) == 0 &&
      (b1 & 0xF8) == 0 && (b1 & 0x07) >= 1) {
    return true;
  }
  return false;
}

// Distinguishes genuine H.264 Annex-B frames from H.265/HEVC or non-Annex-B codecs (VP8/VP9/AV1).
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

// Extracts ONLY leading H.264 SPS (NAL 7) and PPS (NAL 8) parameter sets so Chromium's
// H264SpsPpsTracker initializes on keyframes, even when hardware encoders (e.g. VideoToolbox)
// emit AUD (NAL 9) or SEI (NAL 6) ahead of SPS/PPS. SEI and AUD are NEVER emitted in cleartext.
std::vector<uint8_t> extractLeadingH264SpsPps(const uint8_t* data, size_t size) {
  std::vector<uint8_t> out;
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
      out.push_back(0x00);
      out.push_back(0x00);
      out.push_back(0x00);
      out.push_back(0x01);
      out.insert(out.end(), data + nalPos, data + next);
    }
    pos = next;
  }
  return out;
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

// Binds mediaType into AES-GCM AAD so audio<->video cross-media substitution fails auth.
// NOTE: Cleartext H.264 SPS/PPS prefixes MUST NOT be included in AAD because Chromium's
// RtpPacketizerH264 / VideoRtpDepacketizerH264 / H264SpsPpsTracker legitimately normalizes
// start codes, drops standalone SPS/PPS packets, and prepends cached SPS/PPS onto IDR frames.
// The entire original frame (including SPS/PPS) is already encrypted & authenticated inside
// the SFrame payload, and decryptRaw() discards the untrusted wire prefix completely.
// Likewise, Chromium's `additional_data` (RtpDescriptorAuthentication) is NOT mixed into AAD
// because Chromium enables WebRTC-GenericDescriptorAuth by default and RTPSenderVideo populates
// descriptor bytes that do not match BufferedFrameDecryptor on standard H.264 RTP streams when
// `requireFrameEncryption` is false (or across v1/v2 bridges).
std::array<uint8_t, 3> buildMediaExtraAad(int mediaType) noexcept {
  return {
      0x4E, // 'N'
      0x57, // 'W'
      static_cast<uint8_t>(mediaType & 0xFF),
  };
}

using RegisterBridgeFn = int64_t (*)(int64_t);
using UnregisterBridgeFn = void (*)(int64_t);

RegisterBridgeFn resolveRegisterBridgeFn() noexcept {
#if defined(__APPLE__) || defined(__linux__) || defined(__ANDROID__)
  return reinterpret_cast<RegisterBridgeFn>(
      ::dlsym(RTLD_DEFAULT, "nitro_webrtc_register_frame_cryptor_bridge"));
#else
  return nullptr;
#endif
}

UnregisterBridgeFn resolveUnregisterBridgeFn() noexcept {
#if defined(__APPLE__) || defined(__linux__) || defined(__ANDROID__)
  return reinterpret_cast<UnregisterBridgeFn>(
      ::dlsym(RTLD_DEFAULT, "nitro_webrtc_unregister_frame_cryptor_bridge"));
#else
  return nullptr;
#endif
}

struct ReplayKey {
  uint64_t generation;
  uint64_t keyId;
  uint8_t mediaType;

  bool operator==(const ReplayKey& o) const noexcept = default;
};

struct ReplayKeyHash {
  size_t operator()(const ReplayKey& k) const noexcept {
    size_t h = std::hash<uint64_t>{}(k.generation);
    h ^= std::hash<uint64_t>{}(k.keyId) + 0x9e3779b97f4a7c15ULL + (h << 6) + (h >> 2);
    h ^= static_cast<size_t>(k.mediaType) + 0x9e3779b97f4a7c15ULL + (h << 6) + (h >> 2);
    return h;
  }
};

struct ReplayWindow {
  bool initialized = false;
  uint64_t maxCounter = 0;
  uint64_t bitmapLo = 0; // bit d = (maxCounter - d) seen, for 0 <= d < 64
  uint64_t bitmapHi = 0; // bit (d-64) = (maxCounter - d) seen, for 64 <= d < 128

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
    if (diff < 64) {
      return ((bitmapLo >> diff) & 1ULL) != 0;
    }
    return ((bitmapHi >> (diff - 64)) & 1ULL) != 0;
  }

  // Returns false if `counter` was already seen or too old; otherwise marks it seen and returns true.
  bool accept(uint64_t counter) noexcept {
    if (!initialized) {
      initialized = true;
      maxCounter = counter;
      bitmapLo = 1ULL;
      bitmapHi = 0ULL;
      return true;
    }
    if (counter > maxCounter) {
      const uint64_t shift = counter - maxCounter;
      if (shift >= kReplayWindowBits) {
        bitmapLo = 1ULL;
        bitmapHi = 0ULL;
      } else if (shift >= 64) {
        bitmapHi = bitmapLo << (shift - 64);
        bitmapLo = 1ULL;
      } else {
        bitmapHi = (bitmapHi << shift) | (bitmapLo >> (64 - shift));
        bitmapLo = (bitmapLo << shift) | 1ULL;
      }
      maxCounter = counter;
      return true;
    }
    const uint64_t diff = maxCounter - counter;
    if (diff >= kReplayWindowBits) {
      return false;
    }
    if (diff < 64) {
      const uint64_t bit = 1ULL << diff;
      if ((bitmapLo & bit) != 0) return false;
      bitmapLo |= bit;
      return true;
    }
    const uint64_t bit = 1ULL << (diff - 64);
    if ((bitmapHi & bit) != 0) return false;
    bitmapHi |= bit;
    return true;
  }
};

uint32_t validateKeyIndex(double keyIndex) {
  if (!std::isfinite(keyIndex) || keyIndex < 0.0 || keyIndex > 255.0 ||
      std::floor(keyIndex) != keyIndex) {
    throw std::invalid_argument("keyIndex must be an integer between 0 and 255.");
  }
  return static_cast<uint32_t>(keyIndex);
}

uint64_t validateRequestedCounter(double frameCounter) {
  if (!std::isfinite(frameCounter) || frameCounter < 0.0 ||
      frameCounter >= static_cast<double>(1ULL << 53)) {
    throw std::invalid_argument("frameCounter must be a finite number in [0, 2^53).");
  }
  return static_cast<uint64_t>(frameCounter);
}

} // namespace

// Heap-allocated ref-counted core shared by HybridFrameCryptor AND Chromium's native
// NitroBridgeFrame{En,De}cryptor. Holding `bridge` inside `CryptorCore` guarantees that
// both `bridge` and `context` remain valid even if the JS FrameCryptor wrapper is GC'd
// while Chromium's media worker is still active.
struct HybridFrameCryptor::CryptorCore : std::enable_shared_from_this<CryptorCore> {
  const std::string participantId;
  std::shared_ptr<HybridKeyProvider> keyProvider;
  std::atomic<bool> enabled{true};
  std::atomic<uint32_t> keyIndex{0};
  std::atomic<uint64_t> lastIssuedCounter{generateInitialSessionCounter()};
  std::atomic<uint64_t> encryptedFrames{0};
  std::atomic<uint64_t> decryptedFrames{0};
  std::atomic<uint64_t> decryptionFailures{0};
  std::atomic<uint64_t> keyRatchets{0};

  // Replay protection state
  std::mutex replayMutex;
  std::unordered_map<ReplayKey, ReplayWindow, ReplayKeyHash> replayWindows;

  // Ratchet DoS protection state
  std::atomic<uint32_t> consecutiveRatchetFailures{0};
  std::atomic<int64_t> ratchetCooldownUntilMs{0};
  // Brief transition window after enabled flips true -> false so late in-flight
  // encrypted RTP frames are still decrypted cleanly while new plaintext passes through.
  std::atomic<int64_t> unsealGraceUntilMs{0};

  // Native bridge external reference count (v2 retain/release)
  std::mutex pinMutex;
  std::shared_ptr<CryptorCore> selfPin;
  size_t externalRefs{0};
  NitroFrameCryptorBridge bridge{};
  int64_t opaqueHandle{0};
  UnregisterBridgeFn unregisterBridgeFn{nullptr};

  static int bridgeEncryptThunk(
      void* context,
      int mediaType,
      uint32_t /*ssrc*/,
      const uint8_t* inData,
      size_t inSize,
      uint8_t* outData,
      size_t outCapacity,
      size_t* outWritten) {
    auto* core = static_cast<CryptorCore*>(context);
    if (!core) return -1;
    return core->encryptRaw(mediaType, inData, inSize, outData, outCapacity, outWritten, nullptr, 0);
  }

  static int bridgeDecryptThunk(
      void* context,
      int mediaType,
      uint32_t /*ssrc*/,
      const uint8_t* inData,
      size_t inSize,
      uint8_t* outData,
      size_t outCapacity,
      size_t* outWritten) {
    auto* core = static_cast<CryptorCore*>(context);
    if (!core) return -1;
    return core->decryptRaw(mediaType, inData, inSize, outData, outCapacity, outWritten, nullptr, 0);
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
    auto* core = static_cast<CryptorCore*>(context);
    if (!core) return -1;
    return core->encryptRaw(mediaType, inData, inSize, outData, outCapacity, outWritten, aad, aadSize);
  }

  static int bridgeDecryptV2Thunk(
      void* context,
      int mediaType,
      uint32_t /*ssrc*/,
      const uint32_t* /*csrcs*/,
      size_t /*csrcCount*/,
      const uint8_t* aad,
      size_t aadSize,
      const uint8_t* inData,
      size_t inSize,
      uint8_t* outData,
      size_t outCapacity,
      size_t* outWritten) {
    auto* core = static_cast<CryptorCore*>(context);
    if (!core) return -1;
    return core->decryptRaw(mediaType, inData, inSize, outData, outCapacity, outWritten, aad, aadSize);
  }

  static void bridgeRetainThunk(void* context) {
    auto* core = static_cast<CryptorCore*>(context);
    if (core) core->retainExternal();
  }

  static void bridgeReleaseThunk(void* context) {
    auto* core = static_cast<CryptorCore*>(context);
    if (core) core->releaseExternal();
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
      : participantId(std::move(pid)), keyProvider(std::move(kp)) {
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

    if (auto registerFn = resolveRegisterBridgeFn(); registerFn != nullptr) {
      const int64_t handle = registerFn(reinterpret_cast<int64_t>(&bridge));
      if (handle != 0) {
        opaqueHandle = handle;
        unregisterBridgeFn = resolveUnregisterBridgeFn();
      }
    }
  }

  ~CryptorCore() {
    if (opaqueHandle != 0) {
      auto fn = unregisterBridgeFn ? unregisterBridgeFn : resolveUnregisterBridgeFn();
      if (fn != nullptr) {
        fn(opaqueHandle);
      }
      opaqueHandle = 0;
    }
  }

  void retainExternal() {
    std::lock_guard<std::mutex> lock(pinMutex);
    if (externalRefs == 0) {
      selfPin = shared_from_this();
    }
    ++externalRefs;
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
    // `dropped` destructs outside `pinMutex`.
  }

  // Atomically allocates the next strictly monotonic counter (>= minRequested, < 2^53).
  // Returns false on exhaustion (never wraps!).
  bool allocateNextCounter(uint64_t minRequested, uint64_t& outCounter) noexcept {
    uint64_t current = lastIssuedCounter.load(std::memory_order_relaxed);
    while (true) {
      if (current >= kMaxSafeCounter || minRequested > kMaxSafeCounter) {
        return false;
      }
      const uint64_t next = (minRequested > current) ? minRequested : (current + 1);
      if (next > kMaxSafeCounter) {
        return false;
      }
      if (lastIssuedCounter.compare_exchange_weak(
              current, next, std::memory_order_acq_rel, std::memory_order_relaxed)) {
        outCounter = next;
        return true;
      }
    }
  }

  bool isReplayCandidate(uint64_t generation, uint64_t kid, uint8_t mediaType, uint64_t counter) {
    std::lock_guard<std::mutex> lock(replayMutex);
    auto it = replayWindows.find(ReplayKey{generation, kid, mediaType});
    if (it == replayWindows.end()) {
      return false;
    }
    return it->second.isReplay(counter);
  }

  bool acceptReplayCounter(uint64_t generation, uint64_t kid, uint8_t mediaType, uint64_t counter) {
    std::lock_guard<std::mutex> lock(replayMutex);
    const ReplayKey key{generation, kid, mediaType};
    auto it = replayWindows.find(key);
    if (it == replayWindows.end()) {
      if (replayWindows.size() >= kMaxReplayWindows) {
        // Evict the entry with the lowest generation to bound memory.
        auto oldest = replayWindows.begin();
        for (auto cur = replayWindows.begin(); cur != replayWindows.end(); ++cur) {
          if (cur->first.generation < oldest->first.generation) {
            oldest = cur;
          }
        }
        replayWindows.erase(oldest);
      }
      it = replayWindows.emplace(key, ReplayWindow{}).first;
    }
    return it->second.accept(counter);
  }

  void clearReplayAndCooldown() {
    {
      std::lock_guard<std::mutex> lock(replayMutex);
      replayWindows.clear();
    }
    consecutiveRatchetFailures.store(0, std::memory_order_relaxed);
    ratchetCooldownUntilMs.store(0, std::memory_order_relaxed);
  }

  // Side-effect-free decrypt attempt used only during the brief unseal grace window
  // after enabled transitions true -> false: tries current + previous epochs without
  // mutating failure counters, triggering ratchets, or activating ratchet cooldown.
  bool tryDecryptInUnsealGrace(
      uint8_t mediaType,
      const crypto::SFrameHeader& header,
      std::span<const uint8_t> packet,
      std::span<const uint8_t> extraAad,
      std::vector<uint8_t>& outPlaintext) {
    auto snapshot = keyProvider->getKeyEpochSnapshot(participantId, header.keyId);
    if (!snapshot.current) {
      return false;
    }

    auto tryMaterial = [&](const std::shared_ptr<const crypto::DerivedKeyMaterial>& mat) -> bool {
      if (!mat) return false;
      if (isReplayCandidate(mat->generation, header.keyId, mediaType, header.frameCounter)) {
        return false;
      }
      if (!crypto::sframeDecrypt(*mat, header, packet, outPlaintext, extraAad)) {
        return false;
      }
      if (!acceptReplayCounter(mat->generation, header.keyId, mediaType, header.frameCounter)) {
        crypto::secureZero(outPlaintext.data(), outPlaintext.size());
        outPlaintext.clear();
        return false;
      }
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

  // Shared decrypt helper with epoch grace window, replay protection, and ratchet DoS guard.
  bool decryptPacket(
      uint8_t mediaType,
      const crypto::SFrameHeader& header,
      std::span<const uint8_t> packet,
      std::span<const uint8_t> extraAad,
      std::vector<uint8_t>& outPlaintext,
      bool& outMissingKey) {
    outMissingKey = false;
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
      if (!crypto::sframeDecrypt(*mat, header, packet, outPlaintext, extraAad)) {
        return false;
      }
      if (!acceptReplayCounter(mat->generation, header.keyId, mediaType, header.frameCounter)) {
        crypto::secureZero(outPlaintext.data(), outPlaintext.size());
        outPlaintext.clear();
        return false;
      }
      consecutiveRatchetFailures.store(0, std::memory_order_relaxed);
      ratchetCooldownUntilMs.store(0, std::memory_order_relaxed);
      return true;
    };

    // 1. Fast path: current epoch.
    if (tryMaterial(snapshot.current)) {
      return true;
    }

    // 2. Grace window: up to 2 previous epochs (in-flight video after audio ratcheted).
    for (const auto& prev : snapshot.previous) {
      if (tryMaterial(prev)) {
        return true;
      }
    }

    // 3. Forward-ratchet search (rate-limited against garbage-packet DoS).
    const size_t maxSteps = keyProvider->ratchetWindowSize();
    if (maxSteps == 0) {
      return false;
    }

    const int64_t nowMs = steadyNowMs();
    if (nowMs < ratchetCooldownUntilMs.load(std::memory_order_relaxed)) {
      return false;
    }

    const uint64_t baseGen = snapshot.current->generation;
    const auto suite = keyProvider->cipherSuite();
    auto candidate = std::make_shared<crypto::DerivedKeyMaterial>(*snapshot.current);
    for (size_t step = 1; step <= maxSteps; ++step) {
      auto nextRaw = crypto::ratchetRawKey(candidate->rawKey, keyProvider->ratchetSalt(), suite);
      auto nextMat = std::make_shared<crypto::DerivedKeyMaterial>(
          crypto::deriveSFrameMaterial(nextRaw, header.keyId, suite, baseGen + step));
      crypto::secureZero(nextRaw.data(), nextRaw.size());
      candidate = std::move(nextMat);

      if (crypto::sframeDecrypt(*candidate, header, packet, outPlaintext, extraAad)) {
        if (!acceptReplayCounter(candidate->generation, header.keyId, mediaType, header.frameCounter)) {
          crypto::secureZero(outPlaintext.data(), outPlaintext.size());
          outPlaintext.clear();
          return false;
        }
        if (keyProvider->commitRatchetedKey(participantId, header.keyId, baseGen, candidate)) {
          keyRatchets.fetch_add(step, std::memory_order_relaxed);
        }
        consecutiveRatchetFailures.store(0, std::memory_order_relaxed);
        ratchetCooldownUntilMs.store(0, std::memory_order_relaxed);
        return true;
      }
    }

    const uint32_t failures = consecutiveRatchetFailures.fetch_add(1, std::memory_order_relaxed) + 1;
    if (failures >= kRatchetFailureBurstLimit) {
      ratchetCooldownUntilMs.store(nowMs + kRatchetCooldownMs, std::memory_order_relaxed);
    }
    return false;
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
          std::vector<uint8_t> outPlaintext;
          if (tryDecryptInUnsealGrace(
                  static_cast<uint8_t>(mediaType & 0xFF),
                  graceHeader,
                  candidatePacket,
                  buildMediaExtraAad(mediaType),
                  outPlaintext)) {
            if (outPlaintext.size() > outCapacity) return -5;
            if (!outPlaintext.empty()) {
              std::memcpy(outData, outPlaintext.data(), outPlaintext.size());
            }
            *outWritten = outPlaintext.size();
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

    const uint32_t idx = keyIndex.load(std::memory_order_relaxed);
    auto material = keyProvider->getDerivedKey(participantId, idx);
    if (!material) return -3;

    uint64_t ctr = 0;
    if (!allocateNextCounter(0, ctr)) {
      return -7; // Counter space exhausted; never reuse nonce.
    }

    (void)aad;
    (void)aadSize;
    const bool wrapH264 = (mediaType == kMediaTypeVideo) && isH264AnnexB(inData, inSize);
    const auto spsPpsPrefix = wrapH264 ? extractLeadingH264SpsPps(inData, inSize) : std::vector<uint8_t>{};
    const auto extraAad = buildMediaExtraAad(mediaType);

    auto packet = crypto::sframeEncrypt(
        *material,
        idx,
        ctr,
        std::span<const uint8_t>(inData, inSize),
        extraAad);

    if (wrapH264) {
      const uint8_t nalHeader = frameHasH264Idr(inData, inSize) ? 0x65 : 0x41;
      auto escaped = rbspEscape(packet.data(), packet.size());
      const size_t paramLen = spsPpsPrefix.size();
      const size_t total = paramLen + 6 + escaped.size();
      if (total > outCapacity) return -4;
      if (paramLen > 0) {
        std::memcpy(outData, spsPpsPrefix.data(), paramLen);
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

    encryptedFrames.fetch_add(1, std::memory_order_relaxed);
    return 0;
  }

  int decryptRaw(
      int mediaType,
      const uint8_t* inData,
      size_t inSize,
      uint8_t* outData,
      size_t outCapacity,
      size_t* outWritten,
      const uint8_t* aad,
      size_t aadSize) {
    if ((!inData && inSize > 0) || !outData || !outWritten) return -1;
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
          std::vector<uint8_t> outPlaintext;
          if (tryDecryptInUnsealGrace(
                  static_cast<uint8_t>(mediaType & 0xFF),
                  graceHeader,
                  candidatePacket,
                  buildMediaExtraAad(mediaType),
                  outPlaintext)) {
            if (outPlaintext.size() > outCapacity) return -5;
            if (!outPlaintext.empty()) {
              std::memcpy(outData, outPlaintext.data(), outPlaintext.size());
            }
            *outWritten = outPlaintext.size();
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

    (void)aad;
    (void)aadSize;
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

    std::vector<uint8_t> outPlaintext;
    bool missingKey = false;
    if (!decryptPacket(
            static_cast<uint8_t>(mediaType & 0xFF),
            header,
            packet,
            extraAad,
            outPlaintext,
            missingKey)) {
      decryptionFailures.fetch_add(1, std::memory_order_relaxed);
      return missingKey ? -4 : -6;
    }

    if (outPlaintext.size() > outCapacity) {
      return -5;
    }
    if (!outPlaintext.empty()) {
      std::memcpy(outData, outPlaintext.data(), outPlaintext.size());
    }
    *outWritten = outPlaintext.size();
    decryptedFrames.fetch_add(1, std::memory_order_relaxed);
    return 0;
  }

  std::vector<uint8_t> encryptBuffer(std::span<const uint8_t> plaintext, uint64_t requestedCounter) {
    if (!enabled.load(std::memory_order_relaxed)) {
      return std::vector<uint8_t>(plaintext.begin(), plaintext.end());
    }
    const uint32_t idx = keyIndex.load(std::memory_order_relaxed);
    auto material = keyProvider->getDerivedKey(participantId, idx);
    if (!material) {
      throw std::runtime_error("No E2EE key set for participant '" + participantId + "'.");
    }
    uint64_t ctr = 0;
    if (!allocateNextCounter(requestedCounter, ctr)) {
      throw std::overflow_error("FrameCryptor nonce counter exhausted; rotate key or recreate cryptor.");
    }
    auto packet = crypto::sframeEncrypt(*material, idx, ctr, plaintext);
    encryptedFrames.fetch_add(1, std::memory_order_relaxed);
    return packet;
  }

  std::vector<uint8_t> decryptBuffer(std::span<const uint8_t> packet) {
    if (!enabled.load(std::memory_order_relaxed)) {
      return std::vector<uint8_t>(packet.begin(), packet.end());
    }
    crypto::SFrameHeader header{};
    if (!crypto::parseSFrameHeader(packet, header)) {
      decryptionFailures.fetch_add(1, std::memory_order_relaxed);
      throw std::runtime_error("Invalid SFrame header.");
    }

    std::vector<uint8_t> outPlaintext;
    bool missingKey = false;
    if (!decryptPacket(
            static_cast<uint8_t>(kMediaTypeData),
            header,
            packet,
            {},
            outPlaintext,
            missingKey)) {
      decryptionFailures.fetch_add(1, std::memory_order_relaxed);
      if (missingKey) {
        throw std::runtime_error("No E2EE key available for SFrame keyId.");
      }
      throw std::runtime_error(
          "SFrame AES-GCM authentication failed (tampered frame, replay, or wrong key).");
    }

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

std::string HybridFrameCryptor::getParticipantId() {
  return _core->participantId;
}

bool HybridFrameCryptor::getEnabled() {
  return _core->enabled.load(std::memory_order_relaxed);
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
    size_t aadSize) {
  return _core->decryptRaw(mediaType, inData, inSize, outData, outCapacity, outWritten, aad, aadSize);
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
  return _core->opaqueHandle != 0 ? _core->opaqueHandle
                                  : reinterpret_cast<int64_t>(&_core->bridge);
}

int64_t HybridFrameCryptor::getNativeDecryptorHandle() {
  return _core->opaqueHandle != 0 ? _core->opaqueHandle
                                  : reinterpret_cast<int64_t>(&_core->bridge);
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
  _core->clearReplayAndCooldown();
}

} // namespace margelo::nitro::webrtce2ee
