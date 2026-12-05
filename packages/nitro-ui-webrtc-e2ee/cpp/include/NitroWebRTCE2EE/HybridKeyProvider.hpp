#pragma once

#include <NitroWebRTCE2EE/HybridKeyProviderSpec.hpp>
#include <NitroWebRTCE2EE/SFrameCrypto.hpp>

#include <atomic>
#include <cstdint>
#include <deque>
#include <memory>
#include <mutex>
#include <optional>
#include <string>
#include <unordered_map>
#include <unordered_set>
#include <vector>

namespace margelo::nitro::webrtce2ee {

/**
 * Shared C++20 SFrame 1.0 key ring managing per-participant and room-shared E2EE keys.
 *
 * Nonce / Counter Safety:
 * - In per-participant mode (`sharedKeyMode == false`, recommended per RFC 9605), each
 *   `(participantId, keyIndex)` slot owns a shared atomic counter within a CSPRNG 24-bit
 *   prefix subspace (bits 29..52, leaving 2^29 = 536M frames per slot load), deduplicated
 *   in-process across `clearKeys()` / `setKey()` reloads so multiple `FrameCryptor` instances
 *   for the same participant never collide and reloads avoid restarting at frame 0.
 * - In room-shared key mode (`sharedKeyMode == true`), each sender cryptor derives its own
 *   24-bit SHA-256(participantId || CSPRNG) counter prefix (bits 29..52, leaving 2^29 frames
 *   per session inside JS safe integers). For large multi-sender rooms in `sharedKeyMode`,
 *   applications SHOULD assign each sender a unique 64-bit `keyIndex` (RFC 9605 KID) so
 *   HKDF derives cryptographically independent keys and base salts per sender.
 */
class HybridKeyProvider final : public HybridKeyProviderSpec {
public:
  static constexpr const char* kSharedParticipantId = "__shared__";
  static constexpr size_t kMinKeyBytes = 16;
  static constexpr size_t kMaxRatchetWindowSize = 64;
  static constexpr size_t kMaxPreviousEpochs = 4;
  static constexpr uint64_t kMaxSafeKeyIndex = (1ULL << 53) - 1ULL;
  static constexpr uint64_t kCounterSubspaceMask = (1ULL << 29) - 1ULL;

  struct KeyEpochSnapshot {
    std::shared_ptr<const crypto::DerivedKeyMaterial> current;
    /** Up to `kMaxPreviousEpochs` prior epochs (newest first) for in-flight packet grace window. */
    std::vector<std::shared_ptr<const crypto::DerivedKeyMaterial>> previous;
  };

  struct DerivedKeyWithCounter {
    std::shared_ptr<const crypto::DerivedKeyMaterial> material;
    /**
     * Shared strictly-monotonic counter for `(participantId, keyIndex)` inside the slot's
     * CSPRNG-allocated 29-bit subspace `[counterBase, counterMax]`.
     * Used in per-participant mode (`sharedKeyMode == false`) so multiple cryptors sharing a
     * key slot never collide AND reloading the same key after `clearKeys()` or app relaunch
     * never reuses (key, nonce) pairs from frame 0.
     */
    std::shared_ptr<std::atomic<uint64_t>> counter;
    uint64_t counterBase = 0;
    uint64_t counterMax = (1ULL << 53) - 1ULL;
  };

  explicit HybridKeyProvider(const KeyProviderOptions& options);

  void setSharedKey(const ArrayBuffer& key, double keyIndex) override;
  void setKey(const std::string& participantId, const ArrayBuffer& key, double keyIndex) override;
  ArrayBuffer ratchetSharedKey(double keyIndex) override;
  ArrayBuffer ratchetKey(const std::string& participantId, double keyIndex) override;
  std::optional<ArrayBuffer> exportSharedKey(const std::optional<double>& keyIndex) override;
  std::optional<ArrayBuffer> exportKey(const std::string& participantId, double keyIndex) override;
  bool hasKey(const std::string& participantId, double keyIndex) override;
  void clearKeys() override;

  // Internal C++ API consumed directly by HybridFrameCryptor (zero copy, zero JS/JNI/ObjC overhead).
  std::shared_ptr<const crypto::DerivedKeyMaterial> getDerivedKey(
      const std::string& participantId,
      uint64_t keyIndex) const;

  DerivedKeyWithCounter getDerivedKeyWithCounter(
      const std::string& participantId,
      uint64_t keyIndex) const;

  KeyEpochSnapshot getKeyEpochSnapshot(
      const std::string& participantId,
      uint64_t keyIndex) const;

  /**
   * Allocates a process-local-unique non-zero 24-bit session prefix for `sharedKeyMode == true`,
   * computed via SHA-256(participantId || CSPRNG(16 bytes)) so distinct peers and reconnects
   * occupy disjoint 29-bit counter subspaces.
   */
  uint32_t allocateSharedSessionPrefix24(const std::string& participantId);

  /**
   * Atomically commits a ratcheted epoch chain `[baseGen+1, ..., targetGen]` only if the slot
   * has not already advanced past `targetGen` (prevents concurrent multi-track backwards
   * regression) and retains up to `kMaxPreviousEpochs` intermediate/prior epochs (newest first).
   * Returns the number of epochs actually advanced (0 if commit was skipped).
   */
  uint64_t commitRatchetedKey(
      const std::string& participantId,
      uint64_t keyIndex,
      uint64_t expectedBaseGeneration,
      const std::vector<std::shared_ptr<const crypto::DerivedKeyMaterial>>& ratchetedChain);

  const std::string& ratchetSalt() const { return _ratchetSalt; }
  size_t ratchetWindowSize() const { return _ratchetWindowSize; }
  bool sharedKeyMode() const noexcept { return _sharedKeyMode; }
  crypto::CipherSuiteId cipherSuite() const { return _cipherSuite; }

private:
  struct KeySlot {
    std::shared_ptr<const crypto::DerivedKeyMaterial> current;
    std::deque<std::shared_ptr<const crypto::DerivedKeyMaterial>> previous;
    std::shared_ptr<std::atomic<uint64_t>> counter;
    uint64_t counterBase = 0;
    uint64_t counterMax = (1ULL << 53) - 1ULL;
  };

  uint32_t allocateSessionPrefix24Locked(const std::string& participantId);
  std::string resolveParticipantKey(const std::string& participantId) const;

  const std::string _ratchetSalt;
  const size_t _ratchetWindowSize;
  const bool _sharedKeyMode;
  const crypto::CipherSuiteId _cipherSuite;
  mutable std::mutex _mutex;
  std::unordered_map<std::string, std::unordered_map<uint64_t, KeySlot>> _rings;
  std::unordered_set<uint32_t> _usedSharedPrefixes;
};

} // namespace margelo::nitro::webrtce2ee
