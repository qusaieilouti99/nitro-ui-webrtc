#include <NitroWebRTCE2EE/SFrameCrypto.hpp>

#include <algorithm>
#include <cstring>

namespace margelo::nitro::webrtce2ee::crypto {
namespace {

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

inline uint32_t rotr32(uint32_t x, uint32_t n) {
  return (x >> n) | (x << (32 - n));
}

inline uint32_t loadBE32(const uint8_t* p) {
  return (static_cast<uint32_t>(p[0]) << 24) |
         (static_cast<uint32_t>(p[1]) << 16) |
         (static_cast<uint32_t>(p[2]) << 8) |
         static_cast<uint32_t>(p[3]);
}

inline void storeBE32(uint8_t* p, uint32_t v) {
  p[0] = static_cast<uint8_t>(v >> 24);
  p[1] = static_cast<uint8_t>(v >> 16);
  p[2] = static_cast<uint8_t>(v >> 8);
  p[3] = static_cast<uint8_t>(v);
}

inline void storeBE64(uint8_t* p, uint64_t v) {
  for (int i = 0; i < 8; ++i) {
    p[i] = static_cast<uint8_t>(v >> ((7 - i) * 8));
  }
}

inline uint64_t loadBE64(const uint8_t* p) {
  uint64_t v = 0;
  for (int i = 0; i < 8; ++i) {
    v = (v << 8) | p[i];
  }
  return v;
}

constexpr uint8_t kAesSbox[256] = {
    0x63,0x7c,0x77,0x7b,0xf2,0x6b,0x6f,0xc5,0x30,0x01,0x67,0x2b,0xfe,0xd7,0xab,0x76,
    0xca,0x82,0xc9,0x7d,0xfa,0x59,0x47,0xf0,0xad,0xd4,0xa2,0xaf,0x9c,0xa4,0x72,0xc0,
    0xb7,0xfd,0x93,0x26,0x36,0x3f,0xf7,0xcc,0x34,0xa5,0xe5,0xf1,0x71,0xd8,0x31,0x15,
    0x04,0xc7,0x23,0xc3,0x18,0x96,0x05,0x9a,0x07,0x12,0x80,0xe2,0xeb,0x27,0xb2,0x75,
    0x09,0x83,0x2c,0x1a,0x1b,0x6e,0x5a,0xa0,0x52,0x3b,0xd6,0xb3,0x29,0xe3,0x2f,0x84,
    0x53,0xd1,0x00,0xed,0x20,0xfc,0xb1,0x5b,0x6a,0xcb,0xbe,0x39,0x4a,0x4c,0x58,0xcf,
    0xd0,0xef,0xaa,0xfb,0x43,0x4d,0x33,0x85,0x45,0xf9,0x02,0x7f,0x50,0x3c,0x9f,0xa8,
    0x51,0xa3,0x40,0x8f,0x92,0x9d,0x38,0xf5,0xbc,0xb6,0xda,0x21,0x10,0xff,0xf3,0xd2,
    0xcd,0x0c,0x13,0xec,0x5f,0x97,0x44,0x17,0xc4,0xa7,0x7e,0x3d,0x64,0x5d,0x19,0x73,
    0x60,0x81,0x4f,0xdc,0x22,0x2a,0x90,0x88,0x46,0xee,0xb8,0x14,0xde,0x5e,0x0b,0xdb,
    0xe0,0x32,0x3a,0x0a,0x49,0x06,0x24,0x5c,0xc2,0xd3,0xac,0x62,0x91,0x95,0xe4,0x79,
    0xe7,0xc8,0x37,0x6d,0x8d,0xd5,0x4e,0xa9,0x6c,0x56,0xf4,0xea,0x65,0x7a,0xae,0x08,
    0xba,0x78,0x25,0x2e,0x1c,0xa6,0xb4,0xc6,0xe8,0xdd,0x74,0x1f,0x4b,0xbd,0x8b,0x8a,
    0x70,0x3e,0xb5,0x66,0x48,0x03,0xf6,0x0e,0x61,0x35,0x57,0xb9,0x86,0xc1,0x1d,0x9e,
    0xe1,0xf8,0x98,0x11,0x69,0xd9,0x8e,0x94,0x9b,0x1e,0x87,0xe9,0xce,0x55,0x28,0xdf,
    0x8c,0xa1,0x89,0x0d,0xbf,0xe6,0x42,0x68,0x41,0x99,0x2d,0x0f,0xb0,0x54,0xbb,0x16,
};

constexpr uint8_t kRcon[8] = {0x01, 0x02, 0x04, 0x08, 0x10, 0x20, 0x40, 0x80};

inline uint8_t xtime(uint8_t x) {
  return static_cast<uint8_t>((x << 1) ^ (((x >> 7) & 1) * 0x1b));
}

struct Aes256RoundKeys {
  std::array<uint8_t, 240> rk{};
};

Aes256RoundKeys expandAes256Key(const std::array<uint8_t, kAes256KeySize>& key) {
  Aes256RoundKeys out;
  std::memcpy(out.rk.data(), key.data(), 32);
  size_t bytesGenerated = 32;
  size_t rconIdx = 0;
  uint8_t temp[4];

  while (bytesGenerated < 240) {
    std::memcpy(temp, out.rk.data() + bytesGenerated - 4, 4);
    if (bytesGenerated % 32 == 0) {
      uint8_t t = temp[0];
      temp[0] = kAesSbox[temp[1]] ^ kRcon[rconIdx++];
      temp[1] = kAesSbox[temp[2]];
      temp[2] = kAesSbox[temp[3]];
      temp[3] = kAesSbox[t];
    } else if (bytesGenerated % 32 == 16) {
      for (int i = 0; i < 4; ++i) temp[i] = kAesSbox[temp[i]];
    }
    for (int i = 0; i < 4; ++i) {
      out.rk[bytesGenerated] = out.rk[bytesGenerated - 32] ^ temp[i];
      ++bytesGenerated;
    }
  }
  return out;
}

void aes256EncryptBlock(const Aes256RoundKeys& keys, const uint8_t in[16], uint8_t out[16]) {
  uint8_t s[16];
  for (int i = 0; i < 16; ++i) s[i] = in[i] ^ keys.rk[i];

  for (int round = 1; round <= 14; ++round) {
    for (int i = 0; i < 16; ++i) s[i] = kAesSbox[s[i]];

    uint8_t tmp = s[1]; s[1] = s[5]; s[5] = s[9]; s[9] = s[13]; s[13] = tmp;
    std::swap(s[2], s[10]); std::swap(s[6], s[14]);
    tmp = s[15]; s[15] = s[11]; s[11] = s[7]; s[7] = s[3]; s[3] = tmp;

    if (round < 14) {
      for (int c = 0; c < 4; ++c) {
        int i = c * 4;
        uint8_t a0 = s[i], a1 = s[i + 1], a2 = s[i + 2], a3 = s[i + 3];
        uint8_t t = a0 ^ a1 ^ a2 ^ a3;
        s[i]     = a0 ^ t ^ xtime(a0 ^ a1);
        s[i + 1] = a1 ^ t ^ xtime(a1 ^ a2);
        s[i + 2] = a2 ^ t ^ xtime(a2 ^ a3);
        s[i + 3] = a3 ^ t ^ xtime(a3 ^ a0);
      }
    }

    const uint8_t* rk = keys.rk.data() + round * 16;
    for (int i = 0; i < 16; ++i) s[i] ^= rk[i];
  }
  std::memcpy(out, s, 16);
}

// Multiplication in GF(2^128) with NIST SP 800-38D polynomial x^128 + x^7 + x^2 + x + 1.
void gf128Mul(const uint8_t X[16], const uint8_t Y[16], uint8_t Z[16]) {
  uint64_t zh = 0, zl = 0;
  uint64_t vh = loadBE64(Y);
  uint64_t vl = loadBE64(Y + 8);

  for (int i = 0; i < 16; ++i) {
    uint8_t b = X[i];
    for (int bit = 7; bit >= 0; --bit) {
      if ((b >> bit) & 1) {
        zh ^= vh;
        zl ^= vl;
      }
      bool lsb = (vl & 1ULL) != 0;
      vl = (vl >> 1) | (vh << 63);
      vh >>= 1;
      if (lsb) {
        vh ^= 0xe100000000000000ULL;
      }
    }
  }
  storeBE64(Z, zh);
  storeBE64(Z + 8, zl);
}

void ghashUpdate(const uint8_t H[16], uint8_t Y[16], std::span<const uint8_t> data) {
  size_t offset = 0;
  while (offset < data.size()) {
    size_t chunk = std::min<size_t>(16, data.size() - offset);
    for (size_t i = 0; i < chunk; ++i) {
      Y[i] ^= data[offset + i];
    }
    uint8_t next[16];
    gf128Mul(Y, H, next);
    std::memcpy(Y, next, 16);
    offset += chunk;
  }
}

void gcmComputeTag(
    const Aes256RoundKeys& rk,
    const uint8_t H[16],
    const uint8_t J0[16],
    std::span<const uint8_t> aad,
    std::span<const uint8_t> ciphertext,
    uint8_t outTag[16]) {
  uint8_t S[16] = {};
  ghashUpdate(H, S, aad);
  ghashUpdate(H, S, ciphertext);

  uint8_t lenBlock[16];
  storeBE64(lenBlock, static_cast<uint64_t>(aad.size()) * 8ULL);
  storeBE64(lenBlock + 8, static_cast<uint64_t>(ciphertext.size()) * 8ULL);
  ghashUpdate(H, S, lenBlock);

  uint8_t encJ0[16];
  aes256EncryptBlock(rk, J0, encJ0);
  for (int i = 0; i < 16; ++i) {
    outTag[i] = S[i] ^ encJ0[i];
  }
}

void gctrApply(
    const Aes256RoundKeys& rk,
    const uint8_t J0[16],
    std::span<const uint8_t> input,
    uint8_t* output) {
  uint8_t ctr[16];
  std::memcpy(ctr, J0, 16);
  uint32_t counter = loadBE32(ctr + 12);

  size_t offset = 0;
  while (offset < input.size()) {
    ++counter;
    storeBE32(ctr + 12, counter);
    uint8_t keystream[16];
    aes256EncryptBlock(rk, ctr, keystream);
    size_t chunk = std::min<size_t>(16, input.size() - offset);
    for (size_t i = 0; i < chunk; ++i) {
      output[offset + i] = input[offset + i] ^ keystream[i];
    }
    offset += chunk;
  }
}

std::array<uint8_t, kGcmNonceSize> buildSFrameNonce(
    const std::array<uint8_t, kGcmNonceSize>& baseSalt,
    uint64_t frameCounter) {
  std::array<uint8_t, kGcmNonceSize> nonce = baseSalt;
  for (int i = 0; i < 8; ++i) {
    nonce[kGcmNonceSize - 1 - i] ^= static_cast<uint8_t>((frameCounter >> (i * 8)) & 0xff);
  }
  return nonce;
}

size_t minimalByteCount(uint64_t value) {
  size_t len = 1;
  while (len < 8 && (value >> (len * 8)) != 0) {
    ++len;
  }
  return len;
}

} // namespace

std::array<uint8_t, kSha256Size> sha256(std::span<const uint8_t> data) {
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

  uint32_t w[64];
  for (size_t offset = 0; offset < totalLen; offset += 64) {
    for (int i = 0; i < 16; ++i) {
      w[i] = loadBE32(padded.data() + offset + i * 4);
    }
    for (int i = 16; i < 64; ++i) {
      uint32_t s0 = rotr32(w[i - 15], 7) ^ rotr32(w[i - 15], 18) ^ (w[i - 15] >> 3);
      uint32_t s1 = rotr32(w[i - 2], 17) ^ rotr32(w[i - 2], 19) ^ (w[i - 2] >> 10);
      w[i] = w[i - 16] + s0 + w[i - 7] + s1;
    }

    uint32_t a = h[0], b = h[1], c = h[2], d = h[3];
    uint32_t e = h[4], f = h[5], g = h[6], hh = h[7];

    for (int i = 0; i < 64; ++i) {
      uint32_t S1 = rotr32(e, 6) ^ rotr32(e, 11) ^ rotr32(e, 25);
      uint32_t ch = (e & f) ^ ((~e) & g);
      uint32_t temp1 = hh + S1 + ch + kSha256K[i] + w[i];
      uint32_t S0 = rotr32(a, 2) ^ rotr32(a, 13) ^ rotr32(a, 22);
      uint32_t maj = (a & b) ^ (a & c) ^ (b & c);
      uint32_t temp2 = S0 + maj;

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
  return out;
}

std::array<uint8_t, kSha256Size> hmacSha256(
    std::span<const uint8_t> key,
    std::span<const uint8_t> data) {
  std::array<uint8_t, 64> blockKey{};
  if (key.size() > 64) {
    auto hashed = sha256(key);
    std::memcpy(blockKey.data(), hashed.data(), kSha256Size);
  } else if (!key.empty()) {
    std::memcpy(blockKey.data(), key.data(), key.size());
  }

  std::vector<uint8_t> inner(64 + data.size());
  for (size_t i = 0; i < 64; ++i) inner[i] = blockKey[i] ^ 0x36;
  if (!data.empty()) std::memcpy(inner.data() + 64, data.data(), data.size());
  auto innerHash = sha256(inner);

  std::array<uint8_t, 64 + kSha256Size> outer{};
  for (size_t i = 0; i < 64; ++i) outer[i] = blockKey[i] ^ 0x5c;
  std::memcpy(outer.data() + 64, innerHash.data(), kSha256Size);
  return sha256(outer);
}

std::vector<uint8_t> hkdfSha256(
    std::span<const uint8_t> ikm,
    std::span<const uint8_t> salt,
    std::span<const uint8_t> info,
    size_t outputLen) {
  auto prk = hmacSha256(salt, ikm);
  std::vector<uint8_t> okm;
  okm.reserve(outputLen);
  std::array<uint8_t, kSha256Size> prev{};
  size_t prevLen = 0;
  uint8_t counter = 1;

  while (okm.size() < outputLen) {
    std::vector<uint8_t> input;
    input.reserve(prevLen + info.size() + 1);
    input.insert(input.end(), prev.begin(), prev.begin() + prevLen);
    input.insert(input.end(), info.begin(), info.end());
    input.push_back(counter++);
    prev = hmacSha256(prk, input);
    prevLen = kSha256Size;
    size_t take = std::min(kSha256Size, outputLen - okm.size());
    okm.insert(okm.end(), prev.begin(), prev.begin() + take);
  }
  return okm;
}

DerivedKeyMaterial deriveSFrameMaterial(
    std::span<const uint8_t> rawKey,
    std::string_view ratchetSalt) {
  std::span<const uint8_t> saltSpan(
      reinterpret_cast<const uint8_t*>(ratchetSalt.data()), ratchetSalt.size());
  constexpr std::string_view kKeyInfo = "NitroUI-SFrame-AES256GCM-Key";
  constexpr std::string_view kSaltInfo = "NitroUI-SFrame-AES256GCM-Salt";

  auto derivedKey = hkdfSha256(
      rawKey,
      saltSpan,
      std::span<const uint8_t>(reinterpret_cast<const uint8_t*>(kKeyInfo.data()), kKeyInfo.size()),
      kAes256KeySize);
  auto derivedSalt = hkdfSha256(
      rawKey,
      saltSpan,
      std::span<const uint8_t>(reinterpret_cast<const uint8_t*>(kSaltInfo.data()), kSaltInfo.size()),
      kGcmNonceSize);

  DerivedKeyMaterial mat;
  std::memcpy(mat.aesKey.data(), derivedKey.data(), kAes256KeySize);
  std::memcpy(mat.baseSalt.data(), derivedSalt.data(), kGcmNonceSize);
  mat.rawKey.assign(rawKey.begin(), rawKey.end());
  return mat;
}

std::vector<uint8_t> ratchetRawKey(
    std::span<const uint8_t> rawKey,
    std::string_view ratchetSalt) {
  std::span<const uint8_t> saltSpan(
      reinterpret_cast<const uint8_t*>(ratchetSalt.data()), ratchetSalt.size());
  constexpr std::string_view kRatchetInfo = "NitroUI-SFrame-Ratchet-Key";
  return hkdfSha256(
      rawKey,
      saltSpan,
      std::span<const uint8_t>(reinterpret_cast<const uint8_t*>(kRatchetInfo.data()), kRatchetInfo.size()),
      kAes256KeySize);
}

std::vector<uint8_t> aes256GcmEncrypt(
    const std::array<uint8_t, kAes256KeySize>& key,
    const std::array<uint8_t, kGcmNonceSize>& nonce,
    std::span<const uint8_t> aad,
    std::span<const uint8_t> plaintext) {
  const auto rk = expandAes256Key(key);
  uint8_t zero[16] = {};
  uint8_t H[16];
  aes256EncryptBlock(rk, zero, H);

  uint8_t J0[16] = {};
  std::memcpy(J0, nonce.data(), kGcmNonceSize);
  J0[15] = 1;

  std::vector<uint8_t> out(plaintext.size() + kGcmTagSize);
  gctrApply(rk, J0, plaintext, out.data());
  gcmComputeTag(
      rk,
      H,
      J0,
      aad,
      std::span<const uint8_t>(out.data(), plaintext.size()),
      out.data() + plaintext.size());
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
  const auto rk = expandAes256Key(key);
  uint8_t zero[16] = {};
  uint8_t H[16];
  aes256EncryptBlock(rk, zero, H);

  uint8_t J0[16] = {};
  std::memcpy(J0, nonce.data(), kGcmNonceSize);
  J0[15] = 1;

  uint8_t expectedTag[16];
  gcmComputeTag(rk, H, J0, aad, ciphertextAndTag.subspan(0, ctLen), expectedTag);

  uint8_t diff = 0;
  for (size_t i = 0; i < kGcmTagSize; ++i) {
    diff |= expectedTag[i] ^ ciphertextAndTag[ctLen + i];
  }
  if (diff != 0) {
    return false;
  }

  outPlaintext.resize(ctLen);
  gctrApply(rk, J0, ciphertextAndTag.subspan(0, ctLen), outPlaintext.data());
  return true;
}

std::vector<uint8_t> sframeEncrypt(
    const DerivedKeyMaterial& material,
    uint32_t keyId,
    uint64_t frameCounter,
    std::span<const uint8_t> plaintext) {
  const size_t ctrLen = minimalByteCount(frameCounter);
  const bool extendedKid = keyId >= 8;
  const size_t kidLen = extendedKid ? minimalByteCount(keyId) : 0;

  std::vector<uint8_t> header;
  header.reserve(1 + kidLen + ctrLen);

  uint8_t configByte = static_cast<uint8_t>(((ctrLen - 1) & 0x07) << 4);
  if (extendedKid) {
    configByte |= 0x08;
    configByte |= static_cast<uint8_t>((kidLen - 1) & 0x07);
  } else {
    configByte |= static_cast<uint8_t>(keyId & 0x07);
  }
  header.push_back(configByte);

  if (extendedKid) {
    for (size_t i = 0; i < kidLen; ++i) {
      header.push_back(static_cast<uint8_t>((keyId >> ((kidLen - 1 - i) * 8)) & 0xff));
    }
  }
  for (size_t i = 0; i < ctrLen; ++i) {
    header.push_back(static_cast<uint8_t>((frameCounter >> ((ctrLen - 1 - i) * 8)) & 0xff));
  }

  const auto nonce = buildSFrameNonce(material.baseSalt, frameCounter);
  const auto encrypted = aes256GcmEncrypt(material.aesKey, nonce, header, plaintext);

  std::vector<uint8_t> packet;
  packet.reserve(header.size() + encrypted.size());
  packet.insert(packet.end(), header.begin(), header.end());
  packet.insert(packet.end(), encrypted.begin(), encrypted.end());
  return packet;
}

bool parseSFrameHeader(std::span<const uint8_t> packet, SFrameHeader& outHeader) {
  if (packet.size() < 2 + kGcmTagSize) {
    return false;
  }
  const uint8_t configByte = packet[0];
  if ((configByte & 0x80) != 0) {
    return false;
  }
  const size_t ctrLen = ((configByte >> 4) & 0x07) + 1;
  const bool extendedKid = (configByte & 0x08) != 0;
  size_t pos = 1;
  uint32_t keyId = 0;

  if (extendedKid) {
    const size_t kidLen = (configByte & 0x07) + 1;
    if (kidLen > 4 || pos + kidLen + ctrLen + kGcmTagSize > packet.size()) {
      return false;
    }
    for (size_t i = 0; i < kidLen; ++i) {
      keyId = (keyId << 8) | packet[pos++];
    }
  } else {
    keyId = configByte & 0x07;
    if (pos + ctrLen + kGcmTagSize > packet.size()) {
      return false;
    }
  }

  uint64_t ctr = 0;
  for (size_t i = 0; i < ctrLen; ++i) {
    ctr = (ctr << 8) | packet[pos++];
  }

  outHeader.keyId = keyId;
  outHeader.frameCounter = ctr;
  outHeader.headerLength = pos;
  return true;
}

bool sframeDecrypt(
    const DerivedKeyMaterial& material,
    const SFrameHeader& header,
    std::span<const uint8_t> packet,
    std::vector<uint8_t>& outPlaintext) {
  if (packet.size() < header.headerLength + kGcmTagSize) {
    return false;
  }
  const auto aad = packet.subspan(0, header.headerLength);
  const auto payload = packet.subspan(header.headerLength);
  const auto nonce = buildSFrameNonce(material.baseSalt, header.frameCounter);
  return aes256GcmDecrypt(material.aesKey, nonce, aad, payload, outPlaintext);
}

} // namespace margelo::nitro::webrtce2ee::crypto
