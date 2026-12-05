#pragma once

#include <array>
#include <cstddef>
#include <cstdint>
#include <span>
#include <string_view>
#include <vector>

namespace margelo::nitro::webrtce2ee::crypto {

constexpr size_t kSha256Size = 32;
constexpr size_t kAes256KeySize = 32;
constexpr size_t kAes256RoundKeysSize = 240;
constexpr size_t kAesBlockSize = 16;
constexpr size_t kGcmNonceSize = 12;
constexpr size_t kGcmTagSize = 16;

/**
 * Overwrites memory with zeros in a way the compiler cannot optimize away.
 * Uses `memset_s` on Apple, `explicit_bzero` on Linux/Android (API 28+),
 * and a volatile barrier fallback everywhere else.
 */
void secureZero(void* ptr, size_t len) noexcept;

/** Constant-time byte-slice comparison with compiler barrier. */
bool constTimeEqual(std::span<const uint8_t> a, std::span<const uint8_t> b) noexcept;

struct DerivedKeyMaterial {
  std::array<uint8_t, kAes256KeySize> aesKey{};
  std::array<uint8_t, kGcmNonceSize> baseSalt{};
  /** Pre-expanded AES-256 round keys (15 rounds x 16 bytes), computed once at derivation. */
  std::array<uint8_t, kAes256RoundKeysSize> roundKeys{};
  /** Precomputed GHASH subkey H = AES_K(0^128), computed once at derivation. */
  std::array<uint8_t, kAesBlockSize> ghashH{};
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

DerivedKeyMaterial deriveSFrameMaterial(
    std::span<const uint8_t> rawKey,
    std::string_view ratchetSalt,
    uint64_t generation = 0);

std::vector<uint8_t> ratchetRawKey(
    std::span<const uint8_t> rawKey,
    std::string_view ratchetSalt);

/**
 * Encrypts `plaintext` using AES-256-GCM.
 * Returns `ciphertext || 16-byte tag`.
 */
std::vector<uint8_t> aes256GcmEncrypt(
    const std::array<uint8_t, kAes256KeySize>& key,
    const std::array<uint8_t, kGcmNonceSize>& nonce,
    std::span<const uint8_t> aad,
    std::span<const uint8_t> plaintext);

/**
 * Decrypts and authenticates `ciphertext || 16-byte tag` using AES-256-GCM.
 * Returns `false` if authentication fails (constant-time tag comparison).
 */
bool aes256GcmDecrypt(
    const std::array<uint8_t, kAes256KeySize>& key,
    const std::array<uint8_t, kGcmNonceSize>& nonce,
    std::span<const uint8_t> aad,
    std::span<const uint8_t> ciphertextAndTag,
    std::vector<uint8_t>& outPlaintext);

/**
 * Encodes an SFrame header + AES-256-GCM ciphertext + 16-byte tag using pre-expanded
 * round keys and GHASH subkey from `material`.
 * Optional `extraAad` is authenticated immediately after the SFrame header (`sframeHeader || extraAad`).
 */
std::vector<uint8_t> sframeEncrypt(
    const DerivedKeyMaterial& material,
    uint32_t keyId,
    uint64_t frameCounter,
    std::span<const uint8_t> plaintext,
    std::span<const uint8_t> extraAad = {});

struct SFrameHeader {
  uint32_t keyId = 0;
  uint64_t frameCounter = 0;
  size_t headerLength = 0;
};

bool parseSFrameHeader(std::span<const uint8_t> packet, SFrameHeader& outHeader);

bool sframeDecrypt(
    const DerivedKeyMaterial& material,
    const SFrameHeader& header,
    std::span<const uint8_t> packet,
    std::vector<uint8_t>& outPlaintext,
    std::span<const uint8_t> extraAad = {});

} // namespace margelo::nitro::webrtce2ee::crypto
