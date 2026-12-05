#pragma once

#include <array>
#include <cstddef>
#include <cstdint>
#include <span>
#include <string_view>
#include <vector>

namespace margelo::nitro::webrtce2ee::crypto {

/**
 * Standard IETF RFC 9605 (SFrame 1.0) AEAD cipher suite identifiers (Section 4.4 / 8.1).
 */
enum class CipherSuiteId : uint16_t {
  AES_128_GCM_SHA256_128 = 0x0004,
  AES_256_GCM_SHA512_128 = 0x0005,
};

constexpr size_t kSha256Size = 32;
constexpr size_t kSha512Size = 64;
constexpr size_t kAes128KeySize = 16;
constexpr size_t kAes256KeySize = 32;
constexpr size_t kAesBlockSize = 16;
constexpr size_t kGcmNonceSize = 12;
constexpr size_t kGcmTagSize = 16;
constexpr size_t kMaxSFrameHeaderSize = 17;

constexpr size_t cipherSuiteKeySize(CipherSuiteId suite) noexcept {
  return suite == CipherSuiteId::AES_128_GCM_SHA256_128 ? kAes128KeySize : kAes256KeySize;
}

constexpr int cipherSuiteAesRounds(CipherSuiteId suite) noexcept {
  return suite == CipherSuiteId::AES_128_GCM_SHA256_128 ? 10 : 14;
}

/**
 * Overwrites memory with zeros in a way the compiler cannot optimize away.
 * Uses `OPENSSL_cleanse` on OpenSSL, `mbedtls_platform_zeroize` on Android/mbedTLS,
 * and `memset_s` on Apple platforms.
 */
void secureZero(void* ptr, size_t len) noexcept;

/** Constant-time byte-slice comparison with compiler barrier. */
bool constTimeEqual(std::span<const uint8_t> a, std::span<const uint8_t> b) noexcept;

struct DerivedKeyMaterial {
  CipherSuiteId cipherSuite = CipherSuiteId::AES_256_GCM_SHA512_128;
  uint64_t keyId = 0;
  size_t aesKeySize = kAes256KeySize;
  int aesRounds = 14;
  /** Derived SFrame AEAD key (first `aesKeySize` bytes active: 16 for AES-128, 32 for AES-256). */
  std::array<uint8_t, kAes256KeySize> aesKey{};
  /** Derived 12-byte SFrame base salt (`sframe_salt`). */
  std::array<uint8_t, kGcmNonceSize> baseSalt{};
  std::vector<uint8_t> rawKey;
  /** Monotonic epoch generation counter used to prevent concurrent ratchet regressions. */
  uint64_t generation = 0;

  DerivedKeyMaterial() = default;
  DerivedKeyMaterial(const DerivedKeyMaterial&) = default;
  DerivedKeyMaterial(DerivedKeyMaterial&& other) noexcept;
  DerivedKeyMaterial& operator=(const DerivedKeyMaterial& other);
  DerivedKeyMaterial& operator=(DerivedKeyMaterial&& other) noexcept;
  ~DerivedKeyMaterial();

