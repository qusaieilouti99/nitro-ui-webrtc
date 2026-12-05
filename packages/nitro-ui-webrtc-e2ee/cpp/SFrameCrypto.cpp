#define __STDC_WANT_LIB_EXT1__ 1

#include <NitroWebRTCE2EE/SFrameCrypto.hpp>

#include <algorithm>
#include <cstring>
#include <limits>
#include <memory>
#include <stdexcept>
#include <string.h>

#if defined(NITRO_E2EE_USE_OPENSSL)
#define NITRO_E2EE_BACKEND_OPENSSL 1
#elif defined(NITRO_E2EE_USE_MBEDTLS) || defined(__ANDROID__)
#define NITRO_E2EE_BACKEND_MBEDTLS 1
#elif defined(__APPLE__)
#define NITRO_E2EE_BACKEND_APPLE_CRYPTOKIT 1
#else
#define NITRO_E2EE_BACKEND_OPENSSL 1
#endif

#if defined(NITRO_E2EE_BACKEND_APPLE_CRYPTOKIT)
#include <CommonCrypto/CommonDigest.h>
#include <CommonCrypto/CommonHMAC.h>

extern "C" {
int nitro_sframe_aes_gcm_encrypt(
    const uint8_t* key,
    size_t keyLen,
    const uint8_t* nonce,
    size_t nonceLen,
    const uint8_t* aad,
    size_t aadLen,
    const uint8_t* pt,
    size_t ptLen,
    uint8_t* ctOut,
    uint8_t* tagOut);

int nitro_sframe_aes_gcm_decrypt(
    const uint8_t* key,
    size_t keyLen,
    const uint8_t* nonce,
    size_t nonceLen,
    const uint8_t* aad,
    size_t aadLen,
    const uint8_t* ct,
    size_t ctLen,
    const uint8_t* tag,
    uint8_t* ptOut);

int nitro_sframe_hkdf_sha256(
    const uint8_t* ikm,
    size_t ikmLen,
    const uint8_t* salt,
    size_t saltLen,
    const uint8_t* info,
    size_t infoLen,
    uint8_t* out,
    size_t outLen);

int nitro_sframe_hkdf_sha512(
    const uint8_t* ikm,
    size_t ikmLen,
    const uint8_t* salt,
    size_t saltLen,
    const uint8_t* info,
    size_t infoLen,
    uint8_t* out,
    size_t outLen);
}
#elif defined(NITRO_E2EE_BACKEND_MBEDTLS)
#include <mbedtls/gcm.h>
#include <mbedtls/hkdf.h>
#include <mbedtls/md.h>
#include <mbedtls/platform_util.h>
#elif defined(NITRO_E2EE_BACKEND_OPENSSL)
#include <openssl/crypto.h>
#include <openssl/evp.h>
#include <openssl/hmac.h>
#include <openssl/kdf.h>
#include <openssl/opensslv.h>
#if OPENSSL_VERSION_NUMBER >= 0x30000000L
#include <openssl/core_names.h>
#include <openssl/params.h>
#endif
#endif

