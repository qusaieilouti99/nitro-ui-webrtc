#include <NitroWebRTCE2EE/HybridFrameCryptor.hpp>
#include <NitroWebRTCE2EE/HybridKeyProvider.hpp>
#include <NitroWebRTCE2EE/NitroFrameCryptorBridge.h>

#include <cassert>
#include <cstdint>
#include <cstring>
#include <iostream>
#include <memory>
#include <mutex>
#include <unordered_map>
#include <vector>

namespace margelo::nitro::webrtce2ee {
HybridKeyProviderSpec::~HybridKeyProviderSpec() = default;
HybridFrameCryptorSpec::~HybridFrameCryptorSpec() = default;
const std::shared_ptr<const HybridClass>& HybridKeyProviderSpec::Class::get() {
  static const std::shared_ptr<const HybridClass> cls = std::make_shared<const HybridClass>();
  return cls;
}
const std::shared_ptr<const HybridClass>& HybridFrameCryptorSpec::Class::get() {
  static const std::shared_ptr<const HybridClass> cls = std::make_shared<const HybridClass>();
  return cls;
}
} // namespace margelo::nitro::webrtce2ee

// Simulated core opaque handle registry (exported via extern "C" so dlsym(RTLD_DEFAULT, ...)
// inside HybridFrameCryptor.cpp finds it identically to iOS NitroWebRTCTrackRegistry / Android JNI).
namespace {
std::mutex gRegistryMutex;
int64_t gNextToken = 100;
std::unordered_map<int64_t, int64_t> gRegistry;

const NitroFrameCryptorBridge* resolveToken(int64_t token) {
  std::lock_guard<std::mutex> lock(gRegistryMutex);
  auto it = gRegistry.find(token);
  if (it == gRegistry.end()) return nullptr;
  return reinterpret_cast<const NitroFrameCryptorBridge*>(it->second);
}

size_t activeRegistryCount() {
  std::lock_guard<std::mutex> lock(gRegistryMutex);
  return gRegistry.size();
}
} // namespace

extern "C" {
__attribute__((visibility("default")))
int64_t nitro_webrtc_register_frame_cryptor_bridge(int64_t rawPtr) {
  if (rawPtr == 0) return 0;
  std::lock_guard<std::mutex> lock(gRegistryMutex);
  const int64_t token = gNextToken++;
  gRegistry[token] = rawPtr;
  return token;
}

__attribute__((visibility("default")))
void nitro_webrtc_unregister_frame_cryptor_bridge(int64_t token) {
  std::lock_guard<std::mutex> lock(gRegistryMutex);
  gRegistry.erase(token);
}
}

using namespace margelo::nitro;
using namespace margelo::nitro::webrtce2ee;

