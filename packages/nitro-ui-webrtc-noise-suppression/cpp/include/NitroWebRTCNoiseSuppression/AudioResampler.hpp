#pragma once

#include <algorithm>
#include <array>
#include <cmath>
#include <cstddef>
#include <cstdint>
#include <cstring>

namespace margelo::nitro::webrtcns {

/**
 * Zero-allocation rational polyphase windowed-sinc FIR resampler bridging
 * WebRTC 10 ms capture frames at 8 / 16 / 24 / 32 kHz to and from DeepFilterNet3's
 * native 48 kHz (480 samples / 10 ms) frame format.
 *
 * Design guarantees:
 * - Zero overhead at 48 kHz: callers take a direct fast path and never invoke this class.
 * - Zero heap allocations after construction; all filter taps are precomputed once in
 *   immutable static tables, and per-channel history buffers live inline in fixed arrays.
 * - Blackman-windowed sinc prototype normalized per polyphase branch for exact DC unity
 *   gain (zero periodic amplitude ripple across phases) and clean anti-aliasing.
 * - Exact rational ratios for every 10 ms WebRTC rate so output phase resets to 0 at every
 *   frame boundary with zero drift across frames:
 *     8 kHz  (80)  <-> 48 kHz (480): 6:1 / 1:6
 *     16 kHz (160) <-> 48 kHz (480): 3:1 / 1:3
 *     24 kHz (240) <-> 48 kHz (480): 2:1 / 1:2
 *     32 kHz (320) <-> 48 kHz (480): 3:2 / 2:3
 */
class AudioResampler final {
public:
  static constexpr int32_t kModelSampleRateHz = 48000;
  static constexpr size_t kModelFrameLength = 480; // 10 ms at 48 kHz

  // Half-length in lower-rate samples. Gives 12 lower-rate taps total across every
  // supported ratio -> exact 5,760 MACs per 10 ms pass (~5-10 us on mobile ARM64).
  static constexpr size_t kHalfLowerRateTaps = 6;
  static constexpr size_t kMaxPhases = 6;        // L <= 6 (8 -> 48 kHz)
  static constexpr size_t kMaxTapsPerPhase = 72; // 48 -> 8 kHz: 2 * 6 * 6 = 72
  static constexpr size_t kMaxWorkSamples = kModelFrameLength + kMaxTapsPerPhase;

  enum class RateIndex : uint8_t {
    kNone = 0,
    k8k = 1,
    k16k = 2,
    k24k = 3,
    k32k = 4,
  };

  /** Returns true when `(sampleRateHz, framesPerChannel)` is a supported 10 ms capture frame. */
  static constexpr bool isSupported10msFormat(
      int32_t sampleRateHz,
      size_t framesPerChannel) noexcept {
    switch (sampleRateHz) {
      case 48000:
        return framesPerChannel == 480;
      case 32000:
        return framesPerChannel == 320;
      case 24000:
        return framesPerChannel == 240;
      case 16000:
        return framesPerChannel == 160;
      case 8000:
        return framesPerChannel == 80;
      default:
        return false;
    }
  }

  /** Precomputes immutable polyphase FIR coefficient tables once (safe to call off audio thread). */
  static void ensureTablesInitialized() noexcept {
    (void)filterBank();
  }

  AudioResampler() noexcept = default;

  /** Resets streaming filter history (e.g. on mid-call route/sample-rate switch). */
  void reset() noexcept {
    _upHistory.fill(0.0f);
    _downHistory.fill(0.0f);
  }

  /**
   * Ensures filter state matches `sampleRateHz`. Resets history cleanly whenever
   * the input rate changes so route switches (e.g. speaker <-> Bluetooth HFP) never
   * carry stale filter tails across rates.
   */
  bool configureForRate(int32_t sampleRateHz) noexcept {
    const RateIndex next = rateIndexFor(sampleRateHz);
    if (next == RateIndex::kNone) {
      return false;
    }
    if (_activeRate != next) {
      reset();
      _activeRate = next;
    }
    return true;
  }

