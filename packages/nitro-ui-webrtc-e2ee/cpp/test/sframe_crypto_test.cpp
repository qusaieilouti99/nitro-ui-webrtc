#ifndef __ANDROID__

#include <NitroWebRTCE2EE/SFrameCrypto.hpp>

#include <array>
#include <cassert>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <iostream>
#include <stdexcept>
#include <string>
#include <vector>

namespace {

using namespace margelo::nitro::webrtce2ee::crypto;

uint8_t hexNibble(char c) {
  if (c >= '0' && c <= '9') return static_cast<uint8_t>(c - '0');
  if (c >= 'a' && c <= 'f') return static_cast<uint8_t>(10 + (c - 'a'));
  if (c >= 'A' && c <= 'F') return static_cast<uint8_t>(10 + (c - 'A'));
  std::abort();
}

std::vector<uint8_t> fromHex(const char* hex) {
  const size_t len = std::strlen(hex);
  assert(len % 2 == 0);
  std::vector<uint8_t> out(len / 2);
  for (size_t i = 0; i < out.size(); ++i) {
    out[i] = static_cast<uint8_t>((hexNibble(hex[i * 2]) << 4) | hexNibble(hex[i * 2 + 1]));
  }
  return out;
}

template <size_t N>
std::array<uint8_t, N> fromHexArray(const char* hex) {
  auto v = fromHex(hex);
  assert(v.size() == N);
  std::array<uint8_t, N> out{};
  std::memcpy(out.data(), v.data(), N);
  return out;
}

std::string toHex(std::span<const uint8_t> data) {
  static constexpr char kHex[] = "0123456789abcdef";
  std::string out;
  out.reserve(data.size() * 2);
  for (uint8_t b : data) {
    out.push_back(kHex[b >> 4]);
    out.push_back(kHex[b & 0x0f]);
  }
  return out;
}

void expectEq(std::span<const uint8_t> actual, std::span<const uint8_t> expected, const char* label) {
  if (actual.size() != expected.size() ||
      std::memcmp(actual.data(), expected.data(), actual.size()) != 0) {
    std::cerr << "FAIL [" << label << "]\n"
              << "  expected: " << toHex(expected) << "\n"
              << "  actual:   " << toHex(actual) << "\n";
    std::exit(1);
  }
}

void testNistAes256GcmVectors() {
  struct GcmVector {
    const char* name;
    const char* key;
    const char* iv;
    const char* aad;
    const char* pt;
    const char* ct;
    const char* tag;
  };

  // Official NIST SP 800-38D / McGrew-Viega AES-256-GCM Test Cases 13, 14, 15, 16.
  const GcmVector vectors[] = {
      {
          "NIST-TC13-empty",
          "0000000000000000000000000000000000000000000000000000000000000000",
          "000000000000000000000000",
          "",
          "",
          "",
          "530f8afbc74536b9a963b4f1c4cb738b",
      },
      {
          "NIST-TC14-16B-zero",
          "0000000000000000000000000000000000000000000000000000000000000000",
          "000000000000000000000000",
          "",
          "00000000000000000000000000000000",
          "cea7403d4d606b6e074ec5d3baf39d18",
          "d0d1c8a799996bf0265b98b5d48ab919",
      },
      {
          "NIST-TC15-64B-no-aad",
          "feffe9928665731c6d6a8f9467308308feffe9928665731c6d6a8f9467308308",
          "cafebabefacedbaddecaf888",
          "",
          "d9313225f88406e5a55909c5aff5269a86a7a9531534f7da2e4c303d8a318a72"
          "1c3c0c95956809532fcf0e2449a6b525b16aedf5aa0de657ba637b391aafd255",
          "522dc1f099567d07f47f37a32a84427d643a8cdcbfe5c0c97598a2bd2555d1aa"
          "8cb08e48590dbb3da7b08b1056828838c5f61e6393ba7a0abcc9f662898015ad",
          "b094dac5d93471bdec1a502270e3cc6c",
      },
      {
          "NIST-TC16-60B-with-20B-aad",
          "feffe9928665731c6d6a8f9467308308feffe9928665731c6d6a8f9467308308",
          "cafebabefacedbaddecaf888",
          "feedfacedeadbeeffeedfacedeadbeefabaddad2",
          "d9313225f88406e5a55909c5aff5269a86a7a9531534f7da2e4c303d8a318a72"
          "1c3c0c95956809532fcf0e2449a6b525b16aedf5aa0de657ba637b39",
          "522dc1f099567d07f47f37a32a84427d643a8cdcbfe5c0c97598a2bd2555d1aa"
          "8cb08e48590dbb3da7b08b1056828838c5f61e6393ba7a0abcc9f662",
          "76fc6ece0f4e1768cddf8853bb2d551b",
      },
  };

  for (const auto& v : vectors) {
    const auto key = fromHexArray<kAes256KeySize>(v.key);
    const auto iv = fromHexArray<kGcmNonceSize>(v.iv);
    const auto aad = fromHex(v.aad);
    const auto pt = fromHex(v.pt);
    auto expected = fromHex(v.ct);
    const auto expectedTag = fromHex(v.tag);
    expected.insert(expected.end(), expectedTag.begin(), expectedTag.end());

    const auto actual = aes256GcmEncrypt(key, iv, aad, pt);
    expectEq(actual, expected, v.name);

    std::vector<uint8_t> decrypted;
    if (!aes256GcmDecrypt(key, iv, aad, actual, decrypted)) {
      std::cerr << "FAIL [" << v.name << "] decrypt returned false\n";
      std::exit(1);
    }
    expectEq(decrypted, pt, v.name);

    // 1-bit tag tamper must fail.
    auto badTag = actual;
    badTag.back() ^= 0x01;
    std::vector<uint8_t> badOut;
    if (aes256GcmDecrypt(key, iv, aad, badTag, badOut)) {
      std::cerr << "FAIL [" << v.name << "] accepted tampered tag\n";
      std::exit(1);
    }

    // 1-bit AAD tamper must fail.
    auto badAad = aad;
    if (badAad.empty()) {
      badAad.push_back(0x01);
    } else {
      badAad[0] ^= 0x80;
    }
    if (aes256GcmDecrypt(key, iv, badAad, actual, badOut)) {
      std::cerr << "FAIL [" << v.name << "] accepted tampered AAD\n";
      std::exit(1);
    }
  }

  // Multi-block (4096+13 bytes) round-trip exercising 4-way interleaved CTR + tail block.
  const auto key = fromHexArray<kAes256KeySize>(
      "000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f");
  const auto iv = fromHexArray<kGcmNonceSize>("aabbccddeeff001122334455");
  std::vector<uint8_t> bigPt(4109);
  for (size_t i = 0; i < bigPt.size(); ++i) bigPt[i] = static_cast<uint8_t>((i * 37 + 11) & 0xff);
  const std::vector<uint8_t> bigAad = {0x4E, 0x57, 0x01, 0x00, 0x00, 0x00, 0x01, 0x67, 0x42};
  auto ct = aes256GcmEncrypt(key, iv, bigAad, bigPt);
  std::vector<uint8_t> rt;
  assert(aes256GcmDecrypt(key, iv, bigAad, ct, rt));
  expectEq(rt, bigPt, "AES-256-GCM-4109B-roundtrip");

  std::cout << "PASS: NIST SP 800-38D AES-256-GCM test vectors (TC13-16 + tamper + 4KB)\n";
}

void testRfc5869HkdfVectors() {
  // RFC 5869 Test Case 1
  {
    const auto ikm = fromHex("0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b");
    const auto salt = fromHex("000102030405060708090a0b0c");
    const auto info = fromHex("f0f1f2f3f4f5f6f7f8f9");
    const auto expected = fromHex(
        "3cb25f25faacd57a90434f64d0362f2a2d2d0a90cf1a5a4c5db02d56ecc4c5bf"
        "34007208d5b887185865");
    const auto actual = hkdfSha256(ikm, salt, info, 42);
    expectEq(actual, expected, "RFC5869-TC1");
  }

  // RFC 5869 Test Case 2 (longer inputs/outputs)
  {
    std::vector<uint8_t> ikm(80), salt(80), info(80);
    for (uint8_t i = 0; i < 80; ++i) {
      ikm[i] = i;
      salt[i] = static_cast<uint8_t>(0x60 + i);
      info[i] = static_cast<uint8_t>(0xb0 + i);
    }
    const auto expected = fromHex(
        "b11e398dc80327a1c8e7f78c596a49344f012eda2d4efad8a050cc4c19afa97c"
        "59045a99cac7827271cb41c65e590e09da3275600c2f09b8367793a9aca3db71"
        "cc30c58179ec3e87c14c01d5c1f3434f1d87");
    const auto actual = hkdfSha256(ikm, salt, info, 82);
    expectEq(actual, expected, "RFC5869-TC2");
  }

  // RFC 5869 Test Case 3 (zero-length salt & info)
  {
    const auto ikm = fromHex("0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b");
    const auto expected = fromHex(
        "8da4e775a563c18f715f802a063c5a31b8a11f5c5ee1879ec3454e5f3c738d2d"
        "9d201395faa4b61a96c8");
    const auto actual = hkdfSha256(ikm, {}, {}, 42);
    expectEq(actual, expected, "RFC5869-TC3");
  }

  // RFC 5869 bounds check (> 255 * 32 must throw)
  bool threw = false;
  try {
    const std::array<uint8_t, 16> k{};
    (void)hkdfSha256(k, {}, {}, 255 * kSha256Size + 1);
  } catch (const std::invalid_argument&) {
    threw = true;
  }
  assert(threw);

  std::cout << "PASS: RFC 5869 HKDF-SHA256 Test Cases 1, 2, 3 + max-length guard\n";
}

void testSFrameAndRatchet() {
  const auto rawKey = fromHex("0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef");
  const auto mat0 = deriveSFrameMaterial(rawKey, "nitro-e2ee-test-salt", 1);
  assert(mat0.generation == 1);

  const std::vector<uint8_t> payload = {'H', 'e', 'l', 'l', 'o', ' ', 'S', 'F', 'r', 'a', 'm', 'e', '!'};
  const std::vector<uint8_t> extraAad = {0x4E, 0x57, 0x01, 0x00, 0x00, 0x00, 0x01, 0x67, 0x64};

  // Round-trip without extraAad (DataChannel mode)
  {
    const uint64_t ctr = (0x12345ULL << 32) | 42ULL;
    const auto pkt = sframeEncrypt(mat0, 0, ctr, payload);
    SFrameHeader hdr{};
    assert(parseSFrameHeader(pkt, hdr));
    assert(hdr.keyId == 0);
    assert(hdr.frameCounter == ctr);

    std::vector<uint8_t> out;
    assert(sframeDecrypt(mat0, hdr, pkt, out));
    expectEq(out, payload, "SFrame-no-extraAad");

    // Header tamper must fail authentication
    auto badHdr = pkt;
    badHdr[1] ^= 0x01;
    SFrameHeader hdr2{};
    assert(parseSFrameHeader(badHdr, hdr2));
    assert(!sframeDecrypt(mat0, hdr2, badHdr, out));
  }

  // Round-trip with extraAad (RTP media + H.264 SPS/PPS prefix)
  {
    const uint64_t ctr = (0xabcdeULL << 32) | 7ULL;
    const auto pkt = sframeEncrypt(mat0, 42, ctr, payload, extraAad);
    SFrameHeader hdr{};
    assert(parseSFrameHeader(pkt, hdr));
    assert(hdr.keyId == 42);
    assert(hdr.frameCounter == ctr);

    std::vector<uint8_t> out;
    assert(sframeDecrypt(mat0, hdr, pkt, out, extraAad));
    expectEq(out, payload, "SFrame-with-extraAad");

    // Empty extraAad must fail
    assert(!sframeDecrypt(mat0, hdr, pkt, out, {}));

    // Tampered mediaType in extraAad must fail
    auto badExtra = extraAad;
    badExtra[2] = 0x00; // audio instead of video
    assert(!sframeDecrypt(mat0, hdr, pkt, out, badExtra));

    // Tampered SPS byte in extraAad must fail
    auto badSps = extraAad;
    badSps.back() ^= 0x01;
    assert(!sframeDecrypt(mat0, hdr, pkt, out, badSps));
  }

  // Distinct counters produce distinct ciphertexts; ratcheted key decrypts ratcheted frames only
  {
    const auto pkt1 = sframeEncrypt(mat0, 0, 1, payload);
    const auto pkt2 = sframeEncrypt(mat0, 0, 2, payload);
    assert(pkt1 != pkt2);

    const auto nextRaw = ratchetRawKey(mat0.rawKey, "nitro-e2ee-test-salt");
    const auto mat1 = deriveSFrameMaterial(nextRaw, "nitro-e2ee-test-salt", 2);
    const auto pktRatchet = sframeEncrypt(mat1, 0, 3, payload);
    SFrameHeader hdr{};
    assert(parseSFrameHeader(pktRatchet, hdr));

    std::vector<uint8_t> out;
    assert(!sframeDecrypt(mat0, hdr, pktRatchet, out));
    assert(sframeDecrypt(mat1, hdr, pktRatchet, out));
    expectEq(out, payload, "SFrame-ratchet");
  }

  // Secure zeroization check
  {
    uint8_t secret[32];
    std::memset(secret, 0xA5, sizeof(secret));
    secureZero(secret, sizeof(secret));
    for (uint8_t b : secret) {
      assert(b == 0);
    }
  }

  std::cout << "PASS: SFrame round-trip, extraAad binding, header tamper, ratchet & secureZero\n";
}

} // namespace

int main() {
  testNistAes256GcmVectors();
  testRfc5869HkdfVectors();
  testSFrameAndRatchet();
  std::cout << "ALL SFRAME CRYPTO TESTS PASSED!\n";
  return 0;
}

#endif // !__ANDROID__