namespace {

ArrayBuffer makeKey(uint8_t seed) {
  std::vector<uint8_t> k(32);
  for (size_t i = 0; i < k.size(); ++i) k[i] = static_cast<uint8_t>(seed ^ (i * 17 + 3));
  return ArrayBuffer::copy(k);
}

bool containsSubsequence(const std::vector<uint8_t>& hay, const std::vector<uint8_t>& needle) {
  if (needle.empty() || hay.size() < needle.size()) return false;
  for (size_t i = 0; i + needle.size() <= hay.size(); ++i) {
    if (std::memcmp(hay.data() + i, needle.data(), needle.size()) == 0) return true;
  }
  return false;
}

std::vector<uint8_t> encryptV2(
    const NitroFrameCryptorBridge* bridge,
    int mediaType,
    const std::vector<uint8_t>& plain,
    const std::vector<uint8_t>& chromiumAad = {}) {
  const size_t cap = bridge->maxCiphertextByteSize(bridge->context, plain.size());
  std::vector<uint8_t> out(cap);
  size_t written = 0;
  const int rc = bridge->encryptV2(
      bridge->context,
      mediaType,
      0x11223344u,
      chromiumAad.empty() ? nullptr : chromiumAad.data(),
      chromiumAad.size(),
      plain.data(),
      plain.size(),
      out.data(),
      out.size(),
      &written);
  assert(rc == 0);
  out.resize(written);
  return out;
}

bool decryptV2(
    const NitroFrameCryptorBridge* bridge,
    int mediaType,
    const std::vector<uint8_t>& wire,
    std::vector<uint8_t>& outPlain,
    const std::vector<uint8_t>& chromiumAad = {}) {
  const size_t cap = bridge->maxPlaintextByteSize(bridge->context, wire.size());
  outPlain.assign(cap, 0);
  size_t written = 0;
  const int rc = bridge->decryptV2(
      bridge->context,
      mediaType,
      0,
      nullptr,
      0,
      chromiumAad.empty() ? nullptr : chromiumAad.data(),
      chromiumAad.size(),
      wire.data(),
      wire.size(),
      outPlain.data(),
      outPlain.size(),
      &written);
  if (rc != 0) {
    outPlain.clear();
    return false;
  }
  outPlain.resize(written);
  return true;
}

void testH264SpsPpsTrackerMutationsAndMismatchedChromiumAad() {
  auto senderKeys = std::make_shared<HybridKeyProvider>(
      KeyProviderOptions("test-salt", 16.0, true, SFrameCipherSuite::AES_256_GCM_SHA512_128));
  auto receiverKeys = std::make_shared<HybridKeyProvider>(
      KeyProviderOptions("test-salt", 16.0, true, SFrameCipherSuite::AES_256_GCM_SHA512_128));
  senderKeys->setSharedKey(makeKey(0xA1), 0);
  receiverKeys->setSharedKey(makeKey(0xA1), 0);

  HybridFrameCryptor sender("alice", senderKeys);
  HybridFrameCryptor receiver("alice", receiverKeys);

  const auto* sb = resolveToken(sender.getNativeEncryptorHandle());
  const auto* rb = resolveToken(receiver.getNativeDecryptorHandle());
  assert(sb != nullptr && rb != nullptr);
  assert(sb->magic == NITRO_FRAME_CRYPTOR_BRIDGE_MAGIC);
  assert(sb->version == NITRO_FRAME_CRYPTOR_BRIDGE_VERSION);

  // Realistic VideoToolbox H.264 keyframe with 3-byte start codes + leading AUD(9) & SEI(6)
  // before SPS(7), PPS(8), IDR(5).
  const std::vector<uint8_t> aud = {0x00, 0x00, 0x01, 0x09, 0xF0};
  const std::vector<uint8_t> sei = {0x00, 0x00, 0x01, 0x06, 0x05, 0x04, 0xDE, 0xAD, 0xBE, 0xEF};
  const std::vector<uint8_t> spsBody = {0x67, 0x42, 0x00, 0x1E, 0x9A, 0x74, 0x05, 0x81};
  const std::vector<uint8_t> ppsBody = {0x68, 0xCE, 0x3C, 0x80};
  const std::vector<uint8_t> idr = {0x00, 0x00, 0x01, 0x65, 0x88, 0x84, 0x00, 0x00, 0x01, 0x55, 0x66};

  std::vector<uint8_t> keyframe;
  keyframe.insert(keyframe.end(), aud.begin(), aud.end());
  keyframe.insert(keyframe.end(), sei.begin(), sei.end());
  keyframe.insert(keyframe.end(), {0x00, 0x00, 0x01});
  keyframe.insert(keyframe.end(), spsBody.begin(), spsBody.end());
  keyframe.insert(keyframe.end(), {0x00, 0x00, 0x01});
  keyframe.insert(keyframe.end(), ppsBody.begin(), ppsBody.end());
  keyframe.insert(keyframe.end(), idr.begin(), idr.end());

  // Simulate Chromium M150 WebRTC-GenericDescriptorAuth: sender passes non-empty additional_data,
  // while H.264 receiver receives empty additional_data (requireFrameEncryption: false).
  const std::vector<uint8_t> senderChromiumAad = {0x01, 0x02, 0x03, 0x04, 0x05};
  auto wire = encryptV2(sb, /*VIDEO*/ 1, keyframe, senderChromiumAad);

  // Security check: SPS & PPS MUST be present in cleartext for H264SpsPpsTracker,
  // while SEI payload ("DE AD BE EF") MUST NOT leak in cleartext!
  assert(containsSubsequence(wire, spsBody));
  assert(containsSubsequence(wire, ppsBody));
  assert(!containsSubsequence(wire, {0xDE, 0xAD, 0xBE, 0xEF}));

  // Simulate H264SpsPpsTracker duplicating/prepending cached SPS/PPS before the encrypted NAL
  std::vector<uint8_t> trackerMutated;
  trackerMutated.insert(trackerMutated.end(), {0x00, 0x00, 0x00, 0x01});
  trackerMutated.insert(trackerMutated.end(), spsBody.begin(), spsBody.end());
  trackerMutated.insert(trackerMutated.end(), {0x00, 0x00, 0x00, 0x01});
  trackerMutated.insert(trackerMutated.end(), ppsBody.begin(), ppsBody.end());
  trackerMutated.insert(trackerMutated.end(), wire.begin(), wire.end());

  std::vector<uint8_t> decrypted;
  assert(decryptV2(rb, /*VIDEO*/ 1, trackerMutated, decrypted, /*empty receiver AAD*/ {}));
  assert(decrypted == keyframe);

  // Replay of the exact same frame MUST fail!
  std::vector<uint8_t> replayOut;
  assert(!decryptV2(rb, /*VIDEO*/ 1, trackerMutated, replayOut, {}));

  // Cross-media substitution (video packet fed into audio decryptor) MUST fail!
  auto wire2 = encryptV2(sb, /*VIDEO*/ 1, keyframe, senderChromiumAad);
  assert(!decryptV2(rb, /*AUDIO*/ 0, wire2, replayOut, {}));
  // And still decrypts cleanly as VIDEO
  assert(decryptV2(rb, /*VIDEO*/ 1, wire2, decrypted, {}));
  assert(decrypted == keyframe);

  std::cout << "PASS: H.264 AUD/SEI + H264SpsPpsTracker mutation + mismatched chromiumAad + replay + cross-media\n";
}

void testUnsealGraceWindow() {
  auto senderKeys = std::make_shared<HybridKeyProvider>(
      KeyProviderOptions("grace-salt", 8.0, true, SFrameCipherSuite::AES_256_GCM_SHA512_128));
  auto receiverKeys = std::make_shared<HybridKeyProvider>(
      KeyProviderOptions("grace-salt", 8.0, true, SFrameCipherSuite::AES_256_GCM_SHA512_128));
  senderKeys->setSharedKey(makeKey(0x55), 0);
  receiverKeys->setSharedKey(makeKey(0x55), 0);

  HybridFrameCryptor sender("alice", senderKeys);
  HybridFrameCryptor receiver("alice", receiverKeys);
  const auto* sb = resolveToken(sender.getNativeEncryptorHandle());
  const auto* rb = resolveToken(receiver.getNativeDecryptorHandle());

  const std::vector<uint8_t> pFrame1 = {0x00, 0x00, 0x00, 0x01, 0x41, 0x9A, 0x11, 0x22, 0x33, 0x44};
  const std::vector<uint8_t> pFrame2 = {0x00, 0x00, 0x00, 0x01, 0x41, 0x9A, 0x55, 0x66, 0x77, 0x88};
  const std::vector<uint8_t> plainFrame = {0x00, 0x00, 0x00, 0x01, 0x41, 0x9A, 0xAA, 0xBB, 0xCC, 0xDD};

  // Frame 1 normal encrypted round-trip
  auto enc1 = encryptV2(sb, 1, pFrame1);
  auto encLate = encryptV2(sb, 1, pFrame2); // Simulates an encrypted frame still in flight
  std::vector<uint8_t> out;
  assert(decryptV2(rb, 1, enc1, out));
  assert(out == pFrame1);

  // User toggles E2EE OFF -> receiver transitions true -> false (activates 500ms unseal grace)
  receiver.setEnabled(false);
  const double failuresBefore = receiver.getStats().decryptionFailures;

  // 1. Late in-flight encrypted frame MUST still be authentically decrypted (never raw ciphertext!)
  assert(decryptV2(rb, 1, encLate, out));
  assert(out == pFrame2);

  // 2. New plaintext frame MUST pass straight through immediately with zero failures!
  assert(decryptV2(rb, 1, plainFrame, out));
  assert(out == plainFrame);
  assert(receiver.getStats().decryptionFailures == failuresBefore);

  // 3. Re-enabling E2EE MUST immediately re-enforce strict mode and reject plaintext!
  receiver.setEnabled(true);
  assert(!decryptV2(rb, 1, plainFrame, out));
  assert(receiver.getStats().decryptionFailures == failuresBefore + 1);

  std::cout << "PASS: 500ms unseal grace (decrypts late sealed frame, passes plaintext with 0 drops, re-locks cleanly)\n";
}

void testRatchetGraceAndBridgeRetainReleaseLifetime() {
  auto senderKeys = std::make_shared<HybridKeyProvider>(
      KeyProviderOptions("ratchet-salt", 16.0, true, SFrameCipherSuite::AES_256_GCM_SHA512_128));
  auto receiverKeys = std::make_shared<HybridKeyProvider>(
      KeyProviderOptions("ratchet-salt", 16.0, true, SFrameCipherSuite::AES_256_GCM_SHA512_128));
  senderKeys->setSharedKey(makeKey(0x77), 0);
  receiverKeys->setSharedKey(makeKey(0x77), 0);

  const size_t baseHandles = activeRegistryCount();
  auto sender = std::make_unique<HybridFrameCryptor>("alice", senderKeys);
  auto receiver = std::make_unique<HybridFrameCryptor>("alice", receiverKeys);
  const int64_t sTok = sender->getNativeEncryptorHandle();
  const int64_t rTok = receiver->getNativeDecryptorHandle();
  assert(activeRegistryCount() == baseHandles + 2);

  const auto* sb = resolveToken(sTok);
  const auto* rb = resolveToken(rTok);

  // Acquire native Chromium v2 retain references
  sb->retain(sb->context);
  rb->retain(rb->context);

  // Destroy JS HybridFrameCryptor wrappers while Chromium still holds native refs (ASan verifies zero UAF!)
  sender.reset();
  receiver.reset();

  // Encrypt video on epoch 1, then ratchet sender key and encrypt audio on epoch 2
  const std::vector<uint8_t> videoOld = {0x00, 0x00, 0x00, 0x01, 0x41, 0x10, 0x20, 0x30};
  const std::vector<uint8_t> audioNew = {0xF8, 0xFF, 0xFE, 0x01, 0x02, 0x03};
  auto encVideoEpoch1 = encryptV2(sb, 1, videoOld);

  senderKeys->ratchetSharedKey(0);
  auto encAudioEpoch2 = encryptV2(sb, 0, audioNew);

  // Audio arrives first and ratchets receiver from epoch 1 -> epoch 2
  std::vector<uint8_t> out;
  assert(decryptV2(rb, 0, encAudioEpoch2, out));
  assert(out == audioNew);

  // Late in-flight video frame from epoch 1 MUST still decrypt via 2-epoch grace window!
  assert(decryptV2(rb, 1, encVideoEpoch1, out));
  assert(out == videoOld);

  // Release Chromium refs -> CryptorCore destructs and unregisters opaque handles cleanly
  sb->release(sb->context);
  rb->release(rb->context);
  assert(activeRegistryCount() == baseHandles);

  std::cout << "PASS: 2-epoch ratchet grace window & NitroFrameCryptorBridge v2 retain/release lifetime (ASan clean)\n";
}

void testHevcAndNonAnnexBPassWithoutH264Wrapping() {
  auto keys = std::make_shared<HybridKeyProvider>(
      KeyProviderOptions("codec-salt", 8.0, true, SFrameCipherSuite::AES_128_GCM_SHA256_128));
  keys->setSharedKey(makeKey(0x33), 0);
  HybridFrameCryptor cryptor("bob", keys);
  const auto* bridge = resolveToken(cryptor.getNativeEncryptorHandle());

  // HEVC VPS NAL (type 32 -> 0x40, 0x01) MUST NOT be misclassified as H.264
  const std::vector<uint8_t> hevc = {0x00, 0x00, 0x00, 0x01, 0x40, 0x01, 0x0C, 0x01, 0xFF, 0xFF};
  auto wire = encryptV2(bridge, 1, hevc);
  // Raw SFrame does NOT start with Annex-B 00 00 00 01
  assert(!(wire.size() >= 4 && wire[0] == 0 && wire[1] == 0 && wire[2] == 0 && wire[3] == 1));
  std::vector<uint8_t> out;
  assert(decryptV2(bridge, 1, wire, out));
  assert(out == hevc);

  std::cout << "PASS: HEVC rejection from H.264 wrapper + AES-128-GCM-SHA256 round-trip\n";
}

} // namespace

int main() {
  testH264SpsPpsTrackerMutationsAndMismatchedChromiumAad();
  testUnsealGraceWindow();
  testRatchetGraceAndBridgeRetainReleaseLifetime();
  testHevcAndNonAnnexBPassWithoutH264Wrapping();
  std::cout << "ALL HYBRID FRAME CRYPTOR INTEGRATION TESTS PASSED!\n";
  return 0;
}