  /**
   * Upsamples one 10 ms frame (`inLen` samples at `_activeRate`) into `out48k` (480 samples).
   * `in` and `out48k` must not alias.
   */
  bool upsampleTo48k(const float* in, size_t inLen, float* out48k) noexcept {
    if (in == nullptr || out48k == nullptr || _activeRate == RateIndex::kNone) {
      return false;
    }
    const PolyphaseKernel& kernel = filterBank().up[static_cast<size_t>(_activeRate)];
    if (inLen != kernel.expectedInLen) {
      return false;
    }
    applyKernel(kernel, in, inLen, out48k, kModelFrameLength, _upHistory);
    return true;
  }

  /**
   * Downsamples one 10 ms 48 kHz frame (`in48k`, 480 samples) into `out` (`outLen` samples at `_activeRate`).
   * `in48k` and `out` must not alias.
   */
  bool downsampleFrom48k(const float* in48k, float* out, size_t outLen) noexcept {
    if (in48k == nullptr || out == nullptr || _activeRate == RateIndex::kNone) {
      return false;
    }
    const PolyphaseKernel& kernel = filterBank().down[static_cast<size_t>(_activeRate)];
    if (outLen != kernel.expectedOutLen) {
      return false;
    }
    applyKernel(kernel, in48k, kModelFrameLength, out, outLen, _downHistory);
    return true;
  }

  /** Estimated per-instance memory footprint for accounting. */
  static constexpr size_t memoryBytes() noexcept {
    return sizeof(AudioResampler);
  }

private:
  struct PolyphaseKernel {
    size_t upFactor = 1;       // L
    size_t downFactor = 1;     // M
    size_t tapsPerPhase = 1;   // P = N / L
    size_t expectedInLen = 0;
    size_t expectedOutLen = 0;
    // coeffs[r][p] = prototype tap h[p * L + r], normalized per phase r so sum_p == 1.0
    std::array<std::array<float, kMaxTapsPerPhase>, kMaxPhases> coeffs{};
  };

  struct FilterBank {
    std::array<PolyphaseKernel, 5> up{};
    std::array<PolyphaseKernel, 5> down{};

    FilterBank() noexcept {
      // 8 kHz (80) <-> 48 kHz (480)
      up[static_cast<size_t>(RateIndex::k8k)] = buildKernel(6, 1, 80, 480);
      down[static_cast<size_t>(RateIndex::k8k)] = buildKernel(1, 6, 480, 80);
      // 16 kHz (160) <-> 48 kHz (480)
      up[static_cast<size_t>(RateIndex::k16k)] = buildKernel(3, 1, 160, 480);
      down[static_cast<size_t>(RateIndex::k16k)] = buildKernel(1, 3, 480, 160);
      // 24 kHz (240) <-> 48 kHz (480)
      up[static_cast<size_t>(RateIndex::k24k)] = buildKernel(2, 1, 240, 480);
      down[static_cast<size_t>(RateIndex::k24k)] = buildKernel(1, 2, 480, 240);
      // 32 kHz (320) <-> 48 kHz (480)
      up[static_cast<size_t>(RateIndex::k32k)] = buildKernel(3, 2, 320, 480);
      down[static_cast<size_t>(RateIndex::k32k)] = buildKernel(2, 3, 480, 320);
    }
  };

  static constexpr RateIndex rateIndexFor(int32_t sampleRateHz) noexcept {
    switch (sampleRateHz) {
      case 8000:
        return RateIndex::k8k;
      case 16000:
        return RateIndex::k16k;
      case 24000:
        return RateIndex::k24k;
      case 32000:
        return RateIndex::k32k;
      default:
        return RateIndex::kNone;
    }
  }