  void wipe() noexcept;
};

std::array<uint8_t, kSha256Size> sha256(std::span<const uint8_t> data);

std::array<uint8_t, kSha256Size> hmacSha256(
    std::span<const uint8_t> key,
    std::span<const uint8_t> data);

std::vector<uint8_t> hkdfSha256(
    std::span<const uint8_t> ikm,
    std::span<const uint8_t> salt,
    std::span<const uint8_t> info,
    size_t outputLen);

std::array<uint8_t, kSha512Size> sha512(std::span<const uint8_t> data);

std::array<uint8_t, kSha512Size> hmacSha512(
    std::span<const uint8_t> key,
    std::span<const uint8_t> data);

std::vector<uint8_t> hkdfSha512(
    std::span<const uint8_t> ikm,
    std::span<const uint8_t> salt,
    std::span<const uint8_t> info,
    size_t outputLen);

/**
 * Exact IETF RFC 9605 Section 4.4.2 SFrame 1.0 key & salt derivation:
 *   sframe_secret     = HKDF-Extract("", rawKey)
 *   sframe_key_label  = "SFrame 1.0 Secret key "  || BE64(keyId) || BE16(cipherSuite)
 *   sframe_salt_label = "SFrame 1.0 Secret salt " || BE64(keyId) || BE16(cipherSuite)
 *   sframe_key        = HKDF-Expand(sframe_secret, sframe_key_label, Nk)
 *   sframe_salt       = HKDF-Expand(sframe_secret, sframe_salt_label, Nn)
 */
DerivedKeyMaterial deriveSFrameMaterial(
    std::span<const uint8_t> rawKey,
    uint64_t keyId,
    CipherSuiteId cipherSuite = CipherSuiteId::AES_256_GCM_SHA512_128,
    uint64_t generation = 0);

/**
 * Forward key ratcheting using the cipher suite's HKDF hash (SHA-512 for 0x0005, SHA-256 for 0x0004),
 * salt = `ratchetSalt`, info = `"SFrame 1.0 Ratchet"`, returning `Nk` bytes (32 or 16).
 */
std::vector<uint8_t> ratchetRawKey(
    std::span<const uint8_t> rawKey,
    std::string_view ratchetSalt,
    CipherSuiteId cipherSuite = CipherSuiteId::AES_256_GCM_SHA512_128);

/**
 * Encrypts `plaintext` using AES-128-GCM via the active vetted platform backend.
 * Returns `ciphertext || 16-byte tag`.
 */
std::vector<uint8_t> aes128GcmEncrypt(
    const std::array<uint8_t, kAes128KeySize>& key,
    const std::array<uint8_t, kGcmNonceSize>& nonce,
    std::span<const uint8_t> aad,
    std::span<const uint8_t> plaintext);

/**
 * Decrypts and authenticates `ciphertext || 16-byte tag` using AES-128-GCM.
 * Returns `false` if authentication fails.
 */
bool aes128GcmDecrypt(
    const std::array<uint8_t, kAes128KeySize>& key,
    const std::array<uint8_t, kGcmNonceSize>& nonce,
    std::span<const uint8_t> aad,
    std::span<const uint8_t> ciphertextAndTag,
    std::vector<uint8_t>& outPlaintext);

/**
 * Encrypts `plaintext` using AES-256-GCM via the active vetted platform backend.
 * Returns `ciphertext || 16-byte tag`.
 */
std::vector<uint8_t> aes256GcmEncrypt(
    const std::array<uint8_t, kAes256KeySize>& key,
    const std::array<uint8_t, kGcmNonceSize>& nonce,
    std::span<const uint8_t> aad,
    std::span<const uint8_t> plaintext);

/**
 * Decrypts and authenticates `ciphertext || 16-byte tag` using AES-256-GCM.
 * Returns `false` if authentication fails.
 */
bool aes256GcmDecrypt(
    const std::array<uint8_t, kAes256KeySize>& key,
    const std::array<uint8_t, kGcmNonceSize>& nonce,
    std::span<const uint8_t> aad,
    std::span<const uint8_t> ciphertextAndTag,
    std::vector<uint8_t>& outPlaintext);

struct SFrameHeader {
  uint64_t keyId = 0;
  uint64_t frameCounter = 0;
  size_t headerLength = 0;
};

/** Encodes a canonical RFC 9605 Section 4.3 SFrame header into a caller buffer (returns 1..17). */
size_t encodeSFrameHeaderInto(
    uint64_t keyId,
    uint64_t frameCounter,
    uint8_t out[kMaxSFrameHeaderSize]) noexcept;

/** Encodes a canonical RFC 9605 Section 4.3 SFrame header. */
std::vector<uint8_t> encodeSFrameHeader(uint64_t keyId, uint64_t frameCounter);

/**
 * Parses and strictly validates a canonical RFC 9605 Section 4.3 SFrame header.
 * Rejects non-canonical encodings (leading zero bytes or values 0..7 in extended form).
 */
bool parseSFrameHeader(std::span<const uint8_t> packet, SFrameHeader& outHeader);

/**
 * Zero-allocation RFC 9605 SFrame encrypt directly into a caller-provided buffer.
 * Returns `false` if `outCapacity` is insufficient or encryption fails.
 */
bool sframeEncryptInto(
    const DerivedKeyMaterial& material,
    uint64_t keyId,
    uint64_t frameCounter,
    std::span<const uint8_t> plaintext,
    uint8_t* outData,
    size_t outCapacity,
    size_t& outWritten,
    std::span<const uint8_t> extraAad = {});

/**
 * Zero-allocation RFC 9605 SFrame decrypt directly into a caller-provided buffer.
 * Returns `false` if `outCapacity` is insufficient or AES-GCM authentication fails.
 */
bool sframeDecryptInto(
    const DerivedKeyMaterial& material,
    const SFrameHeader& header,
    std::span<const uint8_t> packet,
    uint8_t* outData,
    size_t outCapacity,
    size_t& outWritten,
    std::span<const uint8_t> extraAad = {});

/**
 * Encodes an RFC 9605 SFrame header + AES-GCM ciphertext + 16-byte tag.
 * Optional `extraAad` (RFC 9605 metadata) is authenticated immediately after the SFrame header
 * (`sframeHeader || extraAad`).
 */
std::vector<uint8_t> sframeEncrypt(
    const DerivedKeyMaterial& material,
    uint64_t keyId,
    uint64_t frameCounter,
    std::span<const uint8_t> plaintext,
    std::span<const uint8_t> extraAad = {});

bool sframeDecrypt(
    const DerivedKeyMaterial& material,
    const SFrameHeader& header,
    std::span<const uint8_t> packet,
    std::vector<uint8_t>& outPlaintext,
    std::span<const uint8_t> extraAad = {});

} // namespace margelo::nitro::webrtce2ee::crypto
