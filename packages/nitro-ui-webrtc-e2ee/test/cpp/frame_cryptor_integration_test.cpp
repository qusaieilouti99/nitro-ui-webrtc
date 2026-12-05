#include <NitroWebRTCE2EE/HybridFrameCryptor.hpp>
#include <NitroWebRTCE2EE/HybridKeyProvider.hpp>
#include <NitroWebRTCE2EE/NitroFrameCryptorBridge.h>
#include <NitroWebRTCSPI/NitroWebRTCSPI.h>

#include <atomic>
#include <cassert>
#include <chrono>
#include <cmath>
#include <cstdint>
#include <cstring>
#include <iostream>
#include <limits>
#include <memory>
#include <mutex>
#include <stdexcept>
#include <thread>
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

// Simulated core opaque handle registry providing the canonical NitroWebRTCSPI C symbols
// linked directly by HybridFrameCryptor.cpp (identical to iOS NitroWebRTCTrackRegistry / Android JNI).
namespace {
std::mutex gRegistryMutex;
int64_t gNextToken = 100;
std::unordered_map<int64_t, int64_t> gRegistry;
int64_t gNextTransformerToken = 500;
std::unordered_map<int64_t, int64_t> gTransformerRegistry;

const NitroFrameCryptorBridge* resolveToken(int64_t token) {
  std::lock_guard<std::mutex> lock(gRegistryMutex);
  auto it = gRegistry.find(token);
  if (it == gRegistry.end()) return nullptr;
  return reinterpret_cast<const NitroFrameCryptorBridge*>(it->second);
}

// Mirrors nativeRetainCryptorBridge in NitroCryptorHandleRegistry.cpp / NitroWebRTCTrackRegistry.swift:
// looks up token and invokes bridge->retain() atomically while holding gRegistryMutex.
const NitroFrameCryptorBridge* resolveAndRetainToken(int64_t token) {
  std::lock_guard<std::mutex> lock(gRegistryMutex);
  auto it = gRegistry.find(token);
  if (it == gRegistry.end()) return nullptr;
  const auto* bridge = reinterpret_cast<const NitroFrameCryptorBridge*>(it->second);
  if (bridge && bridge->magic == NITRO_FRAME_CRYPTOR_BRIDGE_MAGIC &&
      bridge->version >= NITRO_FRAME_CRYPTOR_BRIDGE_VERSION && bridge->retain != nullptr) {
    bridge->retain(bridge->context);
  }
  return bridge;
}

size_t activeRegistryCount() {
  std::lock_guard<std::mutex> lock(gRegistryMutex);
  return gRegistry.size();
}

const NitroEncodedFrameTransformerBridge* resolveTransformerToken(int64_t token) {
  std::lock_guard<std::mutex> lock(gRegistryMutex);
  auto it = gTransformerRegistry.find(token);
  if (it == gTransformerRegistry.end()) return nullptr;
  return reinterpret_cast<const NitroEncodedFrameTransformerBridge*>(it->second);
}

const NitroEncodedFrameTransformerBridge* resolveAndRetainTransformerToken(int64_t token) {
  std::lock_guard<std::mutex> lock(gRegistryMutex);
  auto it = gTransformerRegistry.find(token);
  if (it == gTransformerRegistry.end()) return nullptr;
  const auto* bridge = reinterpret_cast<const NitroEncodedFrameTransformerBridge*>(it->second);
  if (!bridge || bridge->magic != NITRO_ENCODED_FRAME_TRANSFORMER_BRIDGE_MAGIC ||
      bridge->version < NITRO_ENCODED_FRAME_TRANSFORMER_BRIDGE_VERSION) {
    return nullptr;
  }
  if (bridge->try_retain != nullptr) {
    if (bridge->try_retain(bridge->context) == 0) {
      return nullptr;
    }
  } else if (bridge->retain != nullptr) {
    bridge->retain(bridge->context);
  }
  return bridge;
}

size_t activeTransformerRegistryCount() {
  std::lock_guard<std::mutex> lock(gRegistryMutex);
  return gTransformerRegistry.size();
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

__attribute__((visibility("default")))
int64_t nitro_webrtc_register_frame_transformer_bridge(int64_t rawPtr) {
  if (rawPtr == 0) return 0;
  std::lock_guard<std::mutex> lock(gRegistryMutex);
  const int64_t token = gNextTransformerToken++;
  gTransformerRegistry[token] = rawPtr;
  return token;
}

__attribute__((visibility("default")))
void nitro_webrtc_unregister_frame_transformer_bridge(int64_t token) {
  std::lock_guard<std::mutex> lock(gRegistryMutex);
  gTransformerRegistry.erase(token);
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
    const std::vector<uint8_t>& chromiumAad = {},
    uint32_t ssrc = 0) {
  const size_t cap = bridge->maxPlaintextByteSize(bridge->context, wire.size());
  outPlain.assign(cap, 0);
  size_t written = 0;
  const int rc = bridge->decryptV2(
      bridge->context,
      mediaType,
      ssrc,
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

  // Destroy JS HybridFrameCryptor wrappers while Chromium still holds native refs (ASan verifies zero UAF!).
  // ~HybridFrameCryptor() MUST unregister opaque tokens immediately BEFORE _core drops (Fable #10 fix),
  // while already-retained native pointers stay alive via selfPin until release().
  sender.reset();
  receiver.reset();
  assert(activeRegistryCount() == baseHandles);
  assert(resolveToken(sTok) == nullptr);
  assert(resolveToken(rTok) == nullptr);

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

void testSenderDisabledPassThroughNeverDecrypts() {
  auto keys = std::make_shared<HybridKeyProvider>(
      KeyProviderOptions("sender-disable-salt", 8.0, true, SFrameCipherSuite::AES_256_GCM_SHA512_128));
  keys->setSharedKey(makeKey(0x61), 0);

  HybridFrameCryptor sender("alice", keys);
  const auto* sb = resolveToken(sender.getNativeEncryptorHandle());
  assert(sb != nullptr);

  const std::vector<uint8_t> h264Frame = {
      0x00, 0x00, 0x00, 0x01, 0x41, 0x9A, 0x10, 0x20, 0x30, 0x40};
  const std::vector<uint8_t> opusFrame = {0xF8, 0xAA, 0xBB, 0xCC, 0xDD, 0xEE};

  // Encrypt one video & one audio frame while enabled so we have valid ciphertext packets.
  auto encryptedVideo = encryptV2(sb, /*VIDEO*/ 1, h264Frame);
  auto encryptedAudio = encryptV2(sb, /*AUDIO*/ 0, opusFrame);
  assert(sender.getStats().encryptedFrames == 2.0);
  assert(sender.getStats().decryptedFrames == 0.0);

  // Flip sender enabled true -> false (previously triggered copy-pasted 500ms decrypt grace in encryptRaw!).
  sender.setEnabled(false);

  // Plaintext video must pass through untouched with decryptedFrames == 0.
  auto passPlain = encryptV2(sb, /*VIDEO*/ 1, h264Frame);
  assert(passPlain == h264Frame);
  assert(sender.getStats().decryptedFrames == 0.0);

  // Even feeding valid SFrame-encrypted video/audio bytes into encryptV2 while disabled
  // MUST pass those exact bytes through untouched and NEVER decrypt or increment decryptedFrames!
  auto passSealedVideo = encryptV2(sb, /*VIDEO*/ 1, encryptedVideo);
  assert(passSealedVideo == encryptedVideo);
  auto passSealedAudio = encryptV2(sb, /*AUDIO*/ 0, encryptedAudio);
  assert(passSealedAudio == encryptedAudio);
  assert(sender.getStats().decryptedFrames == 0.0);
  assert(sender.getStats().encryptedFrames == 2.0);

  std::cout << "PASS: Sender setEnabled(false) passes plaintext/bytes untouched with decryptedFrames == 0\n";
}

void testResetStatsPreservesReplayProtection() {
  auto senderKeys = std::make_shared<HybridKeyProvider>(
      KeyProviderOptions("replay-stats-salt", 8.0, true, SFrameCipherSuite::AES_256_GCM_SHA512_128));
  auto receiverKeys = std::make_shared<HybridKeyProvider>(
      KeyProviderOptions("replay-stats-salt", 8.0, true, SFrameCipherSuite::AES_256_GCM_SHA512_128));
  senderKeys->setSharedKey(makeKey(0x88), 0);
  receiverKeys->setSharedKey(makeKey(0x88), 0);

  HybridFrameCryptor sender("alice", senderKeys);
  HybridFrameCryptor receiver("alice", receiverKeys);
  const auto* sb = resolveToken(sender.getNativeEncryptorHandle());
  const auto* rb = resolveToken(receiver.getNativeDecryptorHandle());

  // 1. Native RTP path
  const std::vector<uint8_t> payload = {0x11, 0x22, 0x33, 0x44, 0x55};
  auto wire = encryptV2(sb, /*AUDIO*/ 0, payload);
  std::vector<uint8_t> out;
  assert(decryptV2(rb, /*AUDIO*/ 0, wire, out));
  assert(out == payload);
  assert(receiver.getStats().decryptedFrames == 1.0);

  // 2. Buffer (DataChannel) path
  ArrayBuffer ptBuf = ArrayBuffer::copy(payload);
  ArrayBuffer ctBuf = sender.encryptFrame(ptBuf, 1.0);
  ArrayBuffer decBuf = receiver.decryptFrame(ctBuf);
  assert(decBuf.size() == payload.size());
  assert(std::memcmp(decBuf.data(), payload.data(), payload.size()) == 0);
  assert(receiver.getStats().decryptedFrames == 2.0);

  // Reset stats -> all 4 counters MUST become 0
  receiver.resetStats();
  const auto afterReset = receiver.getStats();
  assert(afterReset.encryptedFrames == 0.0);
  assert(afterReset.decryptedFrames == 0.0);
  assert(afterReset.decryptionFailures == 0.0);
  assert(afterReset.keyRatchets == 0.0);

  // Replaying the previously seen RTP packet MUST STILL be rejected!
  assert(!decryptV2(rb, /*AUDIO*/ 0, wire, out));
  assert(receiver.getStats().decryptedFrames == 0.0);
  assert(receiver.getStats().decryptionFailures == 1.0);

  // Replaying the previously seen DataChannel buffer MUST STILL throw!
  bool replayThrew = false;
  try {
    (void)receiver.decryptFrame(ctBuf);
  } catch (const std::runtime_error&) {
    replayThrew = true;
  }
  assert(replayThrew);
  assert(receiver.getStats().decryptedFrames == 0.0);
  assert(receiver.getStats().decryptionFailures == 2.0);

  std::cout << "PASS: resetStats() zeroes counters while preserving replay protection\n";
}

void testRatchetSlidingWindowBudgetCannotBeBypassedByValidFrames() {
  auto senderKeys = std::make_shared<HybridKeyProvider>(
      KeyProviderOptions("dos-salt", 8.0, true, SFrameCipherSuite::AES_256_GCM_SHA512_128));
  auto receiverKeys = std::make_shared<HybridKeyProvider>(
      KeyProviderOptions("dos-salt", 8.0, true, SFrameCipherSuite::AES_256_GCM_SHA512_128));
  senderKeys->setSharedKey(makeKey(0x21), 0);
  receiverKeys->setSharedKey(makeKey(0x21), 0);

  // Forged sender with a different key to craft syntactically valid SFrame packets that fail auth.
  auto attackerKeys = std::make_shared<HybridKeyProvider>(
      KeyProviderOptions("dos-salt", 8.0, true, SFrameCipherSuite::AES_256_GCM_SHA512_128));
  attackerKeys->setSharedKey(makeKey(0xFE), 0);

  HybridFrameCryptor sender("alice", senderKeys);
  HybridFrameCryptor receiver("alice", receiverKeys);
  HybridFrameCryptor attacker("mallory", attackerKeys);
  const auto* sb = resolveToken(sender.getNativeEncryptorHandle());
  const auto* rb = resolveToken(receiver.getNativeDecryptorHandle());
  const auto* ab = resolveToken(attacker.getNativeEncryptorHandle());

  const std::vector<uint8_t> audio = {0xF8, 0x01, 0x02, 0x03, 0x04};
  std::vector<uint8_t> out;

  // Fable #12 regression: interleave 8 valid legitimate frames with 8 forged frames!
  // Previously, every ordinary successful decrypt reset consecutiveRatchetFailures to 0,
  // completely bypassing the ratchet DoS guard. With the sliding 8-per-5000ms budget,
  // ordinary decrypts NEVER clear the budget, so the 8 forged frames still exhaust it!
  for (int i = 0; i < 8; ++i) {
    auto legit = encryptV2(sb, /*AUDIO*/ 0, audio);
    assert(decryptV2(rb, /*AUDIO*/ 0, legit, out));
    assert(out == audio);

    auto garbage = encryptV2(ab, /*AUDIO*/ 0, audio);
    assert(!decryptV2(rb, /*AUDIO*/ 0, garbage, out));
  }

  // Ordinary current-epoch frames MUST continue decrypting normally even when ratchet budget is exhausted!
  auto legitWhileThrottled = encryptV2(sb, /*AUDIO*/ 0, audio);
  assert(decryptV2(rb, /*AUDIO*/ 0, legitWhileThrottled, out));
  assert(out == audio);

  // Legitimate sender ratchets key; packet arriving while sliding 5000ms budget is exhausted MUST be blocked
  senderKeys->ratchetSharedKey(0);
  auto legitRotated = encryptV2(sb, /*AUDIO*/ 0, audio);
  assert(!decryptV2(rb, /*AUDIO*/ 0, legitRotated, out));
  assert(receiver.getStats().keyRatchets == 0.0);

  // Wait for 5000ms sliding window to expire
  std::this_thread::sleep_for(std::chrono::milliseconds(5050));

  // Send 1 more garbage packet after window expiry (consumes only 1/8 of the fresh budget)
  auto singleGarbageAfterWindow = encryptV2(ab, /*AUDIO*/ 0, audio);
  assert(!decryptV2(rb, /*AUDIO*/ 0, singleGarbageAfterWindow, out));

  // Legitimate rotated packet MUST now succeed immediately!
  assert(decryptV2(rb, /*AUDIO*/ 0, legitRotated, out));
  assert(out == audio);
  assert(receiver.getStats().keyRatchets == 1.0);

  std::cout << "PASS: Sliding 8/5000ms ratchet budget resists alternating valid+forged bypass & recovers after window\n";
}

void testMultiStepRatchetRetainsIntermediateEpochsAnd64BitKeyIdAndExportSharedKey() {
  auto senderKeys = std::make_shared<HybridKeyProvider>(
      KeyProviderOptions("multi-epoch-salt", 16.0, true, SFrameCipherSuite::AES_256_GCM_SHA512_128));
  auto receiverKeys = std::make_shared<HybridKeyProvider>(
      KeyProviderOptions("multi-epoch-salt", 16.0, true, SFrameCipherSuite::AES_256_GCM_SHA512_128));

  // Verify exportSharedKey returns nullopt before setting a key, then returns exact raw key
  assert(!senderKeys->exportSharedKey(std::nullopt).has_value());
  const ArrayBuffer initialKey = makeKey(0x9C);
  senderKeys->setSharedKey(initialKey, 0);
  receiverKeys->setSharedKey(initialKey, 0);

  const auto exportedDefault = senderKeys->exportSharedKey(std::nullopt);
  const auto exportedExplicit = senderKeys->exportSharedKey(0.0);
  assert(exportedDefault.has_value() && exportedExplicit.has_value());
  assert(exportedDefault->size() == initialKey.size());
  assert(std::memcmp(exportedDefault->data(), initialKey.data(), initialKey.size()) == 0);
  assert(std::memcmp(exportedExplicit->data(), initialKey.data(), initialKey.size()) == 0);

  HybridFrameCryptor sender("alice", senderKeys);
  HybridFrameCryptor receiver("alice", receiverKeys);
  const auto* sb = resolveToken(sender.getNativeEncryptorHandle());
  const auto* rb = resolveToken(receiver.getNativeDecryptorHandle());

  // Sender produces frames across 4 epochs (initial epoch 1 + 3 ratchets -> epochs 2, 3, 4)
  const std::vector<uint8_t> f1 = {0x01, 0x10, 0x20, 0x30};
  const std::vector<uint8_t> f2 = {0x02, 0x11, 0x21, 0x31};
  const std::vector<uint8_t> f3 = {0x03, 0x12, 0x22, 0x32};
  const std::vector<uint8_t> f4 = {0x04, 0x13, 0x23, 0x33};

  auto wire1 = encryptV2(sb, /*AUDIO*/ 0, f1);
  senderKeys->ratchetSharedKey(0);
  auto wire2 = encryptV2(sb, /*AUDIO*/ 0, f2);
  senderKeys->ratchetSharedKey(0);
  auto wire3 = encryptV2(sb, /*AUDIO*/ 0, f3);
  senderKeys->ratchetSharedKey(0);
  auto wire4 = encryptV2(sb, /*AUDIO*/ 0, f4);

  // Epoch 4 arrives FIRST -> receiver auto-ratchets 3 steps (epoch 1 -> epoch 4)
  std::vector<uint8_t> out;
  assert(decryptV2(rb, /*AUDIO*/ 0, wire4, out));
  assert(out == f4);
  assert(receiver.getStats().keyRatchets == 3.0);

  // In-flight intermediate epochs 3, 2, AND original epoch 1 MUST ALL still decrypt cleanly!
  assert(decryptV2(rb, /*AUDIO*/ 0, wire3, out));
  assert(out == f3);
  assert(decryptV2(rb, /*AUDIO*/ 0, wire2, out));
  assert(out == f2);
  assert(decryptV2(rb, /*AUDIO*/ 0, wire1, out));
  assert(out == f1);

  // Verify 53-bit safe integer keyId (> 255 up to MAX_SAFE_INTEGER = 9007199254740991)
  const double largeKid = 9007199254740991.0; // (1ULL << 53) - 1
  senderKeys->setSharedKey(makeKey(0x4D), largeKid);
  receiverKeys->setSharedKey(makeKey(0x4D), largeKid);
  assert(senderKeys->exportSharedKey(largeKid).has_value());
  sender.setKeyIndex(largeKid);
  assert(sender.getKeyIndex() == largeKid);
  auto wireLargeKid = encryptV2(sb, /*AUDIO*/ 0, f4);
  assert(decryptV2(rb, /*AUDIO*/ 0, wireLargeKid, out));
  assert(out == f4);

  // Verify invalid keyIndex values (>= 2^53, negative, fractional, NaN) still throw
  auto expectInvalidKid = [&](double badKid) {
    bool kpThrew = false;
    try {
      senderKeys->setSharedKey(makeKey(0x01), badKid);
    } catch (const std::invalid_argument&) {
      kpThrew = true;
    }
    assert(kpThrew);

    bool fcThrew = false;
    try {
      sender.setKeyIndex(badKid);
    } catch (const std::invalid_argument&) {
      fcThrew = true;
    }
    assert(fcThrew);
  };
  expectInvalidKid(-1.0);
  expectInvalidKid(1.5);
  expectInvalidKid(9007199254740992.0); // 2^53
  expectInvalidKid(std::numeric_limits<double>::quiet_NaN());

  // Verify extern "C" bridge callbacks handle null context safely without throwing
  size_t written = 123;
  uint8_t dummyBuf[64]{};
  assert(sb->encrypt(nullptr, 0, 0, dummyBuf, 4, dummyBuf, sizeof(dummyBuf), &written) == -1);
  assert(sb->decrypt(nullptr, 0, 0, dummyBuf, 4, dummyBuf, sizeof(dummyBuf), &written) == -1);
  assert(sb->encryptV2(nullptr, 0, 0, nullptr, 0, dummyBuf, 4, dummyBuf, sizeof(dummyBuf), &written) == -1);
  assert(sb->decryptV2(nullptr, 0, 0, nullptr, 0, nullptr, 0, dummyBuf, 4, dummyBuf, sizeof(dummyBuf), &written) == -1);
  sb->retain(nullptr);
  sb->release(nullptr);

  std::cout << "PASS: Multi-step ratchet intermediate epochs (1->4), 53-bit keyId, exportSharedKey & bridge null guards\n";
}

void testConcurrentMultiThreadedStressTsan() {
  auto senderKeys = std::make_shared<HybridKeyProvider>(
      KeyProviderOptions("tsan-stress-salt", 32.0, true, SFrameCipherSuite::AES_256_GCM_SHA512_128));
  auto receiverKeys = std::make_shared<HybridKeyProvider>(
      KeyProviderOptions("tsan-stress-salt", 32.0, true, SFrameCipherSuite::AES_256_GCM_SHA512_128));
  const ArrayBuffer seedKey = makeKey(0x5E);
  senderKeys->setSharedKey(seedKey, 0);
  receiverKeys->setSharedKey(seedKey, 0);

  HybridFrameCryptor sender("alice", senderKeys);
  HybridFrameCryptor receiver("alice", receiverKeys);
  const auto* sb = resolveToken(sender.getNativeEncryptorHandle());
  const auto* rb = resolveToken(receiver.getNativeDecryptorHandle());
  assert(sb != nullptr && rb != nullptr);

  // Pin via v2 retain across the multi-threaded stress run.
  sb->retain(sb->context);
  rb->retain(rb->context);

  std::atomic<bool> stop{false};
  std::atomic<uint64_t> asyncRoundTrips{0};
  std::atomic<uint64_t> rawOps{0};

  // Thread 1: Real background Promise::async encryptFrameAsync + decryptFrameAsync loop
  std::thread tAsync([&]() {
    for (int i = 0; i < 60; ++i) {
      std::vector<uint8_t> pt(64, static_cast<uint8_t>(i & 0xFF));
      auto encPromise = sender.encryptFrameAsync(ArrayBuffer::copy(pt), static_cast<double>(i + 1));
      auto ct = encPromise.awaitValue();
      auto decPromise = receiver.decryptFrameAsync(ct);
      try {
        (void)decPromise.awaitValue();
        asyncRoundTrips.fetch_add(1, std::memory_order_relaxed);
      } catch (...) {
        // Expected occasionally while tToggle flips enabled mid-flight
      }
    }
  });

  // Thread 2: Concurrent native RTP media worker (encryptV2 + decryptV2 for video & audio)
  std::thread tMediaA([&]() {
    const std::vector<uint8_t> h264 = {
        0x00, 0x00, 0x00, 0x01, 0x67, 0x42, 0x00, 0x1E,
        0x00, 0x00, 0x00, 0x01, 0x68, 0xCE, 0x3C, 0x80,
        0x00, 0x00, 0x00, 0x01, 0x65, 0x88, 0x84, 0x22, 0x33};
    std::vector<uint8_t> out;
    for (int i = 0; i < 120; ++i) {
      auto wire = encryptV2(sb, /*VIDEO*/ 1, h264);
      (void)decryptV2(rb, /*VIDEO*/ 1, wire, out);
      rawOps.fetch_add(1, std::memory_order_relaxed);
    }
  });

  // Thread 3: Second concurrent media worker (audio encryptV2/decryptV2 + async encrypt)
  std::thread tMediaB([&]() {
    const std::vector<uint8_t> opus = {0xF8, 0x11, 0x22, 0x33, 0x44, 0x55, 0x66, 0x77};
    std::vector<uint8_t> out;
    for (int i = 0; i < 120; ++i) {
      auto wire = encryptV2(sb, /*AUDIO*/ 0, opus);
      (void)decryptV2(rb, /*AUDIO*/ 0, wire, out);
      rawOps.fetch_add(1, std::memory_order_relaxed);
    }
  });

  // Thread 4: Concurrent setEnabled toggling + stats reads + resetStats
  std::thread tToggle([&]() {
    for (int i = 0; i < 80; ++i) {
      const bool on = (i % 3) != 0;
      sender.setEnabled(on);
      receiver.setEnabled(on);
      (void)sender.getEnabled();
      (void)receiver.getEnabled();
      (void)sender.getStats();
      (void)receiver.getStats();
      if (i % 20 == 0) {
        receiver.resetStats();
      }
      std::this_thread::yield();
    }
    sender.setEnabled(true);
    receiver.setEnabled(true);
  });

  // Thread 5: Concurrent key ratcheting + exportSharedKey
  std::thread tRatchet([&]() {
    for (int i = 0; i < 12; ++i) {
      (void)senderKeys->ratchetSharedKey(0);
      auto exported = senderKeys->exportSharedKey(std::nullopt);
      assert(exported.has_value() && exported->size() == 32);
      std::this_thread::sleep_for(std::chrono::milliseconds(1));
    }
    stop.store(true, std::memory_order_release);
  });

  tAsync.join();
  tMediaA.join();
  tMediaB.join();
  tToggle.join();
  tRatchet.join();

  assert(rawOps.load() == 240);

  // Separate deterministic concurrent async round-trip verification (no toggling interference)
  auto cleanKeysA = std::make_shared<HybridKeyProvider>(
      KeyProviderOptions("tsan-clean-salt", 16.0, true, SFrameCipherSuite::AES_256_GCM_SHA512_128));
  auto cleanKeysB = std::make_shared<HybridKeyProvider>(
      KeyProviderOptions("tsan-clean-salt", 16.0, true, SFrameCipherSuite::AES_256_GCM_SHA512_128));
  cleanKeysA->setSharedKey(makeKey(0xAB), 0);
  cleanKeysB->setSharedKey(makeKey(0xAB), 0);
  HybridFrameCryptor cleanSender("alice", cleanKeysA);
  HybridFrameCryptor cleanReceiver("alice", cleanKeysB);

  std::vector<Promise<ArrayBuffer>> encPromises;
  std::vector<std::vector<uint8_t>> expectedPlaintexts;
  constexpr int kParallelAsync = 16;
  encPromises.reserve(kParallelAsync);
  expectedPlaintexts.reserve(kParallelAsync);
  for (int i = 0; i < kParallelAsync; ++i) {
    std::vector<uint8_t> pt(128, static_cast<uint8_t>(i + 1));
    expectedPlaintexts.push_back(pt);
    encPromises.push_back(
        cleanSender.encryptFrameAsync(ArrayBuffer::copy(pt), static_cast<double>(i + 1)));
  }

  std::vector<Promise<ArrayBuffer>> decPromises;
  decPromises.reserve(kParallelAsync);
  for (int i = 0; i < kParallelAsync; ++i) {
    auto ct = encPromises[i].awaitValue();
    decPromises.push_back(cleanReceiver.decryptFrameAsync(ct));
  }
  for (int i = 0; i < kParallelAsync; ++i) {
    auto dec = decPromises[i].awaitValue();
    assert(dec.size() == expectedPlaintexts[i].size());
    assert(std::memcmp(dec.data(), expectedPlaintexts[i].data(), dec.size()) == 0);
  }
  assert(cleanSender.getStats().encryptedFrames == static_cast<double>(kParallelAsync));
  assert(cleanReceiver.getStats().decryptedFrames == static_cast<double>(kParallelAsync));

  sb->release(sb->context);
  rb->release(rb->context);

  std::cout << "PASS: Multi-threaded concurrent stress test (async Promise + v2 bridge + toggle + ratchet, TSan clean)\n";
}

// Fable #10 regression: hammer concurrent native resolve+retain+encrypt+release across
// multiple threads against rapid ~HybridFrameCryptor() destruction under ASan + TSan.
void testConcurrentRetainReleaseVsDestroyTsan() {
  auto keys = std::make_shared<HybridKeyProvider>(
      KeyProviderOptions("retain-destroy-salt", 8.0, true, SFrameCipherSuite::AES_256_GCM_SHA512_128));
  keys->setSharedKey(makeKey(0xC3), 0);

  const size_t baseHandles = activeRegistryCount();
  const size_t baseTxHandles = activeTransformerRegistryCount();
  std::atomic<int64_t> activeToken{0};
  std::atomic<int64_t> activeTxToken{0};
  std::atomic<bool> done{false};
  std::atomic<uint64_t> successfulRetains{0};
  std::atomic<uint64_t> successfulTxRetains{0};

  auto workerFn = [&]() {
    const std::vector<uint8_t> opus = {0xF8, 0x01, 0x02, 0x03, 0x04, 0x05};
    while (!done.load(std::memory_order_acquire)) {
      const int64_t tok = activeToken.load(std::memory_order_acquire);
      if (tok != 0) {
        const auto* b = resolveAndRetainToken(tok);
        if (b != nullptr) {
          auto wire = encryptV2(b, /*AUDIO*/ 0, opus);
          assert(wire.size() > opus.size());
          b->release(b->context);
          successfulRetains.fetch_add(1, std::memory_order_relaxed);
        }
      }
      const int64_t txTok = activeTxToken.load(std::memory_order_acquire);
      if (txTok != 0) {
        const auto* tx = resolveAndRetainTransformerToken(txTok);
        if (tx != nullptr) {
          NitroEncodedFrameMetadata meta{};
          meta.media_type = NITRO_ENCODED_MEDIA_AUDIO;
          meta.video_codec = NITRO_VIDEO_CODEC_OPUS;
          meta.ssrc = 0x5555u;
          std::vector<uint8_t> out(tx->max_output_byte_size(tx->context, opus.size()));
          size_t written = 0;
          const int rc = tx->transform(
              tx->context, &meta, opus.data(), opus.size(), out.data(), out.size(), &written);
          assert(rc == NITRO_ENCODED_TRANSFORM_MODIFIED && written > opus.size());
          tx->release(tx->context);
          successfulTxRetains.fetch_add(1, std::memory_order_relaxed);
        }
      }
      if (tok == 0 && txTok == 0) {
        std::this_thread::yield();
      }
    }
  };

  std::thread w1(workerFn);
  std::thread w2(workerFn);
  std::thread w3(workerFn);

  for (int iter = 0; iter < 200; ++iter) {
    auto cryptor = std::make_unique<HybridFrameCryptor>("race-peer", keys);
    const int64_t tok = cryptor->getNativeEncryptorHandle();
    const int64_t txTok = cryptor->getNativeEncryptorTransformerHandle();
    activeToken.store(tok, std::memory_order_release);
    activeTxToken.store(txTok, std::memory_order_release);
    // Let workers race resolveAndRetainToken() right into ~HybridFrameCryptor()!
    if ((iter & 3) == 0) {
      std::this_thread::yield();
    }
    // Intentionally destroy BEFORE clearing activeToken so workers actively look up the
    // token concurrently with ~HybridFrameCryptor() -> unregisterHandle()!
    cryptor.reset();
    activeToken.store(0, std::memory_order_release);
    activeTxToken.store(0, std::memory_order_release);
  }

  done.store(true, std::memory_order_release);
  w1.join();
  w2.join();
  w3.join();

  assert(activeRegistryCount() == baseHandles);
  assert(activeTransformerRegistryCount() == baseTxHandles);
  assert(successfulRetains.load() > 0);
  assert(successfulTxRetains.load() > 0);
  std::cout << "PASS: Concurrent retain/release vs ~HybridFrameCryptor() destruction stress ("
            << successfulRetains.load() << " cryptor retains, "
            << successfulTxRetains.load() << " transformer retains, TSan/ASan clean)\n";
}

void testAuthenticatedReplayWindowsAndCounterModes() {
  // 1. Authenticated-prefix replay protection (1024-frame window, SSRC-independent!)
  {
    auto senderKeys = std::make_shared<HybridKeyProvider>(
        KeyProviderOptions("replay-salt", 8.0, false, SFrameCipherSuite::AES_256_GCM_SHA512_128));
    auto receiverKeys = std::make_shared<HybridKeyProvider>(
        KeyProviderOptions("replay-salt", 8.0, false, SFrameCipherSuite::AES_256_GCM_SHA512_128));
    senderKeys->setKey("alice", makeKey(0x41), 0);
    receiverKeys->setKey("alice", makeKey(0x41), 0);

    // Two distinct senders sharing the same per-participant keyProvider ("alice", keyIndex=0):
    // MUST draw strictly monotonic unique counters inside the slot's random 24-bit prefix subspace!
    HybridFrameCryptor senderLayerA("alice", senderKeys);
    HybridFrameCryptor senderLayerB("alice", senderKeys);
    HybridFrameCryptor receiver("alice", receiverKeys);

    const auto* sbA = resolveToken(senderLayerA.getNativeEncryptorHandle());
    const auto* sbB = resolveToken(senderLayerB.getNativeEncryptorHandle());
    const auto* rb = resolveToken(receiver.getNativeDecryptorHandle());

    const std::vector<uint8_t> vp8 = {0x90, 0x80, 0x01, 0x02, 0x03, 0x04};
    auto firstB = encryptV2(sbB, /*VIDEO*/ 1, vp8);
    crypto::SFrameHeader hdrFirst{};
    assert(crypto::parseSFrameHeader(firstB, hdrFirst));
    const uint64_t prefix = hdrFirst.frameCounter >> 29;
    assert(prefix >= 1 && prefix <= 0xFFFFFFULL);
    assert((hdrFirst.frameCounter & ((1ULL << 29) - 1ULL)) == 1ULL);

    // Encrypt 600 frames on simulcast layer A (SSRC 0x11111111) -> counters base+2..base+601
    std::vector<uint8_t> out;
    std::vector<uint8_t> earlyPktA;
    for (int i = 0; i < 600; ++i) {
      auto pktA = encryptV2(sbA, /*VIDEO*/ 1, vp8);
      if (i == 0) earlyPktA = pktA;
      crypto::SFrameHeader hdrA{};
      assert(crypto::parseSFrameHeader(pktA, hdrA));
      assert(hdrA.frameCounter == hdrFirst.frameCounter + static_cast<uint64_t>(i + 1));
      assert(decryptV2(rb, /*VIDEO*/ 1, pktA, out, {}, /*ssrc=*/0x11111111u));
      assert(out == vp8);
    }

    // Security check (Medium #4): SFU changing SSRC to replay an already-seen packet MUST FAIL!
    assert(!decryptV2(rb, /*VIDEO*/ 1, earlyPktA, out, {}, /*ssrc=*/0x99999999u));

    // Layer B's counter=base+1 (600 frames behind Layer A!) MUST STILL DECRYPT inside the
    // 1024-frame replay window regardless of SSRC!
    assert(decryptV2(rb, /*VIDEO*/ 1, firstB, out, {}, /*ssrc=*/0x22222222u));
    assert(out == vp8);

    // Replaying Layer B's exact packet on EITHER the same or a forged SSRC MUST be rejected!
    assert(!decryptV2(rb, /*VIDEO*/ 1, firstB, out, {}, /*ssrc=*/0x22222222u));
    assert(!decryptV2(rb, /*VIDEO*/ 1, firstB, out, {}, /*ssrc=*/0x33333333u));

    // Audio stream has its own mediaType replay window (bound in AAD)
    const std::vector<uint8_t> opus = {0xF8, 0xAA, 0xBB, 0xCC};
    auto audioPkt = encryptV2(sbA, /*AUDIO*/ 0, opus);
    assert(decryptV2(rb, /*AUDIO*/ 0, audioPkt, out, {}, /*ssrc=*/0xAAAA0001u));
    assert(out == opus);
    assert(!decryptV2(rb, /*AUDIO*/ 0, audioPkt, out, {}, /*ssrc=*/0xBBBB0002u));

    // Medium #5: clearKeys() + setKey() with the exact same key allocates a FRESH 24-bit prefix
    // so (key, nonce) pairs are NEVER reused from frame 0, AND receiver decrypts without blackout!
    senderKeys->clearKeys();
    senderKeys->setKey("alice", makeKey(0x41), 0);
    auto afterReload = encryptV2(sbA, /*VIDEO*/ 1, vp8);
    crypto::SFrameHeader hdrReload{};
    assert(crypto::parseSFrameHeader(afterReload, hdrReload));
    const uint64_t reloadPrefix = hdrReload.frameCounter >> 29;
    assert(reloadPrefix >= 1 && reloadPrefix <= 0xFFFFFFULL);
    assert(reloadPrefix != prefix);
    assert(decryptV2(rb, /*VIDEO*/ 1, afterReload, out, {}, /*ssrc=*/0x11111111u));
    assert(out == vp8);
    assert(!decryptV2(rb, /*VIDEO*/ 1, afterReload, out, {}, /*ssrc=*/0x11111111u));

    // Low (Counter escape): huge requested frameCounter on encryptFrame() MUST stay inside the
    // subspace and NEVER poison subsequent media frames!
    ArrayBuffer hugeReqCt = senderLayerA.encryptFrame(
        ArrayBuffer::copy(opus), static_cast<double>((1ULL << 53) - 10ULL));
    crypto::SFrameHeader hdrHuge{};
    assert(crypto::parseSFrameHeader(
        std::span<const uint8_t>(hugeReqCt.data(), hugeReqCt.size()), hdrHuge));
    assert((hdrHuge.frameCounter >> 29) == reloadPrefix);
    // Subsequent media frame must still succeed!
    auto nextMedia = encryptV2(sbA, /*VIDEO*/ 1, vp8);
    assert(decryptV2(rb, /*VIDEO*/ 1, nextMedia, out, {}, /*ssrc=*/0x11111111u));
    assert(out == vp8);
  }

  // 2. Shared-key mode: distinct 24-bit prefixes across recreated cryptors NEVER black out receiver!
  {
    auto sharedKp = std::make_shared<HybridKeyProvider>(
        KeyProviderOptions("shared-prefix-salt", 8.0, true, SFrameCipherSuite::AES_256_GCM_SHA512_128));
    auto receiverKp = std::make_shared<HybridKeyProvider>(
        KeyProviderOptions("shared-prefix-salt", 8.0, true, SFrameCipherSuite::AES_256_GCM_SHA512_128));
    sharedKp->setSharedKey(makeKey(0x7A), 0);
    receiverKp->setSharedKey(makeKey(0x7A), 0);

    HybridFrameCryptor receiver("peer-rx", receiverKp);
    const auto* rb = resolveToken(receiver.getNativeDecryptorHandle());
    const std::vector<uint8_t> opus = {0xF8, 0x11, 0x22, 0x33};
    std::vector<uint8_t> out;

    // Recreate sender cryptors 12 times on the exact same key & SSRC (guarantees both higher and
    // lower 24-bit prefixes occur!): receiver MUST decrypt every single one without blackout!
    uint64_t prevPrefix = 0;
    for (int i = 0; i < 12; ++i) {
      HybridFrameCryptor recreatedSender("peer-tx", sharedKp);
      const auto* sb = resolveToken(recreatedSender.getNativeEncryptorHandle());
      auto pkt = encryptV2(sb, /*AUDIO*/ 0, opus);
      crypto::SFrameHeader hdr{};
      assert(crypto::parseSFrameHeader(pkt, hdr));
      const uint64_t pfx = hdr.frameCounter >> 29;
      assert(pfx >= 1 && pfx <= 0xFFFFFFULL);
      assert(pfx != prevPrefix);
      prevPrefix = pfx;
      assert(decryptV2(rb, /*AUDIO*/ 0, pkt, out, {}, /*ssrc=*/0));
      assert(out == opus);
    }

    // HEVC slice NALs (IDR_W_RADL = 0x26 0x01, TRAIL_R = 0x02 0x01) must NOT be H.264-wrapped
    // on the legacy FrameEncryptor path!
    HybridFrameCryptor hevcSender("peer-hevc", sharedKp);
    const auto* hsb = resolveToken(hevcSender.getNativeEncryptorHandle());
    const std::vector<uint8_t> hevcIdrSlice = {0x00, 0x00, 0x00, 0x01, 0x26, 0x01, 0xAF, 0x01, 0x02};
    const std::vector<uint8_t> hevcTrailSlice = {0x00, 0x00, 0x00, 0x01, 0x02, 0x01, 0xD0, 0x03, 0x04};
    for (const auto& frame : {hevcIdrSlice, hevcTrailSlice}) {
      auto wire = encryptV2(hsb, /*VIDEO*/ 1, frame);
      assert(!(wire.size() >= 6 && wire[0] == 0 && wire[1] == 0 && wire[2] == 0 && wire[3] == 1 && wire[5] == 0xEE));
      assert(decryptV2(rb, /*VIDEO*/ 1, wire, out));
      assert(out == frame);
    }
  }

  std::cout << "PASS: Authenticated-prefix 1024-frame replay protection, SSRC-replay defense, reload nonce safety, and counter-escape guard\n";
}

void testEncodedFrameTransformerBridgeCodecs() {
  auto senderKeys = std::make_shared<HybridKeyProvider>(
      KeyProviderOptions("m159-salt", 8.0, false, SFrameCipherSuite::AES_256_GCM_SHA512_128));
  auto receiverKeys = std::make_shared<HybridKeyProvider>(
      KeyProviderOptions("m159-salt", 8.0, false, SFrameCipherSuite::AES_256_GCM_SHA512_128));
  senderKeys->setKey("alice", makeKey(0xD5), 0);
  receiverKeys->setKey("alice", makeKey(0xD5), 0);

  const size_t baseTxHandles = activeTransformerRegistryCount();
  auto sender = std::make_unique<HybridFrameCryptor>("alice", senderKeys);
  auto receiver = std::make_unique<HybridFrameCryptor>("alice", receiverKeys);

  const int64_t encTxTok = sender->getNativeEncryptorTransformerHandle();
  const int64_t decTxTok = receiver->getNativeDecryptorTransformerHandle();
  assert(encTxTok != 0 && decTxTok != 0 && encTxTok != decTxTok);
  // Each HybridFrameCryptor registers both its encrypt and decrypt transformer bridges (2 * 2 = 4).
  assert(activeTransformerRegistryCount() == baseTxHandles + 4);

  const NitroEncodedFrameTransformerBridge* encTx = resolveTransformerToken(encTxTok);
  const NitroEncodedFrameTransformerBridge* decTx = resolveTransformerToken(decTxTok);
  assert(encTx != nullptr && decTx != nullptr);
  assert(encTx == sender->getEncryptorTransformerBridge());
  assert(decTx == receiver->getDecryptorTransformerBridge());
  assert(encTx->magic == NITRO_ENCODED_FRAME_TRANSFORMER_BRIDGE_MAGIC);
  assert(encTx->magic == 0x4E575431u);
  assert(encTx->struct_size == sizeof(NitroEncodedFrameTransformerBridge));
  assert(encTx->version == NITRO_ENCODED_FRAME_TRANSFORMER_BRIDGE_VERSION);
  assert(encTx->try_retain != nullptr);
  assert(decTx->magic == 0x4E575431u);
  assert(decTx->struct_size == sizeof(NitroEncodedFrameTransformerBridge));
  assert(decTx->version == 1u);
  assert(decTx->try_retain != nullptr);

  auto runTransform = [](const NitroEncodedFrameTransformerBridge* tx,
                         const NitroEncodedFrameMetadata& meta,
                         const std::vector<uint8_t>& input,
                         std::vector<uint8_t>& output) -> int {
    const size_t cap = tx->max_output_byte_size(tx->context, input.size());
    output.assign(cap, 0);
    size_t written = 0;
    const int rc = tx->transform(
        tx->context, &meta, input.data(), input.size(), output.data(), output.size(), &written);
    if (rc == NITRO_ENCODED_TRANSFORM_MODIFIED) {
      output.resize(written);
    } else {
      output.clear();
    }
    return rc;
  };

  // 1. H.264 keyframe (exact codec + is_keyframe=1): preserves SPS/PPS, hides SEI, uses 0x65 wrapper NAL
  {
    const std::vector<uint8_t> spsBody = {0x67, 0x42, 0x00, 0x1E, 0x9A, 0x74};
    const std::vector<uint8_t> ppsBody = {0x68, 0xCE, 0x3C, 0x80};
    std::vector<uint8_t> h264Key = {
        0x00, 0x00, 0x00, 0x01, 0x06, 0x05, 0xDE, 0xAD, 0xBE, 0xEF, // SEI (must NOT leak)
        0x00, 0x00, 0x01};
    h264Key.insert(h264Key.end(), spsBody.begin(), spsBody.end());
    h264Key.insert(h264Key.end(), {0x00, 0x00, 0x01});
    h264Key.insert(h264Key.end(), ppsBody.begin(), ppsBody.end());
    h264Key.insert(h264Key.end(), {0x00, 0x00, 0x01, 0x65, 0x88, 0x84, 0x11, 0x22});

    NitroEncodedFrameMetadata meta{};
    meta.media_type = NITRO_ENCODED_MEDIA_VIDEO;
    meta.video_codec = NITRO_VIDEO_CODEC_H264;
    meta.is_keyframe = 1;
    meta.ssrc = 0x1001u;

    std::vector<uint8_t> wire, plain;
    assert(runTransform(encTx, meta, h264Key, wire) == NITRO_ENCODED_TRANSFORM_MODIFIED);
    assert(containsSubsequence(wire, spsBody));
    assert(containsSubsequence(wire, ppsBody));
    assert(!containsSubsequence(wire, {0xDE, 0xAD, 0xBE, 0xEF}));
    assert(containsSubsequence(wire, {0x00, 0x00, 0x00, 0x01, 0x65, 0xEE}));

    assert(runTransform(decTx, meta, wire, plain) == NITRO_ENCODED_TRANSFORM_MODIFIED);
    assert(plain == h264Key);

    // Replay MUST return NITRO_ENCODED_TRANSFORM_DROP
    assert(runTransform(decTx, meta, wire, plain) == NITRO_ENCODED_TRANSFORM_DROP);

    // Plaintext unencrypted H.264 while enabled MUST return NITRO_ENCODED_TRANSFORM_DROP
    assert(runTransform(decTx, meta, h264Key, plain) == NITRO_ENCODED_TRANSFORM_DROP);
  }

  // 2. H.264 delta P-frame (is_keyframe=0): uses exact 0x41 wrapper NAL
  {
    const std::vector<uint8_t> h264Delta = {0x00, 0x00, 0x00, 0x01, 0x41, 0x9A, 0x33, 0x44, 0x55};
    NitroEncodedFrameMetadata meta{};
    meta.media_type = NITRO_ENCODED_MEDIA_VIDEO;
    meta.video_codec = NITRO_VIDEO_CODEC_H264;
    meta.is_keyframe = 0;
    meta.ssrc = 0x1001u;

    std::vector<uint8_t> wire, plain;
    assert(runTransform(encTx, meta, h264Delta, wire) == NITRO_ENCODED_TRANSFORM_MODIFIED);
    assert(wire.size() >= 6 && wire[4] == 0x41 && wire[5] == 0xEE);
    assert(runTransform(decTx, meta, wire, plain) == NITRO_ENCODED_TRANSFORM_MODIFIED);
    assert(plain == h264Delta);
  }

  // 3. Non-H.264 video codecs (VP8, VP9, AV1, H265) on standard-packetizer FrameTransformer path
  //    MUST fail closed (DROP) rather than emitting raw SFrame bytes into codec-specific RTP
  //    packetizers. Non-H.264 video E2EE requires `requireFrameEncryption: true` (FrameEncryptor path).
  struct CodecCase {
    NitroEncodedVideoCodec codec;
    uint32_t ssrc;
    std::vector<uint8_t> payload;
  };
  const CodecCase videoCases[] = {
      {NITRO_VIDEO_CODEC_VP8, 0x2001u, {0x90, 0x80, 0x01, 0xAA, 0xBB, 0xCC, 0xDD}},
      {NITRO_VIDEO_CODEC_VP9, 0x2002u, {0x82, 0x49, 0x83, 0x42, 0x00, 0x77, 0x88}},
      {NITRO_VIDEO_CODEC_AV1, 0x2003u, {0x00, 0x00, 0x00, 0x01, 0x65, 0x12, 0x00, 0x0A, 0x0B}},
      {NITRO_VIDEO_CODEC_H265, 0x2004u, {0x00, 0x00, 0x00, 0x01, 0x40, 0x01, 0x0C, 0x01, 0xFF}},
  };
  for (const auto& vc : videoCases) {
    NitroEncodedFrameMetadata meta{};
    meta.media_type = NITRO_ENCODED_MEDIA_VIDEO;
    meta.video_codec = vc.codec;
    meta.is_keyframe = 1;
    meta.ssrc = vc.ssrc;

    std::vector<uint8_t> wire, plain;
    assert(runTransform(encTx, meta, vc.payload, wire) == NITRO_ENCODED_TRANSFORM_DROP);
    assert(runTransform(decTx, meta, vc.payload, plain) == NITRO_ENCODED_TRANSFORM_DROP);
  }

  // 4. OPUS audio: pure SFrame 1.0 payload framing + cross-media isolation
  {
    const std::vector<uint8_t> opus = {0xF8, 0xFF, 0xFE, 0x12, 0x34, 0x56, 0x78};
    NitroEncodedFrameMetadata audioMeta{};
    audioMeta.media_type = NITRO_ENCODED_MEDIA_AUDIO;
    audioMeta.video_codec = NITRO_VIDEO_CODEC_OPUS;
    audioMeta.is_keyframe = 1;
    audioMeta.ssrc = 0x3001u;

    std::vector<uint8_t> wire, plain;
    assert(runTransform(encTx, audioMeta, opus, wire) == NITRO_ENCODED_TRANSFORM_MODIFIED);

    // Cross-media attack (audio packet fed as video VP8) MUST DROP!
    NitroEncodedFrameMetadata wrongMedia = audioMeta;
    wrongMedia.media_type = NITRO_ENCODED_MEDIA_VIDEO;
    wrongMedia.video_codec = NITRO_VIDEO_CODEC_VP8;
    assert(runTransform(decTx, wrongMedia, wire, plain) == NITRO_ENCODED_TRANSFORM_DROP);

    // Correct OPUS audio decrypts cleanly
    assert(runTransform(decTx, audioMeta, wire, plain) == NITRO_ENCODED_TRANSFORM_MODIFIED);
    assert(plain == opus);
  }

  // 5. Disabled passthrough (zero-copy NITRO_ENCODED_TRANSFORM_PASSTHROUGH) + native try_retain/release survival
  assert(encTx->try_retain(encTx->context) == 1);
  assert(decTx->try_retain(decTx->context) == 1);
  sender->setEnabled(false);
  receiver->setEnabled(false);
  sender.reset();
  receiver.reset();
  assert(activeTransformerRegistryCount() == baseTxHandles);
  assert(resolveTransformerToken(encTxTok) == nullptr);
  assert(resolveTransformerToken(decTxTok) == nullptr);

  {
    NitroEncodedFrameMetadata opusMeta{};
    opusMeta.media_type = NITRO_ENCODED_MEDIA_AUDIO;
    opusMeta.video_codec = NITRO_VIDEO_CODEC_OPUS;
    opusMeta.ssrc = 0x3001u;
    const std::vector<uint8_t> raw = {0xF8, 0x01, 0x02};
    std::vector<uint8_t> out;
    assert(runTransform(encTx, opusMeta, raw, out) == NITRO_ENCODED_TRANSFORM_PASSTHROUGH);
    assert(runTransform(decTx, opusMeta, raw, out) == NITRO_ENCODED_TRANSFORM_PASSTHROUGH);
  }

  encTx->release(encTx->context);
  decTx->release(decTx->context);
  assert(activeTransformerRegistryCount() == baseTxHandles);

  std::cout << "PASS: M159 NitroEncodedFrameTransformerBridge (H264 + OPUS encrypt/decrypt, fail-closed non-H264 video, passthrough, retain/release)\n";
}

} // namespace

int main() {
  testH264SpsPpsTrackerMutationsAndMismatchedChromiumAad();
  testUnsealGraceWindow();
  testRatchetGraceAndBridgeRetainReleaseLifetime();
  testHevcAndNonAnnexBPassWithoutH264Wrapping();
  testSenderDisabledPassThroughNeverDecrypts();
  testResetStatsPreservesReplayProtection();
  testRatchetSlidingWindowBudgetCannotBeBypassedByValidFrames();
  testMultiStepRatchetRetainsIntermediateEpochsAnd64BitKeyIdAndExportSharedKey();
  testConcurrentMultiThreadedStressTsan();
  testConcurrentRetainReleaseVsDestroyTsan();
  testAuthenticatedReplayWindowsAndCounterModes();
  testEncodedFrameTransformerBridgeCodecs();
  std::cout << "ALL HYBRID FRAME CRYPTOR INTEGRATION TESTS PASSED!\n";
  return 0;
}
