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
constexpr size_t kGcmNonceSize = 12;
constexpr size_t kGcmTagSize = 16;

struct DerivedKeyMaterial {
  std::array<uint8_t, kAes256KeySize> aesKey{};
  std::array<uint8_t, kGcmNonceSize> baseSalt{};
  std::vector<uint8_t> rawKey;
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
    std::string_view ratchetSalt);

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

/** Encodes an SFrame header + AES-256-GCM ciphertext + 16-byte tag. */
std::vector<uint8_t> sframeEncrypt(
    const DerivedKeyMaterial& material,
    uint32_t keyId,
    uint64_t frameCounter,
    std::span<const uint8_t> plaintext);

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
    std::vector<uint8_t>& outPlaintext);

} // namespace margelo::nitro::webrtce2ee::crypto
