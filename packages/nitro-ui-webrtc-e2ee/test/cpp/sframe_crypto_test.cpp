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

void testNistAes128GcmVectors() {
  struct GcmVector {
    const char* name;
    const char* key;
    const char* iv;
    const char* aad;
    const char* pt;
    const char* ct;
    const char* tag;
  };

  // Official NIST SP 800-38D / McGrew-Viega AES-128-GCM Test Cases 1, 2, 3, 4.
  const GcmVector vectors[] = {
      {
          "NIST-TC1-empty",
          "00000000000000000000000000000000",
          "000000000000000000000000",
          "",
          "",
          "",
          "58e2fccefa7e3061367f1d57a4e7455a",
      },
      {
          "NIST-TC2-16B-zero",
          "00000000000000000000000000000000",
          "000000000000000000000000",
          "",
          "00000000000000000000000000000000",
          "0388dace60b6a392f328c2b971b2fe78",
          "ab6e47d42cec13bdf53a67b21257bddf",
      },
      {
          "NIST-TC3-64B-no-aad",
          "feffe9928665731c6d6a8f9467308308",
          "cafebabefacedbaddecaf888",
          "",
          "d9313225f88406e5a55909c5aff5269a86a7a9531534f7da2e4c303d8a318a72"
          "1c3c0c95956809532fcf0e2449a6b525b16aedf5aa0de657ba637b391aafd255",
          "42831ec2217774244b7221b784d0d49ce3aa212f2c02a4e035c17e2329aca12e"
          "21d514b25466931c7d8f6a5aac84aa051ba30b396a0aac973d58e091473f5985",
          "4d5c2af327cd64a62cf35abd2ba6fab4",
      },
      {
          "NIST-TC4-60B-with-20B-aad",
          "feffe9928665731c6d6a8f9467308308",
          "cafebabefacedbaddecaf888",
          "feedfacedeadbeeffeedfacedeadbeefabaddad2",
          "d9313225f88406e5a55909c5aff5269a86a7a9531534f7da2e4c303d8a318a72"
          "1c3c0c95956809532fcf0e2449a6b525b16aedf5aa0de657ba637b39",
          "42831ec2217774244b7221b784d0d49ce3aa212f2c02a4e035c17e2329aca12e"
          "21d514b25466931c7d8f6a5aac84aa051ba30b396a0aac973d58e091",
          "5bc94fbc3221a5db94fae95ae7121a47",
      },
  };

  for (const auto& v : vectors) {
    const auto key = fromHexArray<kAes128KeySize>(v.key);
    const auto iv = fromHexArray<kGcmNonceSize>(v.iv);
    const auto aad = fromHex(v.aad);
    const auto pt = fromHex(v.pt);
    auto expected = fromHex(v.ct);
    const auto expectedTag = fromHex(v.tag);
    expected.insert(expected.end(), expectedTag.begin(), expectedTag.end());

    const auto actual = aes128GcmEncrypt(key, iv, aad, pt);
    expectEq(actual, expected, v.name);

    std::vector<uint8_t> decrypted;
    if (!aes128GcmDecrypt(key, iv, aad, actual, decrypted)) {
      std::cerr << "FAIL [" << v.name << "] decrypt returned false\n";
      std::exit(1);
    }
    expectEq(decrypted, pt, v.name);

    auto badTag = actual;
    badTag.back() ^= 0x01;
    std::vector<uint8_t> badOut;
    if (aes128GcmDecrypt(key, iv, aad, badTag, badOut)) {
      std::cerr << "FAIL [" << v.name << "] accepted tampered tag\n";
      std::exit(1);
    }

    auto badAad = aad;
    if (badAad.empty()) {
      badAad.push_back(0x01);
    } else {
      badAad[0] ^= 0x80;
    }
    if (aes128GcmDecrypt(key, iv, badAad, actual, badOut)) {
      std::cerr << "FAIL [" << v.name << "] accepted tampered AAD\n";
      std::exit(1);
    }
  }

  // Multi-block (4096+13 bytes) round-trip exercising 4-way interleaved AES-128 CTR + tail block.
  const auto key = fromHexArray<kAes128KeySize>("000102030405060708090a0b0c0d0e0f");
  const auto iv = fromHexArray<kGcmNonceSize>("aabbccddeeff001122334455");
  std::vector<uint8_t> bigPt(4109);
  for (size_t i = 0; i < bigPt.size(); ++i) bigPt[i] = static_cast<uint8_t>((i * 29 + 7) & 0xff);
  const std::vector<uint8_t> bigAad = {0x99, 0x01, 0x23, 0x45, 0x67};
  auto ct = aes128GcmEncrypt(key, iv, bigAad, bigPt);
  std::vector<uint8_t> rt;
  assert(aes128GcmDecrypt(key, iv, bigAad, ct, rt));
  expectEq(rt, bigPt, "AES-128-GCM-4109B-roundtrip");

  std::cout << "PASS: NIST SP 800-38D AES-128-GCM test vectors (TC1-4 + tamper + 4KB)\n";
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

void testFips180Sha512AndHkdfVectors() {
  // FIPS 180-4 SHA-512 empty string
  {
    const auto actual = sha512({});
    const auto expected = fromHex(
        "cf83e1357eefb8bdf1542850d66d8007d620e4050b5715dc83f4a921d36ce9ce"
        "47d0d13c5d85f2b0ff8318d2877eec2f63b931bd47417a81a538327af927da3e");
    expectEq(actual, expected, "FIPS180-4-SHA512-empty");
  }

  // FIPS 180-4 SHA-512 "abc"
  {
    const std::string_view msg = "abc";
    const auto actual = sha512(
        std::span<const uint8_t>(reinterpret_cast<const uint8_t*>(msg.data()), msg.size()));
    const auto expected = fromHex(
        "ddaf35a193617abacc417349ae20413112e6fa4e89a97ea20a9eeee64b55d39a"
        "2192992a274fc1a836ba3c23a3feebbd454d4423643ce80e2a9ac94fa54ca49f");
    expectEq(actual, expected, "FIPS180-4-SHA512-abc");
  }

  // FIPS 180-4 SHA-512 2-block (112-byte) message
  {
    const std::string_view msg =
        "abcdefghbcdefghicdefghijdefghijkefghijklfghijklmghijklmnhijklmno"
        "ijklmnopjklmnopqklmnopqrlmnopqrsmnopqrstnopqrstu";
    const auto actual = sha512(
        std::span<const uint8_t>(reinterpret_cast<const uint8_t*>(msg.data()), msg.size()));
    const auto expected = fromHex(
        "8e959b75dae313da8cf4f72814fc143f8f7779c6eb9f7fa17299aeadb6889018"
        "501d289e4900f7e4331b99dec4b5433ac7d329eeb6dd26545e96e55b874be909");
    expectEq(actual, expected, "FIPS180-4-SHA512-2block");
  }

  // HMAC-SHA512 with >128-byte key (exercises key-hashing branch)
  {
    std::vector<uint8_t> longKey(131, 0xaa);
    const std::string_view msg = "Test Using Larger Than Block-Size Key - Hash Key First";
    const auto actual = hmacSha512(
        longKey,
        std::span<const uint8_t>(reinterpret_cast<const uint8_t*>(msg.data()), msg.size()));
    // RFC 4231 Test Case 6 (HMAC-SHA512)
    const auto expected = fromHex(
        "80b24263c7c1a3ebb71493c1dd7be8b49b46d1f41b4aeec1121b013783f8f352"
        "6b56d037e05f2598bd0fd2215d6a1e5295e64f73f63f0aec8b915a985d786598");
    expectEq(actual, expected, "RFC4231-TC6-HMAC-SHA512");
  }

  // RFC 5869 HKDF-SHA512 bounds check (> 255 * 64 must throw)
  bool threw = false;
  try {
    const std::array<uint8_t, 16> k{};
    (void)hkdfSha512(k, {}, {}, 255 * kSha512Size + 1);
  } catch (const std::invalid_argument&) {
    threw = true;
  }
  assert(threw);

  std::cout << "PASS: FIPS 180-4 SHA-512, RFC 4231 HMAC-SHA512 & HKDF-SHA512 bounds guard\n";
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

  // FIPS 180-4 SHA-256 empty string & "abc" + RFC 4231 TC2 HMAC-SHA256
  {
    const auto actualEmpty = sha256({});
    const auto expectedEmpty = fromHex(
        "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
    expectEq(actualEmpty, expectedEmpty, "FIPS180-4-SHA256-empty");

    const std::string_view msg = "abc";
    const auto actualAbc = sha256(
        std::span<const uint8_t>(reinterpret_cast<const uint8_t*>(msg.data()), msg.size()));
    const auto expectedAbc = fromHex(
        "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
    expectEq(actualAbc, expectedAbc, "FIPS180-4-SHA256-abc");

    const std::string_view key = "Jefe";
    const std::string_view data = "what do ya want for nothing?";
    const auto actualHmac = hmacSha256(
        std::span<const uint8_t>(reinterpret_cast<const uint8_t*>(key.data()), key.size()),
        std::span<const uint8_t>(reinterpret_cast<const uint8_t*>(data.data()), data.size()));
    const auto expectedHmac = fromHex(
        "5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843");
    expectEq(actualHmac, expectedHmac, "RFC4231-TC2-HMAC-SHA256");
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

  std::cout << "PASS: FIPS 180-4 SHA-256, RFC 4231 HMAC-SHA256 & RFC 5869 HKDF-SHA256 TC1-3\n";
}

void testRfc9605HeadersAndCanonicalValidation() {
  struct HeaderVec {
    uint64_t kid;
    uint64_t ctr;
    const char* hex;
  };

  // Official RFC 9605 Appendix C.1 Header Encoding/Decoding vectors + edge cases
  const HeaderVec vectors[] = {
      {0x0000000000000000ULL, 0x0000000000000000ULL, "00"},
      {0x0000000000000000ULL, 0x0000000000000001ULL, "01"},
      {0x0000000000000007ULL, 0x0000000000000007ULL, "77"},
      {0x0000000000000008ULL, 0x0000000000000000ULL, "8008"},
      {0x0000000000000000ULL, 0x0000000000000008ULL, "0808"},
      {0x0000000000000000ULL, 0x00000000000000ffULL, "08ff"},
      {0x0000000000000000ULL, 0x0000000000000100ULL, "090100"},
      {0x0000000000000000ULL, 0xffffffffffffffffULL, "0fffffffffffffffff"},
      {0x0000000000000001ULL, 0x0000000000000000ULL, "10"},
      {0x0000000000000001ULL, 0x0000000000000001ULL, "11"},
      {0x00000000000000ffULL, 0x0000000000000000ULL, "80ff"},
      {0x00000000000000ffULL, 0x00000000000000ffULL, "88ffff"},
      {0x0000000000000102ULL, 0x0000000000000304ULL, "9901020304"},
      {0x0000000000000123ULL, 0x0000000000004567ULL, "9901234567"},
      {0x00000000ffffffffULL, 0xffffffffffffffffULL, "bfffffffffffffffffffffffff"},
      {0x0000000100000000ULL, 0x0000000100000000ULL, "cc01000000000100000000"},
      {0x3a00000000000000ULL, 0x0000000001020304ULL, "fb3a0000000000000001020304"},
      {0xffffffffffffffffULL, 0xffffffffffffffffULL, "ffffffffffffffffffffffffffffffffff"},
  };

  for (const auto& v : vectors) {
    const auto encoded = encodeSFrameHeader(v.kid, v.ctr);
    const auto expected = fromHex(v.hex);
    expectEq(encoded, expected, v.hex);

    // Append 16-byte dummy tag so parseSFrameHeader checks full packet validity.
    auto packet = encoded;
    packet.resize(packet.size() + kGcmTagSize, 0xAA);
    SFrameHeader parsed{};
    assert(parseSFrameHeader(packet, parsed));
    assert(parsed.keyId == v.kid);
    assert(parsed.frameCounter == v.ctr);
    assert(parsed.headerLength == encoded.size());
  }

  // RFC 9605 Section 4.3 non-canonical headers MUST be rejected!
  const char* invalidHeaders[] = {
      "8000",     // X=1 with KID=0 (leading zero + < 8)
      "8003",     // X=1 with KID=3 (< 8 must use X=0)
      "8007",     // X=1 with KID=7 (< 8 must use X=0)
      "900008",   // X=1, KLEN=2 with leading zero byte
      "0800",     // Y=1 with CTR=0 (leading zero + < 8)
      "0803",     // Y=1 with CTR=3 (< 8 must use Y=0)
      "0807",     // Y=1 with CTR=7 (< 8 must use Y=0)
      "090008",   // Y=1, CLEN=2 with leading zero byte
      "880308",   // X=1 KID=3 invalid, Y=1 CTR=8 valid
      "880803",   // X=1 KID=8 valid, Y=1 CTR=3 invalid
  };

  for (const char* badHex : invalidHeaders) {
    auto pkt = fromHex(badHex);
    pkt.resize(pkt.size() + kGcmTagSize, 0x55);
    SFrameHeader parsed{};
    if (parseSFrameHeader(pkt, parsed)) {
      std::cerr << "FAIL: accepted non-canonical RFC 9605 header " << badHex << "\n";
      std::exit(1);
    }
  }

  // Truncated packets MUST be rejected
  {
    const std::vector<uint8_t> tooShort(kGcmTagSize, 0x00); // 16 bytes (needs >= 17)
    SFrameHeader parsed{};
    assert(!parseSFrameHeader(tooShort, parsed));

    auto truncatedExt = fromHex("99010203"); // header says 5 bytes, plus needs 16 tag = 21
    truncatedExt.resize(20, 0x00);
    assert(!parseSFrameHeader(truncatedExt, parsed));
  }

  std::cout << "PASS: RFC 9605 Appendix C.1 headers & strict §4.3 canonical rejection\n";
}

void testRfc9605AppendixC3Vectors() {
  // Official IETF RFC 9605 Appendix C.3 Test Vector: cipher_suite 0x0004 (AES_128_GCM_SHA256_128)
  {
    const uint64_t kid = 0x0000000000000123ULL;
    const uint64_t ctr = 0x0000000000004567ULL;
    const auto baseKey = fromHex("000102030405060708090a0b0c0d0e0f");
    const auto expectedKey = fromHex("d34f547f4ca4f9a7447006fe7fcbf768");
    const auto expectedSalt = fromHex("75234edefe07819026751816");
    const auto metadata = fromHex("4945544620534672616d65205747"); // "IETF SFrame WG"
    const auto pt = fromHex("64726166742d696574662d736672616d652d656e63"); // "draft-ietf-sframe-enc"
    const auto expectedCt = fromHex(
        "9901234567b7412c2513a1b66dbb4884"
        "1bbaf17f598751176ad847681a69c6d0"
        "b091c07018ce4adb34eb");

    const auto mat = deriveSFrameMaterial(baseKey, kid, CipherSuiteId::AES_128_GCM_SHA256_128, 1);
    assert(mat.aesKeySize == kAes128KeySize);
    assert(mat.aesRounds == 10);
    expectEq(std::span<const uint8_t>(mat.aesKey.data(), mat.aesKeySize), expectedKey, "RFC9605-C3-0x0004-key");
    expectEq(mat.baseSalt, expectedSalt, "RFC9605-C3-0x0004-salt");

    const auto actualCt = sframeEncrypt(mat, kid, ctr, pt, metadata);
    expectEq(actualCt, expectedCt, "RFC9605-C3-0x0004-ct");

    SFrameHeader hdr{};
    assert(parseSFrameHeader(actualCt, hdr));
    assert(hdr.keyId == kid);
    assert(hdr.frameCounter == ctr);
    assert(hdr.headerLength == 5);

    std::vector<uint8_t> decrypted;
    assert(sframeDecrypt(mat, hdr, actualCt, decrypted, metadata));
    expectEq(decrypted, pt, "RFC9605-C3-0x0004-pt");
  }

  // Official IETF RFC 9605 Appendix C.3 Test Vector: cipher_suite 0x0005 (AES_256_GCM_SHA512_128)
  {
    const uint64_t kid = 0x0000000000000123ULL;
    const uint64_t ctr = 0x0000000000004567ULL;
    const auto baseKey = fromHex("000102030405060708090a0b0c0d0e0f");
    const auto expectedKey = fromHex(
        "d3e27b0d4a5ae9e55df01a70e6d4d28d"
        "969b246e2936f4b7a5d9b494da6b9633");
    const auto expectedSalt = fromHex("84991c167b8cd23c93708ec7");
    const auto metadata = fromHex("4945544620534672616d65205747"); // "IETF SFrame WG"
    const auto pt = fromHex("64726166742d696574662d736672616d652d656e63"); // "draft-ietf-sframe-enc"
    const auto expectedCt = fromHex(
        "990123456794f509d36e9beacb0e261d"
        "99c7d1e972f1fed787d4049f17ca2135"
        "3c1cc24d56ceabced279");

    const auto mat = deriveSFrameMaterial(baseKey, kid, CipherSuiteId::AES_256_GCM_SHA512_128, 1);
    assert(mat.aesKeySize == kAes256KeySize);
    assert(mat.aesRounds == 14);
    expectEq(std::span<const uint8_t>(mat.aesKey.data(), mat.aesKeySize), expectedKey, "RFC9605-C3-0x0005-key");
    expectEq(mat.baseSalt, expectedSalt, "RFC9605-C3-0x0005-salt");

    const auto actualCt = sframeEncrypt(mat, kid, ctr, pt, metadata);
    expectEq(actualCt, expectedCt, "RFC9605-C3-0x0005-ct");

    SFrameHeader hdr{};
    assert(parseSFrameHeader(actualCt, hdr));
    assert(hdr.keyId == kid);
    assert(hdr.frameCounter == ctr);
    assert(hdr.headerLength == 5);

    std::vector<uint8_t> decrypted;
    assert(sframeDecrypt(mat, hdr, actualCt, decrypted, metadata));
    expectEq(decrypted, pt, "RFC9605-C3-0x0005-pt");
  }

  // Additional OpenSSL-cross-checked multi-KID / 64-bit KID / inline KID vectors for both suites
  struct ExtraVec {
    const char* name;
    CipherSuiteId suite;
    const char* baseKey;
    uint64_t kid;
    uint64_t ctr;
    const char* metadata;
    const char* pt;
    const char* expectedKey;
    const char* expectedSalt;
    const char* expectedPacket;
  };

  const ExtraVec extras[] = {
      {
          "RFC9605-0x0004-inline-0-0",
          CipherSuiteId::AES_128_GCM_SHA256_128,
          "000102030405060708090a0b0c0d0e0f",
          0ULL,
          0ULL,
          "",
          "01020304",
          "b6a8b570a94d5b841357887a816845d7",
          "b380435a14c2d6d9198b7f03",
          "0099a1557e7f3e3e0248650d1c1ab5b449427c9205",
      },
      {
          "RFC9605-0x0004-64bit-kid",
          CipherSuiteId::AES_128_GCM_SHA256_128,
          "000102030405060708090a0b0c0d0e0f",
          0x3a00000000000000ULL,
          0x01020304ULL,
          "aabbcc",
          "",
          "43e2c1f6750d773bb69894abe7bbf81a",
          "e8002766740283e8994da99f",
          "fb3a0000000000000001020304a1de78852a62b0e3e09b3f17ce11a3f8",
      },
      {
          "RFC9605-0x0005-inline-7-7",
          CipherSuiteId::AES_256_GCM_SHA512_128,
          "000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f",
          7ULL,
          7ULL,
          "deadbeef",
          "534672616d6520312e30",
          "ce6643e0915436b362f5c9fce1016dd26bbc235f0445c743940507a2c50a7cd0",
          "43d63cb72ae2b79423c50470",
          "774c403e68e8de422b66665e3fa55eaf69fa342cdcd87bec0c09c9",
      },
      {
          "RFC9605-0x0005-64bit-kid-ctr",
          CipherSuiteId::AES_256_GCM_SHA512_128,
          "000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f",
          0x3a00000000000000ULL,
          0x123456789abcdef0ULL,
          "aabbcc",
          "cafebabe",
          "67d6816fa33dc7bde8287ecdf619dd17f40623adb5b997eb7f016b2b86e073e5",
          "c41340f14005b2b177b0b13d",
          "ff3a00000000000000123456789abcdef0db84f9acdb9fc45cf5413a5bc27382ff449ca123",
      },
  };

  for (const auto& v : extras) {
    const auto baseKey = fromHex(v.baseKey);
    const auto metadata = fromHex(v.metadata);
    const auto pt = fromHex(v.pt);
    const auto mat = deriveSFrameMaterial(baseKey, v.kid, v.suite, 1);
    expectEq(std::span<const uint8_t>(mat.aesKey.data(), mat.aesKeySize), fromHex(v.expectedKey), v.name);
    expectEq(mat.baseSalt, fromHex(v.expectedSalt), v.name);

    const auto pkt = sframeEncrypt(mat, v.kid, v.ctr, pt, metadata);
    expectEq(pkt, fromHex(v.expectedPacket), v.name);

    SFrameHeader hdr{};
    assert(parseSFrameHeader(pkt, hdr));
    assert(hdr.keyId == v.kid);
    assert(hdr.frameCounter == v.ctr);
    std::vector<uint8_t> rt;
    assert(sframeDecrypt(mat, hdr, pkt, rt, metadata));
    expectEq(rt, pt, v.name);
  }

  std::cout << "PASS: Official IETF RFC 9605 Appendix C.3 vectors (0x0004 & 0x0005)\n";
}

void testSFrameAndRatchet() {
  const auto rawKey = fromHex("0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef");
  const std::vector<uint8_t> payload = {'H', 'e', 'l', 'l', 'o', ' ', 'S', 'F', 'r', 'a', 'm', 'e', '!'};
  const std::vector<uint8_t> extraAad = {0x4E, 0x57, 0x01, 0x00, 0x00, 0x00, 0x01, 0x67, 0x64};

  const CipherSuiteId suites[] = {
      CipherSuiteId::AES_256_GCM_SHA512_128,
      CipherSuiteId::AES_128_GCM_SHA256_128,
  };

  for (CipherSuiteId suite : suites) {
    const auto mat0 = deriveSFrameMaterial(rawKey, 0, suite, 1);
    assert(mat0.generation == 1);
    assert(mat0.cipherSuite == suite);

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

      // Header tamper (LSB of counter) stays canonical but must fail GCM AAD authentication
      auto badHdr = pkt;
      badHdr[hdr.headerLength - 1] ^= 0x01;
      SFrameHeader hdr2{};
      assert(parseSFrameHeader(badHdr, hdr2));
      assert(!sframeDecrypt(mat0, hdr2, badHdr, out));

      // Header tamper turning MSB of extended counter to 0x00 must fail canonical parsing
      auto nonCanonHdr = pkt;
      nonCanonHdr[1] ^= 0x01;
      SFrameHeader hdr3{};
      assert(!parseSFrameHeader(nonCanonHdr, hdr3));
    }

    // Round-trip with extraAad (RTP media + H.264 SPS/PPS prefix) and extended KID=42
    {
      const auto mat42 = deriveSFrameMaterial(rawKey, 42, suite, 1);
      const uint64_t ctr = (0xabcdeULL << 32) | 7ULL;
      const auto pkt = sframeEncrypt(mat42, 42, ctr, payload, extraAad);
      SFrameHeader hdr{};
      assert(parseSFrameHeader(pkt, hdr));
      assert(hdr.keyId == 42);
      assert(hdr.frameCounter == ctr);

      std::vector<uint8_t> out;
      assert(sframeDecrypt(mat42, hdr, pkt, out, extraAad));
      expectEq(out, payload, "SFrame-with-extraAad");

      // Empty extraAad must fail
      assert(!sframeDecrypt(mat42, hdr, pkt, out, {}));

      // Tampered mediaType in extraAad must fail
      auto badExtra = extraAad;
      badExtra[2] = 0x00; // audio instead of video
      assert(!sframeDecrypt(mat42, hdr, pkt, out, badExtra));

      // Tampered SPS byte in extraAad must fail
      auto badSps = extraAad;
      badSps.back() ^= 0x01;
      assert(!sframeDecrypt(mat42, hdr, pkt, out, badSps));
    }

    // Distinct counters produce distinct ciphertexts; ratcheted key decrypts ratcheted frames only
    {
      const auto pkt1 = sframeEncrypt(mat0, 0, 1, payload);
      const auto pkt2 = sframeEncrypt(mat0, 0, 2, payload);
      assert(pkt1 != pkt2);

      const auto nextRaw = ratchetRawKey(mat0.rawKey, "nitro-e2ee-test-salt", suite);
      assert(nextRaw.size() == cipherSuiteKeySize(suite));
      const auto mat1 = deriveSFrameMaterial(nextRaw, 0, suite, 2);
      const auto pktRatchet = sframeEncrypt(mat1, 0, 3, payload);
      SFrameHeader hdr{};
      assert(parseSFrameHeader(pktRatchet, hdr));

      std::vector<uint8_t> out;
      assert(!sframeDecrypt(mat0, hdr, pktRatchet, out));
      assert(sframeDecrypt(mat1, hdr, pktRatchet, out));
      expectEq(out, payload, "SFrame-ratchet");
    }
  }

  // Zero-allocation direct-buffer sframeEncryptInto / sframeDecryptInto + empty plaintext edge case
  {
    const auto mat = deriveSFrameMaterial(rawKey, 5, CipherSuiteId::AES_256_GCM_SHA512_128, 1);
    std::array<uint8_t, 128> encBuf{};
    std::array<uint8_t, 128> decBuf{};
    size_t encLen = 0;
    size_t decLen = 0;

    // Insufficient capacity must fail cleanly
    assert(!sframeEncryptInto(mat, 5, 9, payload, encBuf.data(), 10, encLen, extraAad));

    // Normal payload direct round-trip
    assert(sframeEncryptInto(mat, 5, 9, payload, encBuf.data(), encBuf.size(), encLen, extraAad));
    SFrameHeader hdr{};
    assert(parseSFrameHeader(std::span<const uint8_t>(encBuf.data(), encLen), hdr));
    assert(hdr.keyId == 5 && hdr.frameCounter == 9);
    assert(!sframeDecryptInto(mat, hdr, std::span<const uint8_t>(encBuf.data(), encLen), decBuf.data(), 2, decLen, extraAad));
    assert(sframeDecryptInto(mat, hdr, std::span<const uint8_t>(encBuf.data(), encLen), decBuf.data(), decBuf.size(), decLen, extraAad));
    expectEq(std::span<const uint8_t>(decBuf.data(), decLen), payload, "sframeEncryptInto-roundtrip");

    // Empty plaintext direct round-trip
    assert(sframeEncryptInto(mat, 5, 10, {}, encBuf.data(), encBuf.size(), encLen, extraAad));
    assert(parseSFrameHeader(std::span<const uint8_t>(encBuf.data(), encLen), hdr));
    assert(sframeDecryptInto(mat, hdr, std::span<const uint8_t>(encBuf.data(), encLen), nullptr, 0, decLen, extraAad));
    assert(decLen == 0);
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

  std::cout << "PASS: SFrame round-trip, direct-buffer API, extraAad binding, header tamper, ratchet & secureZero\n";
}

} // namespace

int main() {
  testNistAes128GcmVectors();
  testNistAes256GcmVectors();
  testFips180Sha512AndHkdfVectors();
  testRfc5869HkdfVectors();
  testRfc9605HeadersAndCanonicalValidation();
  testRfc9605AppendixC3Vectors();
  testSFrameAndRatchet();
  std::cout << "ALL SFRAME CRYPTO TESTS PASSED!\n";
  return 0;
}

#endif // !__ANDROID__
