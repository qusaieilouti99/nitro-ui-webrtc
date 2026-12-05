#define __STDC_WANT_LIB_EXT1__ 1

#include <NitroWebRTCE2EE/SFrameCrypto.hpp>

#include <algorithm>
#include <cstring>
#include <limits>
#include <stdexcept>
#include <string.h>

#if defined(__linux__) && !defined(__APPLE__)
#include <strings.h>
#endif

#if !defined(SFRAME_CRYPTO_FORCE_PORTABLE)
#if defined(__aarch64__) && defined(__APPLE__) && defined(__ARM_FEATURE_CRYPTO)
#include <arm_neon.h>
#define NITRO_E2EE_ARM64_APPLE_CRYPTO 1
#elif defined(__aarch64__) && defined(__linux__)
#include <arm_neon.h>
#include <sys/auxv.h>
#if __has_include(<asm/hwcap.h>)
#include <asm/hwcap.h>
#endif
#ifndef HWCAP_AES
#define HWCAP_AES (1UL << 3)
#endif
#ifndef HWCAP_PMULL
#define HWCAP_PMULL (1UL << 4)
#endif
#define NITRO_E2EE_ARM64_LINUX_CRYPTO 1
#endif
#endif

namespace margelo::nitro::webrtce2ee::crypto {

void secureZero(void* ptr, size_t len) noexcept {
  if (!ptr || len == 0) {
    return;
  }
#if defined(__APPLE__)
  (void)::memset_s(ptr, len, 0, len);
#elif (defined(__GLIBC__) && (__GLIBC__ > 2 || (__GLIBC__ == 2 && __GLIBC_MINOR__ >= 25))) || \
    (defined(__ANDROID_API__) && __ANDROID_API__ >= 28)
  ::explicit_bzero(ptr, len);
#else
  volatile uint8_t* p = static_cast<volatile uint8_t*>(ptr);
  while (len--) {
    *p++ = 0;
  }
#if defined(__GNUC__) || defined(__clang__)
  asm volatile("" : : "r"(ptr) : "memory");
#endif
#endif
}

bool constTimeEqual(std::span<const uint8_t> a, std::span<const uint8_t> b) noexcept {
  if (a.size() != b.size()) {
    return false;
  }
  volatile uint8_t diff = 0;
  for (size_t i = 0; i < a.size(); ++i) {
    diff = static_cast<uint8_t>(diff | static_cast<uint8_t>(a[i] ^ b[i]));
  }
#if defined(__GNUC__) || defined(__clang__)
  asm volatile("" : "+r"(diff) : : "memory");
#endif
  return diff == 0;
}

void DerivedKeyMaterial::wipe() noexcept {
  secureZero(aesKey.data(), aesKey.size());
  secureZero(baseSalt.data(), baseSalt.size());
  secureZero(roundKeys.data(), roundKeys.size());
  secureZero(ghashH.data(), ghashH.size());
  if (!rawKey.empty()) {
    secureZero(rawKey.data(), rawKey.size());
    rawKey.clear();
  }
  keyId = 0;
  aesKeySize = 0;
  aesRounds = 0;
  generation = 0;
}

DerivedKeyMaterial::DerivedKeyMaterial(DerivedKeyMaterial&& other) noexcept
    : cipherSuite(other.cipherSuite),
      keyId(other.keyId),
      aesKeySize(other.aesKeySize),
      aesRounds(other.aesRounds),
      aesKey(other.aesKey),
      baseSalt(other.baseSalt),
      roundKeys(other.roundKeys),
      ghashH(other.ghashH),
      rawKey(std::move(other.rawKey)),
      generation(other.generation) {
  other.wipe();
}

DerivedKeyMaterial& DerivedKeyMaterial::operator=(const DerivedKeyMaterial& other) {
  if (this == &other) {
    return *this;
  }
  wipe();
  cipherSuite = other.cipherSuite;
  keyId = other.keyId;
  aesKeySize = other.aesKeySize;
  aesRounds = other.aesRounds;
  aesKey = other.aesKey;
  baseSalt = other.baseSalt;
  roundKeys = other.roundKeys;
  ghashH = other.ghashH;
  rawKey = other.rawKey;
  generation = other.generation;
  return *this;
}

DerivedKeyMaterial& DerivedKeyMaterial::operator=(DerivedKeyMaterial&& other) noexcept {
  if (this == &other) {
    return *this;
  }
  wipe();
  cipherSuite = other.cipherSuite;
  keyId = other.keyId;
  aesKeySize = other.aesKeySize;
  aesRounds = other.aesRounds;
  aesKey = other.aesKey;
  baseSalt = other.baseSalt;
  roundKeys = other.roundKeys;
  ghashH = other.ghashH;
  rawKey = std::move(other.rawKey);
  generation = other.generation;
  other.wipe();
  return *this;
}

DerivedKeyMaterial::~DerivedKeyMaterial() {
  wipe();
}

namespace {

// NIST SP 800-38D Section 5.2.1.1: max plaintext is 2^39 - 256 bits = (2^32 - 2) * 16 bytes.
constexpr uint64_t kMaxGcmPlaintextBytes = ((1ULL << 32) - 2ULL) * 16ULL;
// RFC 5869 Section 2.3: L <= 255 * HashLen.
constexpr size_t kMaxHkdfSha256OutputLen = 255 * kSha256Size;
constexpr size_t kMaxHkdfSha512OutputLen = 255 * kSha512Size;

constexpr uint32_t kSha256K[64] = {
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
};

constexpr uint64_t kSha512K[80] = {
    0x428a2f98d728ae22ULL, 0x7137449123ef65cdULL, 0xb5c0fbcfec4d3b2fULL, 0xe9b5dba58189dbbcULL,
    0x3956c25bf348b538ULL, 0x59f111f1b605d019ULL, 0x923f82a4af194f9bULL, 0xab1c5ed5da6d8118ULL,
    0xd807aa98a3030242ULL, 0x12835b0145706fbeULL, 0x243185be4ee4b28cULL, 0x550c7dc3d5ffb4e2ULL,
    0x72be5d74f27b896fULL, 0x80deb1fe3b1696b1ULL, 0x9bdc06a725c71235ULL, 0xc19bf174cf692694ULL,
    0xe49b69c19ef14ad2ULL, 0xefbe4786384f25e3ULL, 0x0fc19dc68b8cd5b5ULL, 0x240ca1cc77ac9c65ULL,
    0x2de92c6f592b0275ULL, 0x4a7484aa6ea6e483ULL, 0x5cb0a9dcbd41fbd4ULL, 0x76f988da831153b5ULL,
    0x983e5152ee66dfabULL, 0xa831c66d2db43210ULL, 0xb00327c898fb213fULL, 0xbf597fc7beef0ee4ULL,
    0xc6e00bf33da88fc2ULL, 0xd5a79147930aa725ULL, 0x06ca6351e003826fULL, 0x142929670a0e6e70ULL,
    0x27b70a8546d22ffcULL, 0x2e1b21385c26c926ULL, 0x4d2c6dfc5ac42aedULL, 0x53380d139d95b3dfULL,
    0x650a73548baf63deULL, 0x766a0abb3c77b2a8ULL, 0x81c2c92e47edaee6ULL, 0x92722c851482353bULL,
    0xa2bfe8a14cf10364ULL, 0xa81a664bbc423001ULL, 0xc24b8b70d0f89791ULL, 0xc76c51a30654be30ULL,
    0xd192e819d6ef5218ULL, 0xd69906245565a910ULL, 0xf40e35855771202aULL, 0x106aa07032bbd1b8ULL,
    0x19a4c116b8d2d0c8ULL, 0x1e376c085141ab53ULL, 0x2748774cdf8eeb99ULL, 0x34b0bcb5e19b48a8ULL,
    0x391c0cb3c5c95a63ULL, 0x4ed8aa4ae3418acbULL, 0x5b9cca4f7763e373ULL, 0x682e6ff3d6b2b8a3ULL,
    0x748f82ee5defb2fcULL, 0x78a5636f43172f60ULL, 0x84c87814a1f0ab72ULL, 0x8cc702081a6439ecULL,
    0x90befffa23631e28ULL, 0xa4506cebde82bde9ULL, 0xbef9a3f7b2c67915ULL, 0xc67178f2e372532bULL,
    0xca273eceea26619cULL, 0xd186b8c721c0c207ULL, 0xeada7dd6cde0eb1eULL, 0xf57d4f7fee6ed178ULL,
    0x06f067aa72176fbaULL, 0x0a637dc5a2c898a6ULL, 0x113f9804bef90daeULL, 0x1b710b35131c471bULL,
    0x28db77f523047d84ULL, 0x32caab7b40c72493ULL, 0x3c9ebe0a15c9bebcULL, 0x431d67c49c100d4cULL,
    0x4cc5d4becb3e42b6ULL, 0x597f299cfc657e2aULL, 0x5fcb6fab3ad6faecULL, 0x6c44198c4a475817ULL,
};

constexpr uint8_t kRcon[10] = {0x01, 0x02, 0x04, 0x08, 0x10, 0x20, 0x40, 0x80, 0x1b, 0x36};

inline uint32_t rotr32(uint32_t x, uint32_t n) noexcept {
  return (x >> n) | (x << (32 - n));
}

inline uint64_t rotr64(uint64_t x, uint32_t n) noexcept {
  return (x >> n) | (x << (64 - n));
}

inline void storeBE16(uint8_t* p, uint16_t v) noexcept {
  p[0] = static_cast<uint8_t>(v >> 8);
  p[1] = static_cast<uint8_t>(v & 0xff);
}

inline uint32_t loadBE32(const uint8_t* p) noexcept {
  return (static_cast<uint32_t>(p[0]) << 24) |
         (static_cast<uint32_t>(p[1]) << 16) |
         (static_cast<uint32_t>(p[2]) << 8) |
         static_cast<uint32_t>(p[3]);
}

inline void storeBE32(uint8_t* p, uint32_t v) noexcept {
  p[0] = static_cast<uint8_t>(v >> 24);
  p[1] = static_cast<uint8_t>(v >> 16);
  p[2] = static_cast<uint8_t>(v >> 8);
  p[3] = static_cast<uint8_t>(v);
}

inline void storeBE64(uint8_t* p, uint64_t v) noexcept {
  for (int i = 0; i < 8; ++i) {
    p[i] = static_cast<uint8_t>(v >> ((7 - i) * 8));
  }
}

inline uint64_t loadBE64(const uint8_t* p) noexcept {
  uint64_t v = 0;
  for (int i = 0; i < 8; ++i) {
    v = (v << 8) | p[i];
  }
  return v;
}

inline uint8_t xtime(uint8_t x) noexcept {
  return static_cast<uint8_t>((x << 1) ^ (static_cast<uint8_t>(0 - ((x >> 7) & 1u)) & 0x1bu));
}

// ============================================================================
// Constant-Time Bitsliced AES-128 & AES-256 (ZERO lookup tables, ZERO branches)
// ============================================================================
// Processes all 16 state bytes simultaneously as 8 x uint16_t bit-planes in
// GF(2^8) = GF(2)[x] / (x^8 + x^4 + x^3 + x + 1).

inline void gf256BitslicedSquare(const uint16_t a[8], uint16_t out[8]) noexcept {
  out[0] = a[0] ^ a[4] ^ a[6];
  out[1] = a[4] ^ a[6] ^ a[7];
  out[2] = a[1] ^ a[5];
  out[3] = a[4] ^ a[5] ^ a[6] ^ a[7];
  out[4] = a[2] ^ a[4] ^ a[7];
  out[5] = a[5] ^ a[6];
  out[6] = a[3] ^ a[5];
  out[7] = a[6] ^ a[7];
}

inline void gf256BitslicedMul(
    const uint16_t aIn[8],
    const uint16_t b[8],
    uint16_t out[8]) noexcept {
  uint16_t a[8];
  for (int i = 0; i < 8; ++i) {
    a[i] = aIn[i];
    out[i] = 0;
  }
  for (int k = 0; k < 8; ++k) {
    const uint16_t bk = b[k];
    for (int j = 0; j < 8; ++j) {
      out[j] ^= static_cast<uint16_t>(a[j] & bk);
    }
    const uint16_t hi = a[7];
    a[7] = a[6];
    a[6] = a[5];
    a[5] = a[4];
    a[4] = a[3] ^ hi;
    a[3] = a[2] ^ hi;
    a[2] = a[1];
    a[1] = a[0] ^ hi;
    a[0] = hi;
  }
}

void aesSubBytes16ConstantTime(uint8_t state[16]) noexcept {
  uint16_t x[8] = {};
  for (int byteIdx = 0; byteIdx < 16; ++byteIdx) {
    const uint8_t v = state[byteIdx];
    const uint16_t bitPos = static_cast<uint16_t>(1u << byteIdx);
    for (int bit = 0; bit < 8; ++bit) {
      const uint16_t mask = static_cast<uint16_t>(0u - static_cast<uint16_t>((v >> bit) & 1u));
      x[bit] |= static_cast<uint16_t>(bitPos & mask);
    }
  }

  // Compute x^254 in GF(2^8) (= x^-1 for x != 0, and 0 for x == 0) via 7 squarings + 4 muls.
  uint16_t x2[8], x3[8], x6[8], x12[8], x15[8], x30[8], x60[8], x120[8], x240[8], x252[8], inv[8];
  gf256BitslicedSquare(x, x2);
  gf256BitslicedMul(x2, x, x3);
  gf256BitslicedSquare(x3, x6);
  gf256BitslicedSquare(x6, x12);
  gf256BitslicedMul(x12, x3, x15);
  gf256BitslicedSquare(x15, x30);
  gf256BitslicedSquare(x30, x60);
  gf256BitslicedSquare(x60, x120);
  gf256BitslicedSquare(x120, x240);
  gf256BitslicedMul(x240, x12, x252);
  gf256BitslicedMul(x252, x2, inv);

  // AES affine transform: s_i = y_i ^ y_{i+4} ^ y_{i+5} ^ y_{i+6} ^ y_{i+7} ^ c_i (c = 0x63).
  constexpr uint16_t kAll = 0xFFFFu;
  uint16_t s[8];
  s[0] = inv[0] ^ inv[4] ^ inv[5] ^ inv[6] ^ inv[7] ^ kAll;
  s[1] = inv[1] ^ inv[5] ^ inv[6] ^ inv[7] ^ inv[0] ^ kAll;
  s[2] = inv[2] ^ inv[6] ^ inv[7] ^ inv[0] ^ inv[1];
  s[3] = inv[3] ^ inv[7] ^ inv[0] ^ inv[1] ^ inv[2];
  s[4] = inv[4] ^ inv[0] ^ inv[1] ^ inv[2] ^ inv[3];
  s[5] = inv[5] ^ inv[1] ^ inv[2] ^ inv[3] ^ inv[4] ^ kAll;
  s[6] = inv[6] ^ inv[2] ^ inv[3] ^ inv[4] ^ inv[5] ^ kAll;
  s[7] = inv[7] ^ inv[3] ^ inv[4] ^ inv[5] ^ inv[6];

  for (int byteIdx = 0; byteIdx < 16; ++byteIdx) {
    uint8_t outByte = 0;
    for (int bit = 0; bit < 8; ++bit) {
      outByte |= static_cast<uint8_t>(((s[bit] >> byteIdx) & 1u) << bit);
    }
    state[byteIdx] = outByte;
  }
}

void aesSubWord4ConstantTime(uint8_t word[4]) noexcept {
  uint8_t block[16] = {};
  block[0] = word[0];
  block[1] = word[1];
  block[2] = word[2];
  block[3] = word[3];
  aesSubBytes16ConstantTime(block);
  word[0] = block[0];
  word[1] = block[1];
  word[2] = block[2];
  word[3] = block[3];
  secureZero(block, sizeof(block));
}

void expandAes128Key(
    const uint8_t key[kAes128KeySize],
    uint8_t rk[kAes128RoundKeysSize]) noexcept {
  std::memcpy(rk, key, kAes128KeySize);
  size_t bytesGenerated = kAes128KeySize;
  size_t rconIdx = 0;
  uint8_t temp[4] = {};

  while (bytesGenerated < kAes128RoundKeysSize) {
    std::memcpy(temp, rk + bytesGenerated - 4, 4);
    if (bytesGenerated % 16 == 0) {
      const uint8_t t = temp[0];
      temp[0] = temp[1];
      temp[1] = temp[2];
      temp[2] = temp[3];
      temp[3] = t;
      aesSubWord4ConstantTime(temp);
      temp[0] ^= kRcon[rconIdx++];
    }
    for (int i = 0; i < 4; ++i) {
      rk[bytesGenerated] = rk[bytesGenerated - 16] ^ temp[i];
      ++bytesGenerated;
    }
  }
  secureZero(temp, sizeof(temp));
}

void expandAes256Key(
    const uint8_t key[kAes256KeySize],
    uint8_t rk[kAes256RoundKeysSize]) noexcept {
  std::memcpy(rk, key, kAes256KeySize);
  size_t bytesGenerated = kAes256KeySize;
  size_t rconIdx = 0;
  uint8_t temp[4] = {};

  while (bytesGenerated < kAes256RoundKeysSize) {
    std::memcpy(temp, rk + bytesGenerated - 4, 4);
    if (bytesGenerated % 32 == 0) {
      const uint8_t t = temp[0];
      temp[0] = temp[1];
      temp[1] = temp[2];
      temp[2] = temp[3];
      temp[3] = t;
      aesSubWord4ConstantTime(temp);
      temp[0] ^= kRcon[rconIdx++];
    } else if (bytesGenerated % 32 == 16) {
      aesSubWord4ConstantTime(temp);
    }
    for (int i = 0; i < 4; ++i) {
      rk[bytesGenerated] = rk[bytesGenerated - 32] ^ temp[i];
      ++bytesGenerated;
    }
  }
  secureZero(temp, sizeof(temp));
}

void aesEncryptBlockPortable(
    const uint8_t* rk,
    int numRounds,
    const uint8_t in[16],
    uint8_t out[16]) noexcept {
  uint8_t s[16];
  for (int i = 0; i < 16; ++i) {
    s[i] = in[i] ^ rk[i];
  }

  for (int round = 1; round <= numRounds; ++round) {
    aesSubBytes16ConstantTime(s);

    uint8_t tmp = s[1];
    s[1] = s[5];
    s[5] = s[9];
    s[9] = s[13];
    s[13] = tmp;
    std::swap(s[2], s[10]);
    std::swap(s[6], s[14]);
    tmp = s[15];
    s[15] = s[11];
    s[11] = s[7];
    s[7] = s[3];
    s[3] = tmp;

    if (round < numRounds) {
      for (int c = 0; c < 4; ++c) {
        const int i = c * 4;
        const uint8_t a0 = s[i];
        const uint8_t a1 = s[i + 1];
        const uint8_t a2 = s[i + 2];
        const uint8_t a3 = s[i + 3];
        const uint8_t t = a0 ^ a1 ^ a2 ^ a3;
        s[i] = a0 ^ t ^ xtime(a0 ^ a1);
        s[i + 1] = a1 ^ t ^ xtime(a1 ^ a2);
        s[i + 2] = a2 ^ t ^ xtime(a2 ^ a3);
        s[i + 3] = a3 ^ t ^ xtime(a3 ^ a0);
      }
    }

    const uint8_t* roundKey = rk + round * 16;
    for (int i = 0; i < 16; ++i) {
      s[i] ^= roundKey[i];
    }
  }

  std::memcpy(out, s, 16);
  secureZero(s, sizeof(s));
}

// Constant-time branchless multiplication in GF(2^128) for NIST SP 800-38D.
void gf128MulPortable(const uint8_t X[16], const uint8_t Y[16], uint8_t Z[16]) noexcept {
  uint64_t zh = 0;
  uint64_t zl = 0;
  uint64_t vh = loadBE64(Y);
  uint64_t vl = loadBE64(Y + 8);

  for (int i = 0; i < 16; ++i) {
    const uint8_t b = X[i];
    for (int bit = 7; bit >= 0; --bit) {
      const uint64_t mask = 0ULL - static_cast<uint64_t>((b >> bit) & 1u);
      zh ^= vh & mask;
      zl ^= vl & mask;

      const uint64_t rmask = 0ULL - (vl & 1ULL);
      vl = (vl >> 1) | (vh << 63);
      vh = (vh >> 1) ^ (0xe100000000000000ULL & rmask);
    }
  }
  storeBE64(Z, zh);
  storeBE64(Z + 8, zl);
}

void ghashUpdatePortable(const uint8_t H[16], uint8_t Y[16], std::span<const uint8_t> data) noexcept {
  size_t offset = 0;
  while (offset < data.size()) {
    const size_t chunk = std::min<size_t>(16, data.size() - offset);
    for (size_t i = 0; i < chunk; ++i) {
      Y[i] ^= data[offset + i];
    }
    uint8_t next[16];
    gf128MulPortable(Y, H, next);
    std::memcpy(Y, next, 16);
    offset += chunk;
  }
}

// ============================================================================
// Hardware ARMv8 Cryptography Extensions (AES-128/256 + PMULL) Fast Path
// ============================================================================
#if defined(NITRO_E2EE_ARM64_APPLE_CRYPTO) || defined(NITRO_E2EE_ARM64_LINUX_CRYPTO)

#if defined(NITRO_E2EE_ARM64_LINUX_CRYPTO)
#define NITRO_ARM64_CRYPTO_ATTR __attribute__((target("+crypto")))
inline bool hasArm64Crypto() noexcept {
  static const bool supported = []() {
    const unsigned long hwcap = ::getauxval(AT_HWCAP);
    return (hwcap & (HWCAP_AES | HWCAP_PMULL)) == (HWCAP_AES | HWCAP_PMULL);
  }();
  return supported;
}
#else
#define NITRO_ARM64_CRYPTO_ATTR
inline constexpr bool hasArm64Crypto() noexcept {
  return true;
}
#endif

NITRO_ARM64_CRYPTO_ATTR
void aesEncryptBlockArm64(
    const uint8_t* rk,
    int numRounds,
    const uint8_t in[16],
    uint8_t out[16]) noexcept {
  uint8x16_t s = vld1q_u8(in);
  for (int r = 0; r < numRounds - 1; ++r) {
    s = vaeseq_u8(s, vld1q_u8(rk + r * 16));
    s = vaesmcq_u8(s);
  }
  s = vaeseq_u8(s, vld1q_u8(rk + (numRounds - 1) * 16));
  s = veorq_u8(s, vld1q_u8(rk + numRounds * 16));
  vst1q_u8(out, s);
}

// Multiplies two bit-reflected GF(2^128) elements (where bit k of lane0/lane1 is x^k)
// modulo P(x) = x^128 + x^7 + x^2 + x + 1 (0x87) using ARMv8 PMULL.
NITRO_ARM64_CRYPTO_ATTR
inline uint8x16_t gf128MulReflectedArm64(uint8x16_t a, uint8x16_t b) noexcept {
  const poly64_t a0 = static_cast<poly64_t>(vgetq_lane_u64(vreinterpretq_u64_u8(a), 0));
  const poly64_t a1 = static_cast<poly64_t>(vgetq_lane_u64(vreinterpretq_u64_u8(a), 1));
  const poly64_t b0 = static_cast<poly64_t>(vgetq_lane_u64(vreinterpretq_u64_u8(b), 0));
  const poly64_t b1 = static_cast<poly64_t>(vgetq_lane_u64(vreinterpretq_u64_u8(b), 1));

  const uint64x2_t lo = vreinterpretq_u64_p128(vmull_p64(a0, b0));
  const uint64x2_t hi = vreinterpretq_u64_p128(vmull_p64(a1, b1));
  const uint64x2_t midRaw = vreinterpretq_u64_p128(vmull_p64(a0 ^ a1, b0 ^ b1));
  const uint64x2_t mid = veorq_u64(veorq_u64(midRaw, lo), hi);

  uint64_t p0 = vgetq_lane_u64(lo, 0);
  uint64_t p1 = vgetq_lane_u64(lo, 1) ^ vgetq_lane_u64(mid, 0);
  uint64_t p2 = vgetq_lane_u64(hi, 0) ^ vgetq_lane_u64(mid, 1);
  const uint64_t p3 = vgetq_lane_u64(hi, 1);

  // Reduce p3 * x^192 -> (p3 * 0x87) * x^64.
  const uint64x2_t r3 = vreinterpretq_u64_p128(vmull_p64(static_cast<poly64_t>(p3), 0x87));
  p1 ^= vgetq_lane_u64(r3, 0);
  p2 ^= vgetq_lane_u64(r3, 1);

  // Reduce p2 * x^128 -> p2 * 0x87.
  const uint64x2_t r2 = vreinterpretq_u64_p128(vmull_p64(static_cast<poly64_t>(p2), 0x87));
  p0 ^= vgetq_lane_u64(r2, 0);
  p1 ^= vgetq_lane_u64(r2, 1);

  uint64x2_t res = vsetq_lane_u64(p0, vdupq_n_u64(0), 0);
  res = vsetq_lane_u64(p1, res, 1);
  return vreinterpretq_u8_u64(res);
}

NITRO_ARM64_CRYPTO_ATTR
void ghashUpdateArm64(const uint8_t H[16], uint8_t Y[16], std::span<const uint8_t> data) noexcept {
  if (data.empty()) {
    return;
  }
  const uint8x16_t hRef = vrbitq_u8(vld1q_u8(H));
  uint8x16_t yRef = vrbitq_u8(vld1q_u8(Y));

  size_t offset = 0;
  while (offset + 16 <= data.size()) {
    const uint8x16_t blkRef = vrbitq_u8(vld1q_u8(data.data() + offset));
    yRef = gf128MulReflectedArm64(veorq_u8(yRef, blkRef), hRef);
    offset += 16;
  }
  if (offset < data.size()) {
    uint8_t tail[16] = {};
    std::memcpy(tail, data.data() + offset, data.size() - offset);
    const uint8x16_t blkRef = vrbitq_u8(vld1q_u8(tail));
    yRef = gf128MulReflectedArm64(veorq_u8(yRef, blkRef), hRef);
  }
  vst1q_u8(Y, vrbitq_u8(yRef));
}

template <int NumRounds>
NITRO_ARM64_CRYPTO_ATTR
void gctrApplyArm64Rounds(
    const uint8_t* rk,
    const uint8_t J0[16],
    std::span<const uint8_t> input,
    uint8_t* output) noexcept {
  uint8x16_t rks[NumRounds + 1];
  for (int r = 0; r <= NumRounds; ++r) {
    rks[r] = vld1q_u8(rk + r * 16);
  }

  uint8_t ctr[16];
  std::memcpy(ctr, J0, 16);
  uint32_t counter = loadBE32(ctr + 12);

  size_t offset = 0;
  // 4-way interleaved AES CTR pipeline to saturate ARMv8 crypto execution ports.
  while (offset + 64 <= input.size()) {
    uint8_t c0[16], c1[16], c2[16], c3[16];
    std::memcpy(c0, ctr, 12); storeBE32(c0 + 12, ++counter);
    std::memcpy(c1, ctr, 12); storeBE32(c1 + 12, ++counter);
    std::memcpy(c2, ctr, 12); storeBE32(c2 + 12, ++counter);
    std::memcpy(c3, ctr, 12); storeBE32(c3 + 12, ++counter);

    uint8x16_t s0 = vld1q_u8(c0);
    uint8x16_t s1 = vld1q_u8(c1);
    uint8x16_t s2 = vld1q_u8(c2);
    uint8x16_t s3 = vld1q_u8(c3);

    for (int r = 0; r < NumRounds - 1; ++r) {
      s0 = vaesmcq_u8(vaeseq_u8(s0, rks[r]));
      s1 = vaesmcq_u8(vaeseq_u8(s1, rks[r]));
      s2 = vaesmcq_u8(vaeseq_u8(s2, rks[r]));
      s3 = vaesmcq_u8(vaeseq_u8(s3, rks[r]));
    }
    s0 = veorq_u8(vaeseq_u8(s0, rks[NumRounds - 1]), rks[NumRounds]);
    s1 = veorq_u8(vaeseq_u8(s1, rks[NumRounds - 1]), rks[NumRounds]);
    s2 = veorq_u8(vaeseq_u8(s2, rks[NumRounds - 1]), rks[NumRounds]);
    s3 = veorq_u8(vaeseq_u8(s3, rks[NumRounds - 1]), rks[NumRounds]);

    vst1q_u8(output + offset + 0, veorq_u8(vld1q_u8(input.data() + offset + 0), s0));
    vst1q_u8(output + offset + 16, veorq_u8(vld1q_u8(input.data() + offset + 16), s1));
    vst1q_u8(output + offset + 32, veorq_u8(vld1q_u8(input.data() + offset + 32), s2));
    vst1q_u8(output + offset + 48, veorq_u8(vld1q_u8(input.data() + offset + 48), s3));
    offset += 64;
  }

  while (offset < input.size()) {
    storeBE32(ctr + 12, ++counter);
    uint8x16_t s = vld1q_u8(ctr);
    for (int r = 0; r < NumRounds - 1; ++r) {
      s = vaesmcq_u8(vaeseq_u8(s, rks[r]));
    }
    s = veorq_u8(vaeseq_u8(s, rks[NumRounds - 1]), rks[NumRounds]);

    const size_t chunk = std::min<size_t>(16, input.size() - offset);
    if (chunk == 16) {
      vst1q_u8(output + offset, veorq_u8(vld1q_u8(input.data() + offset), s));
    } else {
      uint8_t ks[16];
      vst1q_u8(ks, s);
      for (size_t i = 0; i < chunk; ++i) {
        output[offset + i] = input[offset + i] ^ ks[i];
      }
      secureZero(ks, sizeof(ks));
    }
    offset += chunk;
  }

  secureZero(ctr, sizeof(ctr));
}

NITRO_ARM64_CRYPTO_ATTR
void gctrApplyArm64(
    const uint8_t* rk,
    int numRounds,
    const uint8_t J0[16],
    std::span<const uint8_t> input,
    uint8_t* output) noexcept {
  if (numRounds == 10) {
    gctrApplyArm64Rounds<10>(rk, J0, input, output);
  } else {
    gctrApplyArm64Rounds<14>(rk, J0, input, output);
  }
}
#endif

// ============================================================================
// Unified Dispatchers (ARMv8 HW when available, constant-time portable fallback)
// ============================================================================

inline void aesEncryptBlock(
    const uint8_t* rk,
    int numRounds,
    const uint8_t in[16],
    uint8_t out[16]) noexcept {
#if defined(NITRO_E2EE_ARM64_APPLE_CRYPTO) || defined(NITRO_E2EE_ARM64_LINUX_CRYPTO)
  if (hasArm64Crypto()) {
    aesEncryptBlockArm64(rk, numRounds, in, out);
    return;
  }
#endif
  aesEncryptBlockPortable(rk, numRounds, in, out);
}

inline void ghashUpdate(const uint8_t H[16], uint8_t Y[16], std::span<const uint8_t> data) noexcept {
#if defined(NITRO_E2EE_ARM64_APPLE_CRYPTO) || defined(NITRO_E2EE_ARM64_LINUX_CRYPTO)
  if (hasArm64Crypto()) {
    ghashUpdateArm64(H, Y, data);
    return;
  }
#endif
  ghashUpdatePortable(H, Y, data);
}

void gctrApply(
    const uint8_t* rk,
    int numRounds,
    const uint8_t J0[16],
    std::span<const uint8_t> input,
    uint8_t* output) {
  if (static_cast<uint64_t>(input.size()) > kMaxGcmPlaintextBytes) {
    throw std::invalid_argument("AES-GCM plaintext exceeds NIST SP 800-38D maximum length.");
  }
#if defined(NITRO_E2EE_ARM64_APPLE_CRYPTO) || defined(NITRO_E2EE_ARM64_LINUX_CRYPTO)
  if (hasArm64Crypto()) {
    gctrApplyArm64(rk, numRounds, J0, input, output);
    return;
  }
#endif
  uint8_t ctr[16];
  std::memcpy(ctr, J0, 16);
  uint32_t counter = loadBE32(ctr + 12);

  uint8_t keystream[16] = {};
  size_t offset = 0;
  while (offset < input.size()) {
    ++counter;
    storeBE32(ctr + 12, counter);
    aesEncryptBlockPortable(rk, numRounds, ctr, keystream);
    const size_t chunk = std::min<size_t>(16, input.size() - offset);
    for (size_t i = 0; i < chunk; ++i) {
      output[offset + i] = input[offset + i] ^ keystream[i];
    }
    offset += chunk;
  }
  secureZero(keystream, sizeof(keystream));
  secureZero(ctr, sizeof(ctr));
}

void gcmComputeTag(
    const uint8_t* rk,
    int numRounds,
    const uint8_t H[16],
    const uint8_t J0[16],
    std::span<const uint8_t> aad,
    std::span<const uint8_t> ciphertext,
    uint8_t outTag[16]) {
  if (static_cast<uint64_t>(aad.size()) > (std::numeric_limits<uint64_t>::max() / 8ULL) ||
      static_cast<uint64_t>(ciphertext.size()) > kMaxGcmPlaintextBytes) {
    throw std::invalid_argument("AES-GCM AAD or ciphertext exceeds maximum supported length.");
  }

  uint8_t S[16] = {};
  ghashUpdate(H, S, aad);
  ghashUpdate(H, S, ciphertext);

  uint8_t lenBlock[16];
  storeBE64(lenBlock, static_cast<uint64_t>(aad.size()) * 8ULL);
  storeBE64(lenBlock + 8, static_cast<uint64_t>(ciphertext.size()) * 8ULL);
  ghashUpdate(H, S, lenBlock);

  uint8_t encJ0[16];
  aesEncryptBlock(rk, numRounds, J0, encJ0);
  for (int i = 0; i < 16; ++i) {
    outTag[i] = S[i] ^ encJ0[i];
  }
  secureZero(S, sizeof(S));
  secureZero(encJ0, sizeof(encJ0));
}

std::vector<uint8_t> aesGcmEncryptWithSchedule(
    const uint8_t* rk,
    int numRounds,
    const uint8_t H[16],
    const std::array<uint8_t, kGcmNonceSize>& nonce,
    std::span<const uint8_t> aad,
    std::span<const uint8_t> plaintext) {
  if (numRounds != 10 && numRounds != 14) {
    throw std::invalid_argument("Unsupported AES round count (expected 10 or 14).");
  }
  uint8_t J0[16] = {};
  std::memcpy(J0, nonce.data(), kGcmNonceSize);
  J0[15] = 1;

  std::vector<uint8_t> out(plaintext.size() + kGcmTagSize);
  gctrApply(rk, numRounds, J0, plaintext, out.data());
  gcmComputeTag(
      rk,
      numRounds,
      H,
      J0,
      aad,
      std::span<const uint8_t>(out.data(), plaintext.size()),
      out.data() + plaintext.size());
  secureZero(J0, sizeof(J0));
  return out;
}

bool aesGcmDecryptWithSchedule(
    const uint8_t* rk,
    int numRounds,
    const uint8_t H[16],
    const std::array<uint8_t, kGcmNonceSize>& nonce,
    std::span<const uint8_t> aad,
    std::span<const uint8_t> ciphertextAndTag,
    std::vector<uint8_t>& outPlaintext) {
  if (numRounds != 10 && numRounds != 14) {
    return false;
  }
  if (ciphertextAndTag.size() < kGcmTagSize) {
    return false;
  }
  const size_t ctLen = ciphertextAndTag.size() - kGcmTagSize;
  if (static_cast<uint64_t>(ctLen) > kMaxGcmPlaintextBytes) {
    return false;
  }

  uint8_t J0[16] = {};
  std::memcpy(J0, nonce.data(), kGcmNonceSize);
  J0[15] = 1;

  uint8_t expectedTag[16] = {};
  gcmComputeTag(rk, numRounds, H, J0, aad, ciphertextAndTag.subspan(0, ctLen), expectedTag);

  const bool tagOk = constTimeEqual(
      std::span<const uint8_t>(expectedTag, kGcmTagSize),
      ciphertextAndTag.subspan(ctLen, kGcmTagSize));
  secureZero(expectedTag, sizeof(expectedTag));
  if (!tagOk) {
    secureZero(J0, sizeof(J0));
    return false;
  }

  outPlaintext.resize(ctLen);
  gctrApply(rk, numRounds, J0, ciphertextAndTag.subspan(0, ctLen), outPlaintext.data());
  secureZero(J0, sizeof(J0));
  return true;
}

// RFC 9605 Section 4.4.3 / 4.5: nonce = sframe_salt XOR BE96(CTR).
std::array<uint8_t, kGcmNonceSize> buildSFrameNonce(
    const std::array<uint8_t, kGcmNonceSize>& baseSalt,
    uint64_t frameCounter) noexcept {
  std::array<uint8_t, kGcmNonceSize> nonce = baseSalt;
  for (int i = 0; i < 8; ++i) {
    nonce[kGcmNonceSize - 1 - i] ^= static_cast<uint8_t>((frameCounter >> (i * 8)) & 0xff);
  }
  return nonce;
}

size_t minimalByteCount(uint64_t value) noexcept {
  size_t len = 1;
  while (len < 8 && (value >> (len * 8)) != 0) {
    ++len;
  }
  return len;
}

std::array<uint8_t, kSha256Size> hkdfExtractSha256(
    std::span<const uint8_t> salt,
    std::span<const uint8_t> ikm) {
  std::array<uint8_t, kSha256Size> zeroSalt{};
  const std::span<const uint8_t> effectiveSalt =
      salt.empty() ? std::span<const uint8_t>(zeroSalt) : salt;
  return hmacSha256(effectiveSalt, ikm);
}

std::vector<uint8_t> hkdfExpandSha256(
    const std::array<uint8_t, kSha256Size>& prk,
    std::span<const uint8_t> info,
    size_t outputLen) {
  if (outputLen > kMaxHkdfSha256OutputLen) {
    throw std::invalid_argument("HKDF-SHA256 output length exceeds RFC 5869 maximum (255 * 32).");
  }
  if (outputLen == 0) {
    return {};
  }

  std::vector<uint8_t> okm;
  okm.reserve(outputLen);
  std::array<uint8_t, kSha256Size> prev{};
  size_t prevLen = 0;
  uint8_t counter = 1;

  std::vector<uint8_t> input;
  input.reserve(kSha256Size + info.size() + 1);

  while (okm.size() < outputLen) {
    input.clear();
    input.insert(input.end(), prev.begin(), prev.begin() + prevLen);
    input.insert(input.end(), info.begin(), info.end());
    input.push_back(counter++);
    prev = hmacSha256(prk, input);
    prevLen = kSha256Size;
    const size_t take = std::min(kSha256Size, outputLen - okm.size());
    okm.insert(okm.end(), prev.begin(), prev.begin() + take);
  }

  secureZero(prev.data(), prev.size());
  if (!input.empty()) {
    secureZero(input.data(), input.size());
  }
  return okm;
}

std::array<uint8_t, kSha512Size> hkdfExtractSha512(
    std::span<const uint8_t> salt,
    std::span<const uint8_t> ikm) {
  std::array<uint8_t, kSha512Size> zeroSalt{};
  const std::span<const uint8_t> effectiveSalt =
      salt.empty() ? std::span<const uint8_t>(zeroSalt) : salt;
  return hmacSha512(effectiveSalt, ikm);
}

std::vector<uint8_t> hkdfExpandSha512(
    const std::array<uint8_t, kSha512Size>& prk,
    std::span<const uint8_t> info,
    size_t outputLen) {
  if (outputLen > kMaxHkdfSha512OutputLen) {
    throw std::invalid_argument("HKDF-SHA512 output length exceeds RFC 5869 maximum (255 * 64).");
  }
  if (outputLen == 0) {
    return {};
  }

  std::vector<uint8_t> okm;
  okm.reserve(outputLen);
  std::array<uint8_t, kSha512Size> prev{};
  size_t prevLen = 0;
  uint8_t counter = 1;

  std::vector<uint8_t> input;
  input.reserve(kSha512Size + info.size() + 1);

  while (okm.size() < outputLen) {
    input.clear();
    input.insert(input.end(), prev.begin(), prev.begin() + prevLen);
    input.insert(input.end(), info.begin(), info.end());
    input.push_back(counter++);
    prev = hmacSha512(prk, input);
    prevLen = kSha512Size;
    const size_t take = std::min(kSha512Size, outputLen - okm.size());
    okm.insert(okm.end(), prev.begin(), prev.begin() + take);
  }

  secureZero(prev.data(), prev.size());
  if (!input.empty()) {
    secureZero(input.data(), input.size());
  }
  return okm;
}

} // namespace

// ============================================================================
// SHA-256 / HMAC-SHA256 / HKDF-SHA256
// ============================================================================

std::array<uint8_t, kSha256Size> sha256(std::span<const uint8_t> data) {
  constexpr size_t kMaxSha256Input =
      std::min<size_t>(std::numeric_limits<size_t>::max() - 72,
                       static_cast<size_t>(std::numeric_limits<uint64_t>::max() / 8ULL));
  if (data.size() > kMaxSha256Input) {
    throw std::invalid_argument("SHA-256 input size overflow.");
  }

  uint32_t h[8] = {
      0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
      0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
  };

  const uint64_t bitLen = static_cast<uint64_t>(data.size()) * 8ULL;
  const size_t totalLen = ((data.size() + 9 + 63) / 64) * 64;
  std::vector<uint8_t> padded(totalLen, 0);
  if (!data.empty()) {
    std::memcpy(padded.data(), data.data(), data.size());
  }
  padded[data.size()] = 0x80;
  storeBE64(padded.data() + totalLen - 8, bitLen);

  uint32_t w[64] = {};
  for (size_t offset = 0; offset < totalLen; offset += 64) {
    for (int i = 0; i < 16; ++i) {
      w[i] = loadBE32(padded.data() + offset + i * 4);
    }
    for (int i = 16; i < 64; ++i) {
      const uint32_t s0 = rotr32(w[i - 15], 7) ^ rotr32(w[i - 15], 18) ^ (w[i - 15] >> 3);
      const uint32_t s1 = rotr32(w[i - 2], 17) ^ rotr32(w[i - 2], 19) ^ (w[i - 2] >> 10);
      w[i] = w[i - 16] + s0 + w[i - 7] + s1;
    }

    uint32_t a = h[0], b = h[1], c = h[2], d = h[3];
    uint32_t e = h[4], f = h[5], g = h[6], hh = h[7];

    for (int i = 0; i < 64; ++i) {
      const uint32_t S1 = rotr32(e, 6) ^ rotr32(e, 11) ^ rotr32(e, 25);
      const uint32_t ch = (e & f) ^ ((~e) & g);
      const uint32_t temp1 = hh + S1 + ch + kSha256K[i] + w[i];
      const uint32_t S0 = rotr32(a, 2) ^ rotr32(a, 13) ^ rotr32(a, 22);
      const uint32_t maj = (a & b) ^ (a & c) ^ (b & c);
      const uint32_t temp2 = S0 + maj;

      hh = g; g = f; f = e; e = d + temp1;
      d = c; c = b; b = a; a = temp1 + temp2;
    }

    h[0] += a; h[1] += b; h[2] += c; h[3] += d;
    h[4] += e; h[5] += f; h[6] += g; h[7] += hh;
  }

  std::array<uint8_t, kSha256Size> out{};
  for (int i = 0; i < 8; ++i) {
    storeBE32(out.data() + i * 4, h[i]);
  }
  secureZero(h, sizeof(h));
  secureZero(w, sizeof(w));
  secureZero(padded.data(), padded.size());
  return out;
}

std::array<uint8_t, kSha256Size> hmacSha256(
    std::span<const uint8_t> key,
    std::span<const uint8_t> data) {
  std::array<uint8_t, 64> blockKey{};
  if (key.size() > 64) {
    auto hashed = sha256(key);
    std::memcpy(blockKey.data(), hashed.data(), kSha256Size);
    secureZero(hashed.data(), hashed.size());
  } else if (!key.empty()) {
    std::memcpy(blockKey.data(), key.data(), key.size());
  }

  std::vector<uint8_t> inner(64 + data.size());
  for (size_t i = 0; i < 64; ++i) {
    inner[i] = blockKey[i] ^ 0x36;
  }
  if (!data.empty()) {
    std::memcpy(inner.data() + 64, data.data(), data.size());
  }
  auto innerHash = sha256(inner);

  std::array<uint8_t, 64 + kSha256Size> outer{};
  for (size_t i = 0; i < 64; ++i) {
    outer[i] = blockKey[i] ^ 0x5c;
  }
  std::memcpy(outer.data() + 64, innerHash.data(), kSha256Size);
  auto result = sha256(outer);

  secureZero(blockKey.data(), blockKey.size());
  secureZero(inner.data(), inner.size());
  secureZero(innerHash.data(), innerHash.size());
  secureZero(outer.data(), outer.size());
  return result;
}

std::vector<uint8_t> hkdfSha256(
    std::span<const uint8_t> ikm,
    std::span<const uint8_t> salt,
    std::span<const uint8_t> info,
    size_t outputLen) {
  if (outputLen > kMaxHkdfSha256OutputLen) {
    throw std::invalid_argument("HKDF-SHA256 output length exceeds RFC 5869 maximum (255 * 32).");
  }
  if (outputLen == 0) {
    return {};
  }
  auto prk = hkdfExtractSha256(salt, ikm);
  auto okm = hkdfExpandSha256(prk, info, outputLen);
  secureZero(prk.data(), prk.size());
  return okm;
}

// ============================================================================
// SHA-512 / HMAC-SHA512 / HKDF-SHA512 (RFC 6234 / RFC 2104 / RFC 5869)
// ============================================================================

std::array<uint8_t, kSha512Size> sha512(std::span<const uint8_t> data) {
  constexpr size_t kMaxSha512Input = std::numeric_limits<size_t>::max() - 144;
  if (data.size() > kMaxSha512Input) {
    throw std::invalid_argument("SHA-512 input size overflow.");
  }

  uint64_t h[8] = {
      0x6a09e667f3bcc908ULL, 0xbb67ae8584caa73bULL, 0x3c6ef372fe94f82bULL, 0xa54ff53a5f1d36f1ULL,
      0x510e527fade682d1ULL, 0x9b05688c2b3e6c1fULL, 0x1f83d9abfb41bd6bULL, 0x5be0cd19137e2179ULL,
  };

  const uint64_t bitLenHi = static_cast<uint64_t>(data.size()) >> 61;
  const uint64_t bitLenLo = static_cast<uint64_t>(data.size()) << 3;
  const size_t totalLen = ((data.size() + 17 + 127) / 128) * 128;
  std::vector<uint8_t> padded(totalLen, 0);
  if (!data.empty()) {
    std::memcpy(padded.data(), data.data(), data.size());
  }
  padded[data.size()] = 0x80;
  storeBE64(padded.data() + totalLen - 16, bitLenHi);
  storeBE64(padded.data() + totalLen - 8, bitLenLo);

  uint64_t w[80] = {};
  for (size_t offset = 0; offset < totalLen; offset += 128) {
    for (int i = 0; i < 16; ++i) {
      w[i] = loadBE64(padded.data() + offset + i * 8);
    }
    for (int i = 16; i < 80; ++i) {
      const uint64_t s0 = rotr64(w[i - 15], 1) ^ rotr64(w[i - 15], 8) ^ (w[i - 15] >> 7);
      const uint64_t s1 = rotr64(w[i - 2], 19) ^ rotr64(w[i - 2], 61) ^ (w[i - 2] >> 6);
      w[i] = w[i - 16] + s0 + w[i - 7] + s1;
    }

    uint64_t a = h[0], b = h[1], c = h[2], d = h[3];
    uint64_t e = h[4], f = h[5], g = h[6], hh = h[7];

    for (int i = 0; i < 80; ++i) {
      const uint64_t S1 = rotr64(e, 14) ^ rotr64(e, 18) ^ rotr64(e, 41);
      const uint64_t ch = (e & f) ^ ((~e) & g);
      const uint64_t temp1 = hh + S1 + ch + kSha512K[i] + w[i];
      const uint64_t S0 = rotr64(a, 28) ^ rotr64(a, 34) ^ rotr64(a, 39);
      const uint64_t maj = (a & b) ^ (a & c) ^ (b & c);
      const uint64_t temp2 = S0 + maj;

      hh = g; g = f; f = e; e = d + temp1;
      d = c; c = b; b = a; a = temp1 + temp2;
    }

    h[0] += a; h[1] += b; h[2] += c; h[3] += d;
    h[4] += e; h[5] += f; h[6] += g; h[7] += hh;
  }

  std::array<uint8_t, kSha512Size> out{};
  for (int i = 0; i < 8; ++i) {
    storeBE64(out.data() + i * 8, h[i]);
  }
  secureZero(h, sizeof(h));
  secureZero(w, sizeof(w));
  secureZero(padded.data(), padded.size());
  return out;
}

std::array<uint8_t, kSha512Size> hmacSha512(
    std::span<const uint8_t> key,
    std::span<const uint8_t> data) {
  constexpr size_t kSha512BlockSize = 128;
  std::array<uint8_t, kSha512BlockSize> blockKey{};
  if (key.size() > kSha512BlockSize) {
    auto hashed = sha512(key);
    std::memcpy(blockKey.data(), hashed.data(), kSha512Size);
    secureZero(hashed.data(), hashed.size());
  } else if (!key.empty()) {
    std::memcpy(blockKey.data(), key.data(), key.size());
  }

  std::vector<uint8_t> inner(kSha512BlockSize + data.size());
  for (size_t i = 0; i < kSha512BlockSize; ++i) {
    inner[i] = blockKey[i] ^ 0x36;
  }
  if (!data.empty()) {
    std::memcpy(inner.data() + kSha512BlockSize, data.data(), data.size());
  }
  auto innerHash = sha512(inner);

  std::array<uint8_t, kSha512BlockSize + kSha512Size> outer{};
  for (size_t i = 0; i < kSha512BlockSize; ++i) {
    outer[i] = blockKey[i] ^ 0x5c;
  }
  std::memcpy(outer.data() + kSha512BlockSize, innerHash.data(), kSha512Size);
  auto result = sha512(outer);

  secureZero(blockKey.data(), blockKey.size());
  secureZero(inner.data(), inner.size());
  secureZero(innerHash.data(), innerHash.size());
  secureZero(outer.data(), outer.size());
  return result;
}

std::vector<uint8_t> hkdfSha512(
    std::span<const uint8_t> ikm,
    std::span<const uint8_t> salt,
    std::span<const uint8_t> info,
    size_t outputLen) {
  if (outputLen > kMaxHkdfSha512OutputLen) {
    throw std::invalid_argument("HKDF-SHA512 output length exceeds RFC 5869 maximum (255 * 64).");
  }
  if (outputLen == 0) {
    return {};
  }
  auto prk = hkdfExtractSha512(salt, ikm);
  auto okm = hkdfExpandSha512(prk, info, outputLen);
  secureZero(prk.data(), prk.size());
  return okm;
}

// ============================================================================
// IETF RFC 9605 Section 4.4.2 Key Derivation & Forward Ratcheting
// ============================================================================

DerivedKeyMaterial deriveSFrameMaterial(
    std::span<const uint8_t> rawKey,
    uint64_t keyId,
    CipherSuiteId cipherSuite,
    uint64_t generation) {
  constexpr std::string_view kKeyPrefix = "SFrame 1.0 Secret key ";
  constexpr std::string_view kSaltPrefix = "SFrame 1.0 Secret salt ";

  std::array<uint8_t, 22 + 8 + 2> keyLabel{};
  std::memcpy(keyLabel.data(), kKeyPrefix.data(), kKeyPrefix.size());
  storeBE64(keyLabel.data() + 22, keyId);
  storeBE16(keyLabel.data() + 30, static_cast<uint16_t>(cipherSuite));

  std::array<uint8_t, 23 + 8 + 2> saltLabel{};
  std::memcpy(saltLabel.data(), kSaltPrefix.data(), kSaltPrefix.size());
  storeBE64(saltLabel.data() + 23, keyId);
  storeBE16(saltLabel.data() + 31, static_cast<uint16_t>(cipherSuite));

  const size_t keySize = cipherSuiteKeySize(cipherSuite);
  const int aesRounds = cipherSuiteAesRounds(cipherSuite);

  std::vector<uint8_t> derivedKey;
  std::vector<uint8_t> derivedSalt;

  if (cipherSuite == CipherSuiteId::AES_128_GCM_SHA256_128) {
    auto sframeSecret = hkdfExtractSha256({}, rawKey);
    derivedKey = hkdfExpandSha256(sframeSecret, keyLabel, keySize);
    derivedSalt = hkdfExpandSha256(sframeSecret, saltLabel, kGcmNonceSize);
    secureZero(sframeSecret.data(), sframeSecret.size());
  } else {
    auto sframeSecret = hkdfExtractSha512({}, rawKey);
    derivedKey = hkdfExpandSha512(sframeSecret, keyLabel, keySize);
    derivedSalt = hkdfExpandSha512(sframeSecret, saltLabel, kGcmNonceSize);
    secureZero(sframeSecret.data(), sframeSecret.size());
  }

  DerivedKeyMaterial mat;
  mat.cipherSuite = cipherSuite;
  mat.keyId = keyId;
  mat.aesKeySize = keySize;
  mat.aesRounds = aesRounds;
  std::memcpy(mat.aesKey.data(), derivedKey.data(), keySize);
  std::memcpy(mat.baseSalt.data(), derivedSalt.data(), kGcmNonceSize);

  if (cipherSuite == CipherSuiteId::AES_128_GCM_SHA256_128) {
    expandAes128Key(mat.aesKey.data(), mat.roundKeys.data());
  } else {
    expandAes256Key(mat.aesKey.data(), mat.roundKeys.data());
  }

  const uint8_t zero[16] = {};
  aesEncryptBlock(mat.roundKeys.data(), mat.aesRounds, zero, mat.ghashH.data());
  mat.rawKey.assign(rawKey.begin(), rawKey.end());
  mat.generation = generation;

  secureZero(derivedKey.data(), derivedKey.size());
  secureZero(derivedSalt.data(), derivedSalt.size());
  return mat;
}

std::vector<uint8_t> ratchetRawKey(
    std::span<const uint8_t> rawKey,
    std::string_view ratchetSalt,
    CipherSuiteId cipherSuite) {
  const std::span<const uint8_t> saltSpan(
      reinterpret_cast<const uint8_t*>(ratchetSalt.data()), ratchetSalt.size());
  constexpr std::string_view kRatchetInfo = "SFrame 1.0 Ratchet";
  const std::span<const uint8_t> infoSpan(
      reinterpret_cast<const uint8_t*>(kRatchetInfo.data()), kRatchetInfo.size());

  if (cipherSuite == CipherSuiteId::AES_128_GCM_SHA256_128) {
    return hkdfSha256(rawKey, saltSpan, infoSpan, kAes128KeySize);
  }
  return hkdfSha512(rawKey, saltSpan, infoSpan, kAes256KeySize);
}

// ============================================================================
// Direct AES-128-GCM and AES-256-GCM AEAD Functions
// ============================================================================

std::vector<uint8_t> aes128GcmEncrypt(
    const std::array<uint8_t, kAes128KeySize>& key,
    const std::array<uint8_t, kGcmNonceSize>& nonce,
    std::span<const uint8_t> aad,
    std::span<const uint8_t> plaintext) {
  std::array<uint8_t, kAes128RoundKeysSize> rk{};
  expandAes128Key(key.data(), rk.data());
  const uint8_t zero[16] = {};
  uint8_t H[16] = {};
  aesEncryptBlock(rk.data(), 10, zero, H);

  auto out = aesGcmEncryptWithSchedule(rk.data(), 10, H, nonce, aad, plaintext);
  secureZero(rk.data(), rk.size());
  secureZero(H, sizeof(H));
  return out;
}

bool aes128GcmDecrypt(
    const std::array<uint8_t, kAes128KeySize>& key,
    const std::array<uint8_t, kGcmNonceSize>& nonce,
    std::span<const uint8_t> aad,
    std::span<const uint8_t> ciphertextAndTag,
    std::vector<uint8_t>& outPlaintext) {
  std::array<uint8_t, kAes128RoundKeysSize> rk{};
  expandAes128Key(key.data(), rk.data());
  const uint8_t zero[16] = {};
  uint8_t H[16] = {};
  aesEncryptBlock(rk.data(), 10, zero, H);

  const bool ok = aesGcmDecryptWithSchedule(rk.data(), 10, H, nonce, aad, ciphertextAndTag, outPlaintext);
  secureZero(rk.data(), rk.size());
  secureZero(H, sizeof(H));
  return ok;
}

std::vector<uint8_t> aes256GcmEncrypt(
    const std::array<uint8_t, kAes256KeySize>& key,
    const std::array<uint8_t, kGcmNonceSize>& nonce,
    std::span<const uint8_t> aad,
    std::span<const uint8_t> plaintext) {
  std::array<uint8_t, kAes256RoundKeysSize> rk{};
  expandAes256Key(key.data(), rk.data());
  const uint8_t zero[16] = {};
  uint8_t H[16] = {};
  aesEncryptBlock(rk.data(), 14, zero, H);

  auto out = aesGcmEncryptWithSchedule(rk.data(), 14, H, nonce, aad, plaintext);
  secureZero(rk.data(), rk.size());
  secureZero(H, sizeof(H));
  return out;
}

bool aes256GcmDecrypt(
    const std::array<uint8_t, kAes256KeySize>& key,
    const std::array<uint8_t, kGcmNonceSize>& nonce,
    std::span<const uint8_t> aad,
    std::span<const uint8_t> ciphertextAndTag,
    std::vector<uint8_t>& outPlaintext) {
  std::array<uint8_t, kAes256RoundKeysSize> rk{};
  expandAes256Key(key.data(), rk.data());
  const uint8_t zero[16] = {};
  uint8_t H[16] = {};
  aesEncryptBlock(rk.data(), 14, zero, H);

  const bool ok = aesGcmDecryptWithSchedule(rk.data(), 14, H, nonce, aad, ciphertextAndTag, outPlaintext);
  secureZero(rk.data(), rk.size());
  secureZero(H, sizeof(H));
  return ok;
}

// ============================================================================
// IETF RFC 9605 Section 4.3 Canonical SFrame Header & Packet Protect/Unprotect
// ============================================================================

std::vector<uint8_t> encodeSFrameHeader(uint64_t keyId, uint64_t frameCounter) {
  const bool extendedKid = keyId >= 8;
  const bool extendedCtr = frameCounter >= 8;
  const size_t kidLen = extendedKid ? minimalByteCount(keyId) : 0;
  const size_t ctrLen = extendedCtr ? minimalByteCount(frameCounter) : 0;

  std::vector<uint8_t> header;
  header.reserve(1 + kidLen + ctrLen);

  // RFC 9605 Section 4.3 config byte: X(bit 7) | K(bits 6..4) | Y(bit 3) | C(bits 2..0)
  uint8_t configByte = 0;
  if (extendedKid) {
    configByte |= 0x80;
    configByte |= static_cast<uint8_t>(((kidLen - 1) & 0x07) << 4);
  } else {
    configByte |= static_cast<uint8_t>((keyId & 0x07) << 4);
  }
  if (extendedCtr) {
    configByte |= 0x08;
    configByte |= static_cast<uint8_t>((ctrLen - 1) & 0x07);
  } else {
    configByte |= static_cast<uint8_t>(frameCounter & 0x07);
  }
  header.push_back(configByte);

  if (extendedKid) {
    for (size_t i = 0; i < kidLen; ++i) {
      header.push_back(static_cast<uint8_t>((keyId >> ((kidLen - 1 - i) * 8)) & 0xff));
    }
  }
  if (extendedCtr) {
    for (size_t i = 0; i < ctrLen; ++i) {
      header.push_back(static_cast<uint8_t>((frameCounter >> ((ctrLen - 1 - i) * 8)) & 0xff));
    }
  }
  return header;
}

bool parseSFrameHeader(std::span<const uint8_t> packet, SFrameHeader& outHeader) {
  if (packet.size() < 1 + kGcmTagSize) {
    return false;
  }

  const uint8_t configByte = packet[0];
  const bool extendedKid = (configByte & 0x80) != 0;
  const uint8_t kField = static_cast<uint8_t>((configByte >> 4) & 0x07);
  const bool extendedCtr = (configByte & 0x08) != 0;
  const uint8_t cField = static_cast<uint8_t>(configByte & 0x07);

  const size_t kidLen = extendedKid ? static_cast<size_t>(kField) + 1 : 0;
  const size_t ctrLen = extendedCtr ? static_cast<size_t>(cField) + 1 : 0;
  const size_t headerLen = 1 + kidLen + ctrLen;

  if (headerLen + kGcmTagSize > packet.size()) {
    return false;
  }

  size_t pos = 1;
  uint64_t keyId = 0;
  if (extendedKid) {
    // RFC 9605 Section 4.3 canonical form: minimal big-endian bytes (no leading zeros, value >= 8).
    if (packet[pos] == 0x00) {
      return false;
    }
    for (size_t i = 0; i < kidLen; ++i) {
      keyId = (keyId << 8) | packet[pos++];
    }
    if (keyId < 8) {
      return false;
    }
  } else {
    keyId = kField;
  }

  uint64_t ctr = 0;
  if (extendedCtr) {
    // RFC 9605 Section 4.3 canonical form: minimal big-endian bytes (no leading zeros, value >= 8).
    if (packet[pos] == 0x00) {
      return false;
    }
    for (size_t i = 0; i < ctrLen; ++i) {
      ctr = (ctr << 8) | packet[pos++];
    }
    if (ctr < 8) {
      return false;
    }
  } else {
    ctr = cField;
  }

  outHeader.keyId = keyId;
  outHeader.frameCounter = ctr;
  outHeader.headerLength = pos;
  return true;
}

std::vector<uint8_t> sframeEncrypt(
    const DerivedKeyMaterial& material,
    uint64_t keyId,
    uint64_t frameCounter,
    std::span<const uint8_t> plaintext,
    std::span<const uint8_t> extraAad) {
  const auto header = encodeSFrameHeader(keyId, frameCounter);
  std::span<const uint8_t> headerSpan(header.data(), header.size());

  std::vector<uint8_t> combinedAad;
  std::span<const uint8_t> aadSpan = headerSpan;
  if (!extraAad.empty()) {
    combinedAad.reserve(header.size() + extraAad.size());
    combinedAad.insert(combinedAad.end(), header.begin(), header.end());
    combinedAad.insert(combinedAad.end(), extraAad.begin(), extraAad.end());
    aadSpan = combinedAad;
  }

  const auto nonce = buildSFrameNonce(material.baseSalt, frameCounter);
  const auto encrypted = aesGcmEncryptWithSchedule(
      material.roundKeys.data(),
      material.aesRounds,
      material.ghashH.data(),
      nonce,
      aadSpan,
      plaintext);

  std::vector<uint8_t> packet;
  packet.reserve(header.size() + encrypted.size());
  packet.insert(packet.end(), header.begin(), header.end());
  packet.insert(packet.end(), encrypted.begin(), encrypted.end());
  return packet;
}

bool sframeDecrypt(
    const DerivedKeyMaterial& material,
    const SFrameHeader& header,
    std::span<const uint8_t> packet,
    std::vector<uint8_t>& outPlaintext,
    std::span<const uint8_t> extraAad) {
  if (header.headerLength == 0 || packet.size() < header.headerLength + kGcmTagSize) {
    return false;
  }
  const auto headerSpan = packet.subspan(0, header.headerLength);
  const auto payload = packet.subspan(header.headerLength);

  std::vector<uint8_t> combinedAad;
  std::span<const uint8_t> aadSpan = headerSpan;
  if (!extraAad.empty()) {
    combinedAad.reserve(headerSpan.size() + extraAad.size());
    combinedAad.insert(combinedAad.end(), headerSpan.begin(), headerSpan.end());
    combinedAad.insert(combinedAad.end(), extraAad.begin(), extraAad.end());
    aadSpan = combinedAad;
  }

  const auto nonce = buildSFrameNonce(material.baseSalt, header.frameCounter);
  return aesGcmDecryptWithSchedule(
      material.roundKeys.data(),
      material.aesRounds,
      material.ghashH.data(),
      nonce,
      aadSpan,
      payload,
      outPlaintext);
}

} // namespace margelo::nitro::webrtce2ee::crypto