namespace margelo::nitro::webrtce2ee::crypto {

void secureZero(void* ptr, size_t len) noexcept {
  if (!ptr || len == 0) {
    return;
  }
#if defined(NITRO_E2EE_BACKEND_OPENSSL)
  ::OPENSSL_cleanse(ptr, len);
#elif defined(NITRO_E2EE_BACKEND_MBEDTLS)
  ::mbedtls_platform_zeroize(ptr, len);
#elif defined(__APPLE__)
  (void)::memset_s(ptr, len, 0, len);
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
  if (a.empty()) {
    return true;
  }
#if defined(NITRO_E2EE_BACKEND_OPENSSL)
  return ::CRYPTO_memcmp(a.data(), b.data(), a.size()) == 0;
#else
  volatile uint8_t diff = 0;
  for (size_t i = 0; i < a.size(); ++i) {
    diff = static_cast<uint8_t>(diff | static_cast<uint8_t>(a[i] ^ b[i]));
  }
#if defined(__GNUC__) || defined(__clang__)
  asm volatile("" : "+r"(diff) : : "memory");
#endif
  return diff == 0;
#endif
}

void DerivedKeyMaterial::wipe() noexcept {
  secureZero(aesKey.data(), aesKey.size());
  secureZero(baseSalt.data(), baseSalt.size());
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
constexpr uint8_t kNonNullEmptyByte = 0;

inline void storeBE16(uint8_t* p, uint16_t v) noexcept {
  p[0] = static_cast<uint8_t>(v >> 8);
  p[1] = static_cast<uint8_t>(v & 0xff);
}

inline void storeBE64(uint8_t* p, uint64_t v) noexcept {
  for (int i = 0; i < 8; ++i) {
    p[i] = static_cast<uint8_t>(v >> ((7 - i) * 8));
  }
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

// ============================================================================
// Platform-Native Audited AES-GCM & HKDF Primitives
// ============================================================================

#if defined(NITRO_E2EE_BACKEND_APPLE_CRYPTOKIT)

bool platformAesGcmEncrypt(
    const uint8_t* key,
    size_t keyLen,
    const std::array<uint8_t, kGcmNonceSize>& nonce,
    std::span<const uint8_t> aad,
    std::span<const uint8_t> plaintext,
    uint8_t* ctOut,
    uint8_t tagOut[kGcmTagSize]) {
  if (static_cast<uint64_t>(plaintext.size()) > kMaxGcmPlaintextBytes) {
    throw std::invalid_argument("AES-GCM plaintext exceeds NIST SP 800-38D maximum length.");
  }
  const int rc = ::nitro_sframe_aes_gcm_encrypt(
      key,
      keyLen,
      nonce.data(),
      nonce.size(),
      aad.empty() ? nullptr : aad.data(),
      aad.size(),
      plaintext.empty() ? nullptr : plaintext.data(),
      plaintext.size(),
      plaintext.empty() ? nullptr : ctOut,
      tagOut);
  return rc == 0;
}

bool platformAesGcmDecrypt(
    const uint8_t* key,
    size_t keyLen,
    const std::array<uint8_t, kGcmNonceSize>& nonce,
    std::span<const uint8_t> aad,
    std::span<const uint8_t> ciphertext,
    const uint8_t tag[kGcmTagSize],
    uint8_t* ptOut) {
  if (static_cast<uint64_t>(ciphertext.size()) > kMaxGcmPlaintextBytes) {
    return false;
  }
  const int rc = ::nitro_sframe_aes_gcm_decrypt(
      key,
      keyLen,
      nonce.data(),
      nonce.size(),
      aad.empty() ? nullptr : aad.data(),
      aad.size(),
      ciphertext.empty() ? nullptr : ciphertext.data(),
      ciphertext.size(),
      tag,
      ciphertext.empty() ? nullptr : ptOut);
  if (rc != 0) {
    if (!ciphertext.empty() && ptOut != nullptr) {
      secureZero(ptOut, ciphertext.size());
    }
    return false;
  }
  return true;
}

#elif defined(NITRO_E2EE_BACKEND_MBEDTLS)

struct MbedGcmContextGuard {
  mbedtls_gcm_context ctx;
  MbedGcmContextGuard() { ::mbedtls_gcm_init(&ctx); }
  ~MbedGcmContextGuard() { ::mbedtls_gcm_free(&ctx); }
  MbedGcmContextGuard(const MbedGcmContextGuard&) = delete;
  MbedGcmContextGuard& operator=(const MbedGcmContextGuard&) = delete;
};

bool platformAesGcmEncrypt(
    const uint8_t* key,
    size_t keyLen,
    const std::array<uint8_t, kGcmNonceSize>& nonce,
    std::span<const uint8_t> aad,
    std::span<const uint8_t> plaintext,
    uint8_t* ctOut,
    uint8_t tagOut[kGcmTagSize]) {
  if (static_cast<uint64_t>(plaintext.size()) > kMaxGcmPlaintextBytes) {
    throw std::invalid_argument("AES-GCM plaintext exceeds NIST SP 800-38D maximum length.");
  }
  if (keyLen != kAes128KeySize && keyLen != kAes256KeySize) {
    return false;
  }
  MbedGcmContextGuard gcm;
  if (::mbedtls_gcm_setkey(
          &gcm.ctx, MBEDTLS_CIPHER_ID_AES, key, static_cast<unsigned int>(keyLen * 8)) != 0) {
    return false;
  }
  uint8_t dummyOut = 0;
  const int rc = ::mbedtls_gcm_crypt_and_tag(
      &gcm.ctx,
      MBEDTLS_GCM_ENCRYPT,
      plaintext.size(),
      nonce.data(),
      nonce.size(),
      aad.empty() ? nullptr : aad.data(),
      aad.size(),
      plaintext.empty() ? &kNonNullEmptyByte : plaintext.data(),
      plaintext.empty() ? &dummyOut : ctOut,
      kGcmTagSize,
      tagOut);
  return rc == 0;
}

bool platformAesGcmDecrypt(
    const uint8_t* key,
    size_t keyLen,
    const std::array<uint8_t, kGcmNonceSize>& nonce,
    std::span<const uint8_t> aad,
    std::span<const uint8_t> ciphertext,
    const uint8_t tag[kGcmTagSize],
    uint8_t* ptOut) {
  if (static_cast<uint64_t>(ciphertext.size()) > kMaxGcmPlaintextBytes) {
    return false;
  }
  if (keyLen != kAes128KeySize && keyLen != kAes256KeySize) {
    return false;
  }
  MbedGcmContextGuard gcm;
  if (::mbedtls_gcm_setkey(
          &gcm.ctx, MBEDTLS_CIPHER_ID_AES, key, static_cast<unsigned int>(keyLen * 8)) != 0) {
    return false;
  }
  uint8_t dummyOut = 0;
  const int rc = ::mbedtls_gcm_auth_decrypt(
      &gcm.ctx,
      ciphertext.size(),
      nonce.data(),
      nonce.size(),
      aad.empty() ? nullptr : aad.data(),
      aad.size(),
      tag,
      kGcmTagSize,
      ciphertext.empty() ? &kNonNullEmptyByte : ciphertext.data(),
      ciphertext.empty() ? &dummyOut : ptOut);
  if (rc != 0) {
    if (!ciphertext.empty() && ptOut != nullptr) {
      secureZero(ptOut, ciphertext.size());
    }
    return false;
  }
  return true;
}

#elif defined(NITRO_E2EE_BACKEND_OPENSSL)

using EvpCipherCtxPtr = std::unique_ptr<EVP_CIPHER_CTX, decltype(&EVP_CIPHER_CTX_free)>;

bool platformAesGcmEncrypt(
    const uint8_t* key,
    size_t keyLen,
    const std::array<uint8_t, kGcmNonceSize>& nonce,
    std::span<const uint8_t> aad,
    std::span<const uint8_t> plaintext,
    uint8_t* ctOut,
    uint8_t tagOut[kGcmTagSize]) {
  if (static_cast<uint64_t>(plaintext.size()) > kMaxGcmPlaintextBytes) {
    throw std::invalid_argument("AES-GCM plaintext exceeds NIST SP 800-38D maximum length.");
  }
  const EVP_CIPHER* cipher = nullptr;
  if (keyLen == kAes128KeySize) {
    cipher = ::EVP_aes_128_gcm();
  } else if (keyLen == kAes256KeySize) {
    cipher = ::EVP_aes_256_gcm();
  } else {
    return false;
  }

  EvpCipherCtxPtr ctx(::EVP_CIPHER_CTX_new(), &::EVP_CIPHER_CTX_free);
  if (!ctx) {
    return false;
  }
  if (::EVP_EncryptInit_ex(ctx.get(), cipher, nullptr, nullptr, nullptr) != 1 ||
      ::EVP_CIPHER_CTX_ctrl(
          ctx.get(), EVP_CTRL_AEAD_SET_IVLEN, static_cast<int>(nonce.size()), nullptr) != 1 ||
      ::EVP_EncryptInit_ex(ctx.get(), nullptr, nullptr, key, nonce.data()) != 1) {
    return false;
  }

  constexpr size_t kMaxChunk = static_cast<size_t>(std::numeric_limits<int>::max());
  int outLen = 0;

  if (!aad.empty()) {
    size_t offset = 0;
    while (offset < aad.size()) {
      const int chunk = static_cast<int>(std::min(kMaxChunk, aad.size() - offset));
      if (::EVP_EncryptUpdate(ctx.get(), nullptr, &outLen, aad.data() + offset, chunk) != 1) {
        return false;
      }
      offset += static_cast<size_t>(chunk);
    }
  }

  size_t written = 0;
  if (!plaintext.empty()) {
    size_t offset = 0;
    while (offset < plaintext.size()) {
      const int chunk = static_cast<int>(std::min(kMaxChunk, plaintext.size() - offset));
      if (::EVP_EncryptUpdate(
              ctx.get(), ctOut + written, &outLen, plaintext.data() + offset, chunk) != 1) {
        return false;
      }
      written += static_cast<size_t>(outLen);
      offset += static_cast<size_t>(chunk);
    }
  }

  uint8_t finalBlock[kAesBlockSize]{};
  int finalLen = 0;
  if (::EVP_EncryptFinal_ex(ctx.get(), finalBlock, &finalLen) != 1) {
    return false;
  }
  if (finalLen > 0) {
    std::memcpy(ctOut + written, finalBlock, static_cast<size_t>(finalLen));
    written += static_cast<size_t>(finalLen);
  }
  if (written != plaintext.size()) {
    return false;
  }
  return ::EVP_CIPHER_CTX_ctrl(
             ctx.get(), EVP_CTRL_AEAD_GET_TAG, static_cast<int>(kGcmTagSize), tagOut) == 1;
}

bool platformAesGcmDecrypt(
    const uint8_t* key,
    size_t keyLen,
    const std::array<uint8_t, kGcmNonceSize>& nonce,
    std::span<const uint8_t> aad,
    std::span<const uint8_t> ciphertext,
    const uint8_t tag[kGcmTagSize],
    uint8_t* ptOut) {
  if (static_cast<uint64_t>(ciphertext.size()) > kMaxGcmPlaintextBytes) {
    return false;
  }
  const EVP_CIPHER* cipher = nullptr;
  if (keyLen == kAes128KeySize) {
    cipher = ::EVP_aes_128_gcm();
  } else if (keyLen == kAes256KeySize) {
    cipher = ::EVP_aes_256_gcm();
  } else {
    return false;
  }

  EvpCipherCtxPtr ctx(::EVP_CIPHER_CTX_new(), &::EVP_CIPHER_CTX_free);
  if (!ctx) {
    return false;
  }
  if (::EVP_DecryptInit_ex(ctx.get(), cipher, nullptr, nullptr, nullptr) != 1 ||
      ::EVP_CIPHER_CTX_ctrl(
          ctx.get(), EVP_CTRL_AEAD_SET_IVLEN, static_cast<int>(nonce.size()), nullptr) != 1 ||
      ::EVP_DecryptInit_ex(ctx.get(), nullptr, nullptr, key, nonce.data()) != 1) {
    return false;
  }

  constexpr size_t kMaxChunk = static_cast<size_t>(std::numeric_limits<int>::max());
  int outLen = 0;

  if (!aad.empty()) {
    size_t offset = 0;
    while (offset < aad.size()) {
      const int chunk = static_cast<int>(std::min(kMaxChunk, aad.size() - offset));
      if (::EVP_DecryptUpdate(ctx.get(), nullptr, &outLen, aad.data() + offset, chunk) != 1) {
        return false;
      }
      offset += static_cast<size_t>(chunk);
    }
  }

  size_t written = 0;
  if (!ciphertext.empty()) {
    size_t offset = 0;
    while (offset < ciphertext.size()) {
      const int chunk = static_cast<int>(std::min(kMaxChunk, ciphertext.size() - offset));
      if (::EVP_DecryptUpdate(
              ctx.get(), ptOut + written, &outLen, ciphertext.data() + offset, chunk) != 1) {
        secureZero(ptOut, ciphertext.size());
        return false;
      }
      written += static_cast<size_t>(outLen);
      offset += static_cast<size_t>(chunk);
    }
  }

  uint8_t tagCopy[kGcmTagSize];
  std::memcpy(tagCopy, tag, kGcmTagSize);
  const int setTagOk = ::EVP_CIPHER_CTX_ctrl(
      ctx.get(), EVP_CTRL_AEAD_SET_TAG, static_cast<int>(kGcmTagSize), tagCopy);
  secureZero(tagCopy, sizeof(tagCopy));
  if (setTagOk != 1) {
    if (!ciphertext.empty() && ptOut != nullptr) {
      secureZero(ptOut, ciphertext.size());
    }
    return false;
  }

  uint8_t finalBlock[kAesBlockSize]{};
  int finalLen = 0;
  const int authOk = ::EVP_DecryptFinal_ex(ctx.get(), finalBlock, &finalLen);
  if (authOk <= 0) {
    secureZero(finalBlock, sizeof(finalBlock));
    if (!ciphertext.empty() && ptOut != nullptr) {
      secureZero(ptOut, ciphertext.size());
    }
    return false;
  }
  if (finalLen > 0) {
    std::memcpy(ptOut + written, finalBlock, static_cast<size_t>(finalLen));
    written += static_cast<size_t>(finalLen);
  }
  secureZero(finalBlock, sizeof(finalBlock));
  if (written != ciphertext.size()) {
    if (!ciphertext.empty() && ptOut != nullptr) {
      secureZero(ptOut, ciphertext.size());
    }
    return false;
  }
  return true;
}

std::vector<uint8_t> opensslHkdf(
    const char* digestName,
    const EVP_MD* md,
    std::span<const uint8_t> ikm,
    std::span<const uint8_t> salt,
    std::span<const uint8_t> info,
    size_t outputLen) {
  std::vector<uint8_t> okm(outputLen);
#if OPENSSL_VERSION_NUMBER >= 0x30000000L
  (void)md;
  std::unique_ptr<EVP_KDF, decltype(&EVP_KDF_free)> kdf(
      ::EVP_KDF_fetch(nullptr, "HKDF", nullptr), &::EVP_KDF_free);
  if (!kdf) {
    throw std::runtime_error("OpenSSL EVP_KDF_fetch(HKDF) failed.");
  }
  std::unique_ptr<EVP_KDF_CTX, decltype(&EVP_KDF_CTX_free)> kctx(
      ::EVP_KDF_CTX_new(kdf.get()), &::EVP_KDF_CTX_free);
  if (!kctx) {
    throw std::runtime_error("OpenSSL EVP_KDF_CTX_new failed.");
  }
  OSSL_PARAM params[5];
  size_t pIdx = 0;
  params[pIdx++] = OSSL_PARAM_construct_utf8_string(
      OSSL_KDF_PARAM_DIGEST, const_cast<char*>(digestName), 0);
  params[pIdx++] = OSSL_PARAM_construct_octet_string(
      OSSL_KDF_PARAM_KEY,
      const_cast<uint8_t*>(ikm.empty() ? &kNonNullEmptyByte : ikm.data()),
      ikm.size());
  if (!salt.empty()) {
    params[pIdx++] = OSSL_PARAM_construct_octet_string(
        OSSL_KDF_PARAM_SALT, const_cast<uint8_t*>(salt.data()), salt.size());
  }
  if (!info.empty()) {
    params[pIdx++] = OSSL_PARAM_construct_octet_string(
        OSSL_KDF_PARAM_INFO, const_cast<uint8_t*>(info.data()), info.size());
  }
  params[pIdx] = OSSL_PARAM_construct_end();
  if (::EVP_KDF_derive(kctx.get(), okm.data(), okm.size(), params) != 1) {
    secureZero(okm.data(), okm.size());
    throw std::runtime_error("OpenSSL EVP_KDF_derive(HKDF) failed.");
  }
#else
  (void)digestName;
  std::unique_ptr<EVP_PKEY_CTX, decltype(&EVP_PKEY_CTX_free)> pctx(
      ::EVP_PKEY_CTX_new_id(EVP_PKEY_HKDF, nullptr), &::EVP_PKEY_CTX_free);
  if (!pctx || ::EVP_PKEY_derive_init(pctx.get()) <= 0 ||
      ::EVP_PKEY_CTX_set_hkdf_md(pctx.get(), md) <= 0 ||
      ::EVP_PKEY_CTX_set1_hkdf_salt(
          pctx.get(), salt.empty() ? &kNonNullEmptyByte : salt.data(), static_cast<int>(salt.size())) <= 0 ||
      ::EVP_PKEY_CTX_set1_hkdf_key(
          pctx.get(), ikm.empty() ? &kNonNullEmptyByte : ikm.data(), static_cast<int>(ikm.size())) <= 0 ||
      (!info.empty() && ::EVP_PKEY_CTX_add1_hkdf_info(
                            pctx.get(), info.data(), static_cast<int>(info.size())) <= 0)) {
    throw std::runtime_error("OpenSSL EVP_PKEY HKDF initialization failed.");
  }
  size_t outLen = outputLen;
  if (::EVP_PKEY_derive(pctx.get(), okm.data(), &outLen) <= 0 || outLen != outputLen) {
    secureZero(okm.data(), okm.size());
    throw std::runtime_error("OpenSSL EVP_PKEY HKDF derive failed.");
  }
#endif
  return okm;
}

#endif

} // namespace

// ============================================================================
// SHA-256 / HMAC-SHA256 / HKDF-SHA256
// ============================================================================

std::array<uint8_t, kSha256Size> sha256(std::span<const uint8_t> data) {
  std::array<uint8_t, kSha256Size> out{};
#if defined(NITRO_E2EE_BACKEND_APPLE_CRYPTOKIT)
  CC_SHA256_CTX ctx;
  ::CC_SHA256_Init(&ctx);
  size_t offset = 0;
  constexpr size_t kMaxChunk = static_cast<size_t>(std::numeric_limits<CC_LONG>::max());
  while (offset < data.size()) {
    const CC_LONG chunk = static_cast<CC_LONG>(std::min(kMaxChunk, data.size() - offset));
    ::CC_SHA256_Update(&ctx, data.data() + offset, chunk);
    offset += static_cast<size_t>(chunk);
  }
  ::CC_SHA256_Final(out.data(), &ctx);
  secureZero(&ctx, sizeof(ctx));
#elif defined(NITRO_E2EE_BACKEND_MBEDTLS)
  const mbedtls_md_info_t* md = ::mbedtls_md_info_from_type(MBEDTLS_MD_SHA256);
  if (!md || ::mbedtls_md(md, data.empty() ? &kNonNullEmptyByte : data.data(), data.size(), out.data()) != 0) {
    throw std::runtime_error("mbedTLS SHA-256 failed.");
  }
#elif defined(NITRO_E2EE_BACKEND_OPENSSL)
  unsigned int outLen = 0;
  if (::EVP_Digest(
          data.empty() ? &kNonNullEmptyByte : data.data(),
          data.size(),
          out.data(),
          &outLen,
          ::EVP_sha256(),
          nullptr) != 1 ||
      outLen != kSha256Size) {
    throw std::runtime_error("OpenSSL SHA-256 failed.");
  }
#endif
  return out;
}

std::array<uint8_t, kSha256Size> hmacSha256(
    std::span<const uint8_t> key,
    std::span<const uint8_t> data) {
  std::array<uint8_t, kSha256Size> out{};
#if defined(NITRO_E2EE_BACKEND_APPLE_CRYPTOKIT)
  ::CCHmac(
      kCCHmacAlgSHA256,
      key.empty() ? &kNonNullEmptyByte : key.data(),
      key.size(),
      data.empty() ? &kNonNullEmptyByte : data.data(),
      data.size(),
      out.data());
#elif defined(NITRO_E2EE_BACKEND_MBEDTLS)
  const mbedtls_md_info_t* md = ::mbedtls_md_info_from_type(MBEDTLS_MD_SHA256);
  if (!md ||
      ::mbedtls_md_hmac(
          md,
          key.empty() ? &kNonNullEmptyByte : key.data(),
          key.size(),
          data.empty() ? &kNonNullEmptyByte : data.data(),
          data.size(),
          out.data()) != 0) {
    throw std::runtime_error("mbedTLS HMAC-SHA256 failed.");
  }
#elif defined(NITRO_E2EE_BACKEND_OPENSSL)
  if (key.size() > static_cast<size_t>(std::numeric_limits<int>::max())) {
    throw std::invalid_argument("HMAC-SHA256 key exceeds OpenSSL maximum length.");
  }
  unsigned int outLen = 0;
  if (::HMAC(
          ::EVP_sha256(),
          key.empty() ? &kNonNullEmptyByte : key.data(),
          static_cast<int>(key.size()),
          data.empty() ? &kNonNullEmptyByte : data.data(),
          data.size(),
          out.data(),
          &outLen) == nullptr ||
      outLen != kSha256Size) {
    throw std::runtime_error("OpenSSL HMAC-SHA256 failed.");
  }
#endif
  return out;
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
#if defined(NITRO_E2EE_BACKEND_APPLE_CRYPTOKIT)
  std::vector<uint8_t> okm(outputLen);
  const int rc = ::nitro_sframe_hkdf_sha256(
      ikm.empty() ? nullptr : ikm.data(),
      ikm.size(),
      salt.empty() ? nullptr : salt.data(),
      salt.size(),
      info.empty() ? nullptr : info.data(),
      info.size(),
      okm.data(),
      okm.size());
  if (rc != 0) {
    secureZero(okm.data(), okm.size());
    throw std::runtime_error("Apple CryptoKit HKDF-SHA256 failed.");
  }
  return okm;
#elif defined(NITRO_E2EE_BACKEND_MBEDTLS)
  const mbedtls_md_info_t* md = ::mbedtls_md_info_from_type(MBEDTLS_MD_SHA256);
  std::vector<uint8_t> okm(outputLen);
  if (!md ||
      ::mbedtls_hkdf(
          md,
          salt.empty() ? nullptr : salt.data(),
          salt.size(),
          ikm.empty() ? &kNonNullEmptyByte : ikm.data(),
          ikm.size(),
          info.empty() ? nullptr : info.data(),
          info.size(),
          okm.data(),
          okm.size()) != 0) {
    secureZero(okm.data(), okm.size());
    throw std::runtime_error("mbedTLS HKDF-SHA256 failed.");
  }
  return okm;
#elif defined(NITRO_E2EE_BACKEND_OPENSSL)
  return opensslHkdf("SHA256", ::EVP_sha256(), ikm, salt, info, outputLen);
#endif
}

// ============================================================================
// SHA-512 / HMAC-SHA512 / HKDF-SHA512
// ============================================================================

std::array<uint8_t, kSha512Size> sha512(std::span<const uint8_t> data) {
  std::array<uint8_t, kSha512Size> out{};
#if defined(NITRO_E2EE_BACKEND_APPLE_CRYPTOKIT)
  CC_SHA512_CTX ctx;
  ::CC_SHA512_Init(&ctx);
  size_t offset = 0;
  constexpr size_t kMaxChunk = static_cast<size_t>(std::numeric_limits<CC_LONG>::max());
  while (offset < data.size()) {
    const CC_LONG chunk = static_cast<CC_LONG>(std::min(kMaxChunk, data.size() - offset));
    ::CC_SHA512_Update(&ctx, data.data() + offset, chunk);
    offset += static_cast<size_t>(chunk);
  }
  ::CC_SHA512_Final(out.data(), &ctx);
  secureZero(&ctx, sizeof(ctx));
#elif defined(NITRO_E2EE_BACKEND_MBEDTLS)
  const mbedtls_md_info_t* md = ::mbedtls_md_info_from_type(MBEDTLS_MD_SHA512);
  if (!md || ::mbedtls_md(md, data.empty() ? &kNonNullEmptyByte : data.data(), data.size(), out.data()) != 0) {
    throw std::runtime_error("mbedTLS SHA-512 failed.");
  }
#elif defined(NITRO_E2EE_BACKEND_OPENSSL)
  unsigned int outLen = 0;
  if (::EVP_Digest(
          data.empty() ? &kNonNullEmptyByte : data.data(),
          data.size(),
          out.data(),
          &outLen,
          ::EVP_sha512(),
          nullptr) != 1 ||
      outLen != kSha512Size) {
    throw std::runtime_error("OpenSSL SHA-512 failed.");
  }
#endif
  return out;
}

std::array<uint8_t, kSha512Size> hmacSha512(
    std::span<const uint8_t> key,
    std::span<const uint8_t> data) {
  std::array<uint8_t, kSha512Size> out{};
#if defined(NITRO_E2EE_BACKEND_APPLE_CRYPTOKIT)
  ::CCHmac(
      kCCHmacAlgSHA512,
      key.empty() ? &kNonNullEmptyByte : key.data(),
      key.size(),
      data.empty() ? &kNonNullEmptyByte : data.data(),
      data.size(),
      out.data());
#elif defined(NITRO_E2EE_BACKEND_MBEDTLS)
  const mbedtls_md_info_t* md = ::mbedtls_md_info_from_type(MBEDTLS_MD_SHA512);
  if (!md ||
      ::mbedtls_md_hmac(
          md,
          key.empty() ? &kNonNullEmptyByte : key.data(),
          key.size(),
          data.empty() ? &kNonNullEmptyByte : data.data(),
          data.size(),
          out.data()) != 0) {
    throw std::runtime_error("mbedTLS HMAC-SHA512 failed.");
  }
#elif defined(NITRO_E2EE_BACKEND_OPENSSL)
  if (key.size() > static_cast<size_t>(std::numeric_limits<int>::max())) {
    throw std::invalid_argument("HMAC-SHA512 key exceeds OpenSSL maximum length.");
  }
  unsigned int outLen = 0;
  if (::HMAC(
          ::EVP_sha512(),
          key.empty() ? &kNonNullEmptyByte : key.data(),
          static_cast<int>(key.size()),
          data.empty() ? &kNonNullEmptyByte : data.data(),
          data.size(),
          out.data(),
          &outLen) == nullptr ||
      outLen != kSha512Size) {
    throw std::runtime_error("OpenSSL HMAC-SHA512 failed.");
  }
#endif
  return out;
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
#if defined(NITRO_E2EE_BACKEND_APPLE_CRYPTOKIT)
  std::vector<uint8_t> okm(outputLen);
  const int rc = ::nitro_sframe_hkdf_sha512(
      ikm.empty() ? nullptr : ikm.data(),
      ikm.size(),
      salt.empty() ? nullptr : salt.data(),
      salt.size(),
      info.empty() ? nullptr : info.data(),
      info.size(),
      okm.data(),
      okm.size());
  if (rc != 0) {
    secureZero(okm.data(), okm.size());
    throw std::runtime_error("Apple CryptoKit HKDF-SHA512 failed.");
  }
  return okm;
#elif defined(NITRO_E2EE_BACKEND_MBEDTLS)
  const mbedtls_md_info_t* md = ::mbedtls_md_info_from_type(MBEDTLS_MD_SHA512);
  std::vector<uint8_t> okm(outputLen);
  if (!md ||
      ::mbedtls_hkdf(
          md,
          salt.empty() ? nullptr : salt.data(),
          salt.size(),
          ikm.empty() ? &kNonNullEmptyByte : ikm.data(),
          ikm.size(),
          info.empty() ? nullptr : info.data(),
          info.size(),
          okm.data(),
          okm.size()) != 0) {
    secureZero(okm.data(), okm.size());
    throw std::runtime_error("mbedTLS HKDF-SHA512 failed.");
  }
  return okm;
#elif defined(NITRO_E2EE_BACKEND_OPENSSL)
  return opensslHkdf("SHA512", ::EVP_sha512(), ikm, salt, info, outputLen);
#endif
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

  // RFC 9605 Section 4.4.2:
  //   sframe_secret = HKDF-Extract("", base_key)
  //   sframe_key    = HKDF-Expand(sframe_secret, key_label, Nk)   == HKDF(ikm=base_key, salt="", info=key_label, Nk)
  //   sframe_salt   = HKDF-Expand(sframe_secret, salt_label, Nn)  == HKDF(ikm=base_key, salt="", info=salt_label, Nn)
  std::vector<uint8_t> derivedKey;
  std::vector<uint8_t> derivedSalt;
  if (cipherSuite == CipherSuiteId::AES_128_GCM_SHA256_128) {
    derivedKey = hkdfSha256(rawKey, {}, keyLabel, keySize);
    derivedSalt = hkdfSha256(rawKey, {}, saltLabel, kGcmNonceSize);
  } else {
    derivedKey = hkdfSha512(rawKey, {}, keyLabel, keySize);
    derivedSalt = hkdfSha512(rawKey, {}, saltLabel, kGcmNonceSize);
  }

  DerivedKeyMaterial mat;
  mat.cipherSuite = cipherSuite;
  mat.keyId = keyId;
  mat.aesKeySize = keySize;
  mat.aesRounds = aesRounds;
  std::memcpy(mat.aesKey.data(), derivedKey.data(), keySize);
  std::memcpy(mat.baseSalt.data(), derivedSalt.data(), kGcmNonceSize);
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
  std::vector<uint8_t> out(plaintext.size() + kGcmTagSize);
  if (!platformAesGcmEncrypt(
          key.data(), key.size(), nonce, aad, plaintext, out.data(), out.data() + plaintext.size())) {
    secureZero(out.data(), out.size());
    throw std::runtime_error("AES-128-GCM encryption failed.");
  }
  return out;
}

bool aes128GcmDecrypt(
    const std::array<uint8_t, kAes128KeySize>& key,
    const std::array<uint8_t, kGcmNonceSize>& nonce,
    std::span<const uint8_t> aad,
    std::span<const uint8_t> ciphertextAndTag,
    std::vector<uint8_t>& outPlaintext) {
  if (ciphertextAndTag.size() < kGcmTagSize) {
    return false;
  }
  const size_t ctLen = ciphertextAndTag.size() - kGcmTagSize;
  outPlaintext.resize(ctLen);
  if (!platformAesGcmDecrypt(
          key.data(),
          key.size(),
          nonce,
          aad,
          ciphertextAndTag.subspan(0, ctLen),
          ciphertextAndTag.data() + ctLen,
          outPlaintext.data())) {
    outPlaintext.clear();
    return false;
  }
  return true;
}

std::vector<uint8_t> aes256GcmEncrypt(
    const std::array<uint8_t, kAes256KeySize>& key,
    const std::array<uint8_t, kGcmNonceSize>& nonce,
    std::span<const uint8_t> aad,
    std::span<const uint8_t> plaintext) {
  std::vector<uint8_t> out(plaintext.size() + kGcmTagSize);
  if (!platformAesGcmEncrypt(
          key.data(), key.size(), nonce, aad, plaintext, out.data(), out.data() + plaintext.size())) {
    secureZero(out.data(), out.size());
    throw std::runtime_error("AES-256-GCM encryption failed.");
  }
  return out;
}

bool aes256GcmDecrypt(
    const std::array<uint8_t, kAes256KeySize>& key,
    const std::array<uint8_t, kGcmNonceSize>& nonce,
    std::span<const uint8_t> aad,
    std::span<const uint8_t> ciphertextAndTag,
    std::vector<uint8_t>& outPlaintext) {
  if (ciphertextAndTag.size() < kGcmTagSize) {
    return false;
  }
  const size_t ctLen = ciphertextAndTag.size() - kGcmTagSize;
  outPlaintext.resize(ctLen);
  if (!platformAesGcmDecrypt(
          key.data(),
          key.size(),
          nonce,
          aad,
          ciphertextAndTag.subspan(0, ctLen),
          ciphertextAndTag.data() + ctLen,
          outPlaintext.data())) {
    outPlaintext.clear();
    return false;
  }
  return true;
}

// ============================================================================
// IETF RFC 9605 Section 4.3 Canonical SFrame Header & Packet Protect/Unprotect
// ============================================================================

size_t encodeSFrameHeaderInto(
    uint64_t keyId,
    uint64_t frameCounter,
    uint8_t out[kMaxSFrameHeaderSize]) noexcept {
  const bool extendedKid = keyId >= 8;
  const bool extendedCtr = frameCounter >= 8;
  const size_t kidLen = extendedKid ? minimalByteCount(keyId) : 0;
  const size_t ctrLen = extendedCtr ? minimalByteCount(frameCounter) : 0;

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

  size_t pos = 0;
  out[pos++] = configByte;

  if (extendedKid) {
    for (size_t i = 0; i < kidLen; ++i) {
      out[pos++] = static_cast<uint8_t>((keyId >> ((kidLen - 1 - i) * 8)) & 0xff);
    }
  }
  if (extendedCtr) {
    for (size_t i = 0; i < ctrLen; ++i) {
      out[pos++] = static_cast<uint8_t>((frameCounter >> ((ctrLen - 1 - i) * 8)) & 0xff);
    }
  }
  return pos;
}

std::vector<uint8_t> encodeSFrameHeader(uint64_t keyId, uint64_t frameCounter) {
  uint8_t buf[kMaxSFrameHeaderSize];
  const size_t len = encodeSFrameHeaderInto(keyId, frameCounter, buf);
  return std::vector<uint8_t>(buf, buf + len);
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

bool sframeEncryptInto(
    const DerivedKeyMaterial& material,
    uint64_t keyId,
    uint64_t frameCounter,
    std::span<const uint8_t> plaintext,
    uint8_t* outData,
    size_t outCapacity,
    size_t& outWritten,
    std::span<const uint8_t> extraAad) {
  outWritten = 0;
  if (material.aesKeySize != kAes128KeySize && material.aesKeySize != kAes256KeySize) {
    return false;
  }

  uint8_t headerBuf[kMaxSFrameHeaderSize];
  const size_t headerLen = encodeSFrameHeaderInto(keyId, frameCounter, headerBuf);
  if (plaintext.size() > std::numeric_limits<size_t>::max() - headerLen - kGcmTagSize) {
    return false;
  }
  const size_t totalLen = headerLen + plaintext.size() + kGcmTagSize;
  if (!outData || totalLen > outCapacity) {
    return false;
  }

  std::memcpy(outData, headerBuf, headerLen);

  constexpr size_t kStackAadCapacity = 64;
  uint8_t stackAad[kStackAadCapacity];
  std::vector<uint8_t> heapAad;
  std::span<const uint8_t> aadSpan(headerBuf, headerLen);
  if (!extraAad.empty()) {
    const size_t aadLen = headerLen + extraAad.size();
    if (aadLen <= kStackAadCapacity) {
      std::memcpy(stackAad, headerBuf, headerLen);
      std::memcpy(stackAad + headerLen, extraAad.data(), extraAad.size());
      aadSpan = std::span<const uint8_t>(stackAad, aadLen);
    } else {
      heapAad.resize(aadLen);
      std::memcpy(heapAad.data(), headerBuf, headerLen);
      std::memcpy(heapAad.data() + headerLen, extraAad.data(), extraAad.size());
      aadSpan = heapAad;
    }
  }

  const auto nonce = buildSFrameNonce(material.baseSalt, frameCounter);
  if (!platformAesGcmEncrypt(
          material.aesKey.data(),
          material.aesKeySize,
          nonce,
          aadSpan,
          plaintext,
          outData + headerLen,
          outData + headerLen + plaintext.size())) {
    secureZero(outData, totalLen);
    return false;
  }
  outWritten = totalLen;
  return true;
}

bool sframeDecryptInto(
    const DerivedKeyMaterial& material,
    const SFrameHeader& header,
    std::span<const uint8_t> packet,
    uint8_t* outData,
    size_t outCapacity,
    size_t& outWritten,
    std::span<const uint8_t> extraAad) {
  outWritten = 0;
  if (material.aesKeySize != kAes128KeySize && material.aesKeySize != kAes256KeySize) {
    return false;
  }
  if (header.headerLength == 0 || packet.size() < header.headerLength + kGcmTagSize) {
    return false;
  }

  const auto headerSpan = packet.subspan(0, header.headerLength);
  const size_t ctLen = packet.size() - header.headerLength - kGcmTagSize;
  if (ctLen > outCapacity || (ctLen > 0 && !outData)) {
    return false;
  }

  constexpr size_t kStackAadCapacity = 64;
  uint8_t stackAad[kStackAadCapacity];
  std::vector<uint8_t> heapAad;
  std::span<const uint8_t> aadSpan = headerSpan;
  if (!extraAad.empty()) {
    const size_t aadLen = headerSpan.size() + extraAad.size();
    if (aadLen <= kStackAadCapacity) {
      std::memcpy(stackAad, headerSpan.data(), headerSpan.size());
      std::memcpy(stackAad + headerSpan.size(), extraAad.data(), extraAad.size());
      aadSpan = std::span<const uint8_t>(stackAad, aadLen);
    } else {
      heapAad.resize(aadLen);
      std::memcpy(heapAad.data(), headerSpan.data(), headerSpan.size());
      std::memcpy(heapAad.data() + headerSpan.size(), extraAad.data(), extraAad.size());
      aadSpan = heapAad;
    }
  }

  const auto nonce = buildSFrameNonce(material.baseSalt, header.frameCounter);
  const auto ciphertext = packet.subspan(header.headerLength, ctLen);
  const uint8_t* tag = packet.data() + header.headerLength + ctLen;
  if (!platformAesGcmDecrypt(
          material.aesKey.data(), material.aesKeySize, nonce, aadSpan, ciphertext, tag, outData)) {
    return false;
  }
  outWritten = ctLen;
  return true;
}

std::vector<uint8_t> sframeEncrypt(
    const DerivedKeyMaterial& material,
    uint64_t keyId,
    uint64_t frameCounter,
    std::span<const uint8_t> plaintext,
    std::span<const uint8_t> extraAad) {
  uint8_t headerBuf[kMaxSFrameHeaderSize];
  const size_t headerLen = encodeSFrameHeaderInto(keyId, frameCounter, headerBuf);
  std::vector<uint8_t> packet(headerLen + plaintext.size() + kGcmTagSize);
  size_t written = 0;
  if (!sframeEncryptInto(
          material, keyId, frameCounter, plaintext, packet.data(), packet.size(), written, extraAad)) {
    secureZero(packet.data(), packet.size());
    throw std::runtime_error("SFrame AES-GCM encryption failed.");
  }
  packet.resize(written);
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
  const size_t ctLen = packet.size() - header.headerLength - kGcmTagSize;
  outPlaintext.resize(ctLen);
  size_t written = 0;
  if (!sframeDecryptInto(
          material, header, packet, outPlaintext.data(), outPlaintext.size(), written, extraAad)) {
    outPlaintext.clear();
    return false;
  }
  outPlaintext.resize(written);
  return true;
}

} // namespace margelo::nitro::webrtce2ee::crypto