  static PolyphaseKernel buildKernel(
      size_t upFactor,
      size_t downFactor,
      size_t expectedInLen,
      size_t expectedOutLen) noexcept {
    constexpr double kPi = 3.14159265358979323846;

    PolyphaseKernel kernel{};
    kernel.upFactor = upFactor;
    kernel.downFactor = downFactor;
    kernel.expectedInLen = expectedInLen;
    kernel.expectedOutLen = expectedOutLen;

    const size_t maxFactor = std::max(upFactor, downFactor);
    const size_t totalTaps = 2 * kHalfLowerRateTaps * maxFactor;
    kernel.tapsPerPhase = totalTaps / upFactor;

    // Normalized cutoff in cycles per intermediate sample (0.45 / max(L, M) keeps passband
    // flat to ~85-90% of lower Nyquist while Blackman window suppresses aliasing/imaging).
    const double cutoff = 0.45 / static_cast<double>(maxFactor);
    const double center = 0.5 * static_cast<double>(totalTaps - 1);
    const double denom = static_cast<double>(totalTaps - 1);

    for (size_t r = 0; r < upFactor; ++r) {
      double phaseSum = 0.0;
      std::array<double, kMaxTapsPerPhase> raw{};
      for (size_t p = 0; p < kernel.tapsPerPhase; ++p) {
        const size_t idx = p * upFactor + r;
        const double t = static_cast<double>(idx) - center;
        double sinc = 2.0 * cutoff;
        if (std::abs(t) > 1e-12) {
          sinc = std::sin(2.0 * kPi * cutoff * t) / (kPi * t);
        }
        const double w =
            0.42 - 0.5 * std::cos(2.0 * kPi * static_cast<double>(idx) / denom) +
            0.08 * std::cos(4.0 * kPi * static_cast<double>(idx) / denom);
        raw[p] = sinc * w;
        phaseSum += raw[p];
      }
      const double invSum = (std::abs(phaseSum) > 1e-12) ? (1.0 / phaseSum) : 1.0;
      for (size_t p = 0; p < kernel.tapsPerPhase; ++p) {
        kernel.coeffs[r][p] = static_cast<float>(raw[p] * invSum);
      }
    }
    return kernel;
  }

  static const FilterBank& filterBank() noexcept {
    static const FilterBank bank{};
    return bank;
  }

  void applyKernel(
      const PolyphaseKernel& kernel,
      const float* in,
      size_t inLen,
      float* out,
      size_t outLen,
      std::array<float, kMaxTapsPerPhase>& history) noexcept {
    const size_t P = kernel.tapsPerPhase;
    const size_t histLen = P - 1;
    const size_t L = kernel.upFactor;
    const size_t M = kernel.downFactor;

    // Assemble contiguous [history | current frame] in inline scratch buffer (0 heap allocs).
    if (histLen > 0) {
      std::memcpy(_work.data(), history.data(), histLen * sizeof(float));
    }
    std::memcpy(_work.data() + histLen, in, inLen * sizeof(float));

    for (size_t k = 0; k < outLen; ++k) {
      const size_t m = k * M;
      const size_t q = m / L;
      const size_t r = m % L;
      const float* taps = kernel.coeffs[r].data();
      const size_t base = histLen + q;

      float acc = 0.0f;
      for (size_t p = 0; p < P; ++p) {
        acc += taps[p] * _work[base - p];
      }
      out[k] = acc;
    }

    // Preserve the trailing `P - 1` input samples for seamless next-frame continuity.
    if (histLen > 0) {
      std::memcpy(history.data(), _work.data() + inLen, histLen * sizeof(float));
    }
  }

  RateIndex _activeRate = RateIndex::kNone;
  std::array<float, kMaxTapsPerPhase> _upHistory{};
  std::array<float, kMaxTapsPerPhase> _downHistory{};
  std::array<float, kMaxWorkSamples> _work{};
};

} // namespace margelo::nitro::webrtcns
