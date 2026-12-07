#pragma once

#include <cstddef>
#include <cstdint>
#include <string>

namespace margelo::nitro::webrtcns {

/**
 * Low-level neural speech enhancement engine wrapper supporting DeepFilterNet3's
 * C FFI (`libdeep_filter`, 48 kHz / 480-sample = 10ms frames).
 *
 * Threading: NOT thread-safe on its own; callers (`HybridNoiseSuppressor`) serialize
 * `processFrameNormalized` and parameter updates per channel instance.
 * Real-time contract: the C++ wrapper performs zero heap allocations per frame.
 */
class DeepFilterNetEngine final {
public:
  static constexpr int32_t kExpectedSampleRateHz = 48000;
  static constexpr size_t kDefaultFrameLength = 480; // 10 ms at 48 kHz

  DeepFilterNetEngine(
      float attenuationLimitDb,
      float postFilterBeta,
      const std::string& modelPath);
  ~DeepFilterNetEngine();

  DeepFilterNetEngine(const DeepFilterNetEngine&) = delete;
  DeepFilterNetEngine& operator=(const DeepFilterNetEngine&) = delete;

  /** Returns `true` when backed by a live neural model (or test backend). */
  bool isReady() const noexcept;

  /** Returns `true` when compiled with real DeepFilterNet3 (`libdeep_filter`). */
  static bool isCompiledWithDeepFilterNet() noexcept;

  /** Required frame length in samples (480 for 48 kHz / 10ms). */
  size_t frameLength() const noexcept { return _frameLength; }

  /** Estimated native memory footprint for Nitro `getExternalMemorySize()`. */
  size_t estimatedMemoryBytes() const noexcept;

  void setAttenuationLimitDb(float limitDb) noexcept;
  void setPostFilterBeta(float beta) noexcept;

  /**
   * Processes exactly `frameLength()` mono float32 samples normalized in `[-1.0f, 1.0f]`.
   * Writes enhanced output into `output` (may alias `input`).
   * On success returns `true` and sets `*outLocalSnrDb` (if non-null).
   * On failure or non-finite output leaves `output` safely populated with `input` and returns `false`.
   */
  bool processFrameNormalized(
      const float* input,
      float* output,
      size_t numSamples,
      float* outLocalSnrDb) noexcept;

private:
#if defined(NITRO_NS_USE_DEEPFILTERNET) && NITRO_NS_USE_DEEPFILTERNET
  void* _dfState = nullptr;
  float _scratchOut[kDefaultFrameLength]{};
#endif
  size_t _frameLength = kDefaultFrameLength;
  float _attenuationLimitDb = 100.0f;
  float _postFilterBeta = 0.02f;
  bool _ready = false;
};

} // namespace margelo::nitro::webrtcns
