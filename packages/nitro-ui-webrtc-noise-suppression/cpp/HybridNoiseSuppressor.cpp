#include <NitroWebRTCNoiseSuppression/AudioResampler.hpp>
#include <NitroWebRTCNoiseSuppression/HybridNoiseSuppressor.hpp>
#include <NitroWebRTCNoiseSuppression/DeepFilterNetEngine.hpp>

#include <algorithm>
#include <array>
#include <atomic>
#include <chrono>
#include <cmath>
#include <cstring>
#include <mutex>
#include <stdexcept>

namespace margelo::nitro::webrtcns {

namespace {

constexpr float kChromiumPcmScale = 32768.0f;
constexpr float kInvChromiumPcmScale = 1.0f / 32768.0f;
constexpr int32_t kMaxSupportedChannels = 2;

} // namespace

struct HybridNoiseSuppressor::SuppressorCore {
  std::atomic<int> nativeRefCount{1};
  std::atomic<bool> disposed{false};
  std::atomic<bool> enabled{true};
  std::atomic<float> attenuationLimitDb{100.0f};
  std::atomic<float> postFilterBeta{0.02f};

  std::atomic<uint64_t> processedFrames{0};
  std::atomic<uint64_t> bypassedFrames{0};
  std::atomic<uint64_t> errorFrames{0};
  std::atomic<float> lastLocalSnrDb{0.0f};
  std::atomic<uint64_t> totalProcessTimeNs{0};

  std::mutex processMutex;
  std::array<std::unique_ptr<DeepFilterNetEngine>, kMaxSupportedChannels> channelEngines;
  std::array<AudioResampler, kMaxSupportedChannels> channelResamplers;
  float normalizedScratch[DeepFilterNetEngine::kDefaultFrameLength]{};
  float resampledScratch[DeepFilterNetEngine::kDefaultFrameLength]{};
  int32_t lastCaptureSampleRateHz = 0;

  // Dedicated offline engine for synchronous JS `processFrame()` benchmarks/tests so
  // calling `processFrame()` during a live call never corrupts real-time RNN state or
  // contends on `processMutex`.
  std::string modelPath;
  std::mutex offlineMutex;
  std::unique_ptr<DeepFilterNetEngine> offlineEngine;

  NitroAudioBridge bridge{};
  std::atomic<int64_t> bridgeToken{0};
  bool ready = false;
  NoiseSuppressionBackend backend = NoiseSuppressionBackend::UNAVAILABLE;

  SuppressorCore(float attenDb, float beta, const std::string& configuredModelPath)
      : modelPath(configuredModelPath) {
    const float clampedAtten = std::isfinite(attenDb) ? std::clamp(attenDb, 0.0f, 100.0f) : 100.0f;
    const float clampedBeta = std::isfinite(beta) ? std::clamp(beta, 0.0f, 0.05f) : 0.02f;
    attenuationLimitDb.store(clampedAtten, std::memory_order_relaxed);
    postFilterBeta.store(clampedBeta, std::memory_order_relaxed);

    // Precompute immutable polyphase FIR tables once off the real-time audio thread.
    AudioResampler::ensureTablesInitialized();

    // Pre-allocate up to 2 independent RNN channel states so the real-time audio thread
    // never allocates even if capture switches between mono and stereo.
    for (int32_t ch = 0; ch < kMaxSupportedChannels; ++ch) {
      channelEngines[static_cast<size_t>(ch)] =
          std::make_unique<DeepFilterNetEngine>(clampedAtten, clampedBeta, modelPath);
    }
    ready = channelEngines[0] != nullptr && channelEngines[0]->isReady();
    backend = ready ? NoiseSuppressionBackend::DEEP_FILTER_NET_3
                    : NoiseSuppressionBackend::UNAVAILABLE;

    bridge.magic = NITRO_AUDIO_BRIDGE_MAGIC;
    bridge.struct_size = sizeof(NitroAudioBridge);
    bridge.version = NITRO_AUDIO_BRIDGE_VERSION;
    bridge.reserved = 0;
    bridge.context = this;
    bridge.retain = &SuppressorCore::bridgeRetain;
    bridge.release = &SuppressorCore::bridgeRelease;
    bridge.try_retain = &SuppressorCore::bridgeTryRetain;
    bridge.process_capture_float_in_place = &SuppressorCore::bridgeProcessCaptureFloat;
    bridge.process_capture_in_place = &SuppressorCore::bridgeProcessCaptureInt16;
    bridge.on_capture_tap = nullptr;
    bridge.on_playout_tap = nullptr;

    const int64_t token =
        nitro_webrtc_register_audio_bridge(reinterpret_cast<int64_t>(&bridge));
    bridgeToken.store(token, std::memory_order_release);
  }

  static void bridgeRetain(void* ctx) {
    auto* self = static_cast<SuppressorCore*>(ctx);
    self->nativeRefCount.fetch_add(1, std::memory_order_relaxed);
  }

  static int bridgeTryRetain(void* ctx) {
    auto* self = static_cast<SuppressorCore*>(ctx);
    if (self->disposed.load(std::memory_order_acquire)) {
      return 0;
    }
    int current = self->nativeRefCount.load(std::memory_order_relaxed);
    while (current > 0) {
      if (self->nativeRefCount.compare_exchange_weak(
              current, current + 1, std::memory_order_acq_rel, std::memory_order_relaxed)) {
        if (self->disposed.load(std::memory_order_acquire)) {
          bridgeRelease(ctx);
          return 0;
        }
        return 1;
      }
    }
    return 0;
  }

  static void bridgeRelease(void* ctx) {
    auto* self = static_cast<SuppressorCore*>(ctx);
    if (self->nativeRefCount.fetch_sub(1, std::memory_order_acq_rel) == 1) {
      delete self;
    }
  }

  void teardown() {
    if (disposed.exchange(true, std::memory_order_acq_rel)) {
      return;
    }
    const int64_t token = bridgeToken.exchange(0, std::memory_order_acq_rel);
    if (token != 0) {
      nitro_webrtc_unregister_audio_bridge(token);
    }
  }

  int processCaptureFloatLocked(
      float* const* channels,
      size_t framesPerChannel,
      int32_t sampleRateHz,
      int32_t numChannels) noexcept {
    if (disposed.load(std::memory_order_acquire) ||
        !enabled.load(std::memory_order_acquire) ||
        !ready) {
      bypassedFrames.fetch_add(1, std::memory_order_relaxed);
      return 0;
    }

    if (channels == nullptr ||
        !AudioResampler::isSupported10msFormat(sampleRateHz, framesPerChannel) ||
        numChannels <= 0 ||
        numChannels > kMaxSupportedChannels) {
      bypassedFrames.fetch_add(1, std::memory_order_relaxed);
      return 0;
    }

    const bool isNative48k =
        (sampleRateHz == DeepFilterNetEngine::kExpectedSampleRateHz &&
         framesPerChannel == DeepFilterNetEngine::kDefaultFrameLength);

    // Reset streaming resampler history whenever capture rate changes (e.g. speaker <-> Bluetooth).
    if (sampleRateHz != lastCaptureSampleRateHz) {
      for (auto& resampler : channelResamplers) {
        resampler.reset();
      }
      lastCaptureSampleRateHz = sampleRateHz;
    }

    const auto t0 = std::chrono::steady_clock::now();
    float snrSum = 0.0f;
    int32_t snrCount = 0;

    for (int32_t ch = 0; ch < numChannels; ++ch) {
      float* chBuf = channels[ch];
      auto* engine = channelEngines[static_cast<size_t>(ch)].get();
      if (chBuf == nullptr || engine == nullptr || !engine->isReady()) {
        errorFrames.fetch_add(1, std::memory_order_relaxed);
        return -1;
      }

      if (isNative48k) {
        // Fast path at 48 kHz: zero resampling overhead and zero extra buffer copies.
        for (size_t i = 0; i < framesPerChannel; ++i) {
          normalizedScratch[i] = chBuf[i] * kInvChromiumPcmScale;
        }

        float localSnrDb = 0.0f;
        if (!engine->processFrameNormalized(
                normalizedScratch, normalizedScratch, framesPerChannel, &localSnrDb)) {
          errorFrames.fetch_add(1, std::memory_order_relaxed);
          return -1;
        }

        for (size_t i = 0; i < framesPerChannel; ++i) {
          chBuf[i] = std::clamp(normalizedScratch[i] * kChromiumPcmScale, -32768.0f, 32767.0f);
        }
        snrSum += localSnrDb;
        snrCount += 1;
      } else {
        // Bluetooth HFP / wideband path (8, 16, 24, 32 kHz): guard against NaN/Inf before
        // touching FIR history or neural state, resample to 48 kHz, denoise, and resample back.
        for (size_t i = 0; i < framesPerChannel; ++i) {
          if (!std::isfinite(chBuf[i])) {
            errorFrames.fetch_add(1, std::memory_order_relaxed);
            return -1;
          }
          normalizedScratch[i] = chBuf[i] * kInvChromiumPcmScale;
        }

        auto& resampler = channelResamplers[static_cast<size_t>(ch)];
        if (!resampler.configureForRate(sampleRateHz) ||
            !resampler.upsampleTo48k(normalizedScratch, framesPerChannel, resampledScratch)) {
          errorFrames.fetch_add(1, std::memory_order_relaxed);
          return -1;
        }

        float localSnrDb = 0.0f;
        if (!engine->processFrameNormalized(
                resampledScratch,
                resampledScratch,
                DeepFilterNetEngine::kDefaultFrameLength,
                &localSnrDb)) {
          errorFrames.fetch_add(1, std::memory_order_relaxed);
          return -1;
        }

        if (!resampler.downsampleFrom48k(resampledScratch, normalizedScratch, framesPerChannel)) {
          errorFrames.fetch_add(1, std::memory_order_relaxed);
          return -1;
        }

        for (size_t i = 0; i < framesPerChannel; ++i) {
          if (!std::isfinite(normalizedScratch[i])) {
            errorFrames.fetch_add(1, std::memory_order_relaxed);
            return -1;
          }
        }
        for (size_t i = 0; i < framesPerChannel; ++i) {
          const float clampedNorm = std::clamp(normalizedScratch[i], -1.0f, 1.0f);
          chBuf[i] = std::clamp(clampedNorm * kChromiumPcmScale, -32768.0f, 32767.0f);
        }
        snrSum += localSnrDb;
        snrCount += 1;
      }
    }

    const auto elapsedNs = std::chrono::duration_cast<std::chrono::nanoseconds>(
                               std::chrono::steady_clock::now() - t0)
                               .count();
    processedFrames.fetch_add(1, std::memory_order_relaxed);
    if (elapsedNs > 0) {
      totalProcessTimeNs.fetch_add(static_cast<uint64_t>(elapsedNs), std::memory_order_relaxed);
    }
    if (snrCount > 0) {
      lastLocalSnrDb.store(snrSum / static_cast<float>(snrCount), std::memory_order_relaxed);
    }
    return 0;
  }

  static int bridgeProcessCaptureFloat(
      void* ctx,
      float* const* channels,
      size_t framesPerChannel,
      int32_t sampleRateHz,
      int32_t numChannels) {
    auto* self = static_cast<SuppressorCore*>(ctx);
    if (self == nullptr) {
      return -1;
    }
    if (self->disposed.load(std::memory_order_acquire) ||
        !self->enabled.load(std::memory_order_acquire) ||
        !self->ready) {
      self->bypassedFrames.fetch_add(1, std::memory_order_relaxed);
      return 0;
    }
    std::lock_guard<std::mutex> guard(self->processMutex);
    return self->processCaptureFloatLocked(channels, framesPerChannel, sampleRateHz, numChannels);
  }

  static int bridgeProcessCaptureInt16(
      void* ctx,
      int16_t* samples,
      size_t framesPerChannel,
      int32_t sampleRateHz,
      int32_t numChannels) {
    auto* self = static_cast<SuppressorCore*>(ctx);
    if (self == nullptr || samples == nullptr) {
      return -1;
    }
    if (self->disposed.load(std::memory_order_acquire) ||
        !self->enabled.load(std::memory_order_acquire) ||
        !self->ready) {
      self->bypassedFrames.fetch_add(1, std::memory_order_relaxed);
      return 0;
    }
    if (!AudioResampler::isSupported10msFormat(sampleRateHz, framesPerChannel) ||
        numChannels <= 0 ||
        numChannels > kMaxSupportedChannels) {
      self->bypassedFrames.fetch_add(1, std::memory_order_relaxed);
      return 0;
    }

    std::lock_guard<std::mutex> guard(self->processMutex);
    float planar[kMaxSupportedChannels][DeepFilterNetEngine::kDefaultFrameLength];
    float* ptrs[kMaxSupportedChannels] = {planar[0], planar[1]};
    for (size_t i = 0; i < framesPerChannel; ++i) {
      for (int32_t ch = 0; ch < numChannels; ++ch) {
        planar[ch][i] = static_cast<float>(samples[i * static_cast<size_t>(numChannels) + static_cast<size_t>(ch)]);
      }
    }
    const int rc = self->processCaptureFloatLocked(ptrs, framesPerChannel, sampleRateHz, numChannels);
    if (rc == 0) {
      for (size_t i = 0; i < framesPerChannel; ++i) {
        for (int32_t ch = 0; ch < numChannels; ++ch) {
          const float clamped = std::clamp(std::round(planar[ch][i]), -32768.0f, 32767.0f);
          samples[i * static_cast<size_t>(numChannels) + static_cast<size_t>(ch)] =
              static_cast<int16_t>(clamped);
        }
      }
    }
    return rc;
  }
};

HybridNoiseSuppressor::HybridNoiseSuppressor(const std::optional<NoiseSuppressionConfig>& config) {
  const float attenDb = config.has_value() && config->attenuationLimitDb.has_value()
                            ? static_cast<float>(*config->attenuationLimitDb)
                            : 100.0f;
  const float beta = config.has_value() && config->postFilterBeta.has_value()
                         ? static_cast<float>(*config->postFilterBeta)
                         : 0.02f;
  const std::string modelPath =
      (config.has_value() && config->modelPath.has_value()) ? *config->modelPath : std::string();

  // Allocate SuppressorCore with manual ref-count 1 and wrap in shared_ptr whose deleter
  // tears down the SPI token BEFORE dropping the creator ref.
  auto* rawCore = new SuppressorCore(attenDb, beta, modelPath);
  _core = std::shared_ptr<SuppressorCore>(rawCore, [](SuppressorCore* core) {
    core->teardown();
    SuppressorCore::bridgeRelease(core);
  });
}

HybridNoiseSuppressor::~HybridNoiseSuppressor() {
  if (_core != nullptr) {
    _core->teardown();
  }
}

void HybridNoiseSuppressor::dispose() {
  if (_core != nullptr) {
    _core->teardown();
  }
}

size_t HybridNoiseSuppressor::getExternalMemorySize() noexcept {
  if (_core == nullptr || _core->disposed.load(std::memory_order_acquire)) {
    return 0;
  }
  size_t total = sizeof(SuppressorCore);
  for (const auto& engine : _core->channelEngines) {
    if (engine != nullptr) {
      total += engine->estimatedMemoryBytes();
    }
  }
  return total;
}

NoiseSuppressionBackend HybridNoiseSuppressor::getBackend() {
  return _core != nullptr ? _core->backend : NoiseSuppressionBackend::UNAVAILABLE;
}

bool HybridNoiseSuppressor::getIsReady() {
  return _core != nullptr && _core->ready && !_core->disposed.load(std::memory_order_acquire);
}

bool HybridNoiseSuppressor::getEnabled() {
  return _core != nullptr && _core->enabled.load(std::memory_order_acquire);
}

void HybridNoiseSuppressor::setEnabled(bool enabled) {
  if (_core != nullptr) {
    _core->enabled.store(enabled, std::memory_order_release);
  }
}

double HybridNoiseSuppressor::getAttenuationLimitDb() {
  return _core != nullptr
             ? static_cast<double>(_core->attenuationLimitDb.load(std::memory_order_relaxed))
             : 0.0;
}

void HybridNoiseSuppressor::setAttenuationLimitDb(double attenuationLimitDb) {
  if (_core == nullptr) {
    return;
  }
  const float clamped = std::isfinite(attenuationLimitDb)
                            ? std::clamp(static_cast<float>(attenuationLimitDb), 0.0f, 100.0f)
                            : 100.0f;
  _core->attenuationLimitDb.store(clamped, std::memory_order_relaxed);
  {
    std::lock_guard<std::mutex> guard(_core->processMutex);
    for (auto& engine : _core->channelEngines) {
      if (engine != nullptr) {
        engine->setAttenuationLimitDb(clamped);
      }
    }
  }
  {
    std::lock_guard<std::mutex> guard(_core->offlineMutex);
    if (_core->offlineEngine != nullptr) {
      _core->offlineEngine->setAttenuationLimitDb(clamped);
    }
  }
}

double HybridNoiseSuppressor::getPostFilterBeta() {
  return _core != nullptr
             ? static_cast<double>(_core->postFilterBeta.load(std::memory_order_relaxed))
             : 0.0;
}

void HybridNoiseSuppressor::setPostFilterBeta(double postFilterBeta) {
  if (_core == nullptr) {
    return;
  }
  const float clamped = std::isfinite(postFilterBeta)
                            ? std::clamp(static_cast<float>(postFilterBeta), 0.0f, 0.05f)
                            : 0.02f;
  _core->postFilterBeta.store(clamped, std::memory_order_relaxed);
  {
    std::lock_guard<std::mutex> guard(_core->processMutex);
    for (auto& engine : _core->channelEngines) {
      if (engine != nullptr) {
        engine->setPostFilterBeta(clamped);
      }
    }
  }
  {
    std::lock_guard<std::mutex> guard(_core->offlineMutex);
    if (_core->offlineEngine != nullptr) {
      _core->offlineEngine->setPostFilterBeta(clamped);
    }
  }
}

int64_t HybridNoiseSuppressor::getNativeAudioBridgeHandle() {
  if (_core == nullptr || _core->disposed.load(std::memory_order_acquire)) {
    return 0;
  }
  return _core->bridgeToken.load(std::memory_order_acquire);
}

ArrayBuffer HybridNoiseSuppressor::processFrame(const ArrayBuffer& pcmFloat32) {
  constexpr size_t kExpectedBytes = DeepFilterNetEngine::kDefaultFrameLength * sizeof(float);
  if (pcmFloat32.size() != kExpectedBytes) {
    throw std::invalid_argument(
        "processFrame() expects exactly 480 float32 samples (1920 bytes = 10ms at 48 kHz).");
  }
  if (_core == nullptr || _core->disposed.load(std::memory_order_acquire)) {
    throw std::runtime_error("NoiseSuppressor has been disposed.");
  }

  auto out = ArrayBuffer::copy(pcmFloat32.data(), kExpectedBytes);

  if (!_core->enabled.load(std::memory_order_acquire) || !_core->ready) {
    _core->bypassedFrames.fetch_add(1, std::memory_order_relaxed);
    return out;
  }

  std::lock_guard<std::mutex> guard(_core->offlineMutex);
  if (_core->offlineEngine == nullptr) {
    _core->offlineEngine = std::make_unique<DeepFilterNetEngine>(
        _core->attenuationLimitDb.load(std::memory_order_relaxed),
        _core->postFilterBeta.load(std::memory_order_relaxed),
        _core->modelPath);
  }
  auto* engine = _core->offlineEngine.get();
  if (engine == nullptr || !engine->isReady()) {
    _core->bypassedFrames.fetch_add(1, std::memory_order_relaxed);
    return out;
  }

  const auto t0 = std::chrono::steady_clock::now();
  float localSnrDb = 0.0f;
  const bool ok = engine->processFrameNormalized(
      reinterpret_cast<const float*>(pcmFloat32.data()),
      reinterpret_cast<float*>(out.data()),
      DeepFilterNetEngine::kDefaultFrameLength,
      &localSnrDb);
  const auto elapsedNs = std::chrono::duration_cast<std::chrono::nanoseconds>(
                             std::chrono::steady_clock::now() - t0)
                             .count();

  if (ok) {
    _core->processedFrames.fetch_add(1, std::memory_order_relaxed);
    if (elapsedNs > 0) {
      _core->totalProcessTimeNs.fetch_add(
          static_cast<uint64_t>(elapsedNs), std::memory_order_relaxed);
    }
    _core->lastLocalSnrDb.store(localSnrDb, std::memory_order_relaxed);
  } else {
    std::memcpy(out.data(), pcmFloat32.data(), kExpectedBytes);
    _core->errorFrames.fetch_add(1, std::memory_order_relaxed);
  }
  return out;
}

NoiseSuppressionStats HybridNoiseSuppressor::getStats() {
  if (_core == nullptr) {
    return NoiseSuppressionStats(0.0, 0.0, 0.0, 0.0, 0.0);
  }
  const uint64_t processed = _core->processedFrames.load(std::memory_order_relaxed);
  const uint64_t bypassed = _core->bypassedFrames.load(std::memory_order_relaxed);
  const uint64_t errors = _core->errorFrames.load(std::memory_order_relaxed);
  const float snr = _core->lastLocalSnrDb.load(std::memory_order_relaxed);
  const uint64_t totalNs = _core->totalProcessTimeNs.load(std::memory_order_relaxed);
  const double avgUs = processed > 0
                           ? (static_cast<double>(totalNs) / static_cast<double>(processed) / 1000.0)
                           : 0.0;
  return NoiseSuppressionStats(
      static_cast<double>(processed),
      static_cast<double>(bypassed),
      static_cast<double>(errors),
      static_cast<double>(snr),
      avgUs);
}

void HybridNoiseSuppressor::resetStats() {
  if (_core == nullptr) {
    return;
  }
  _core->processedFrames.store(0, std::memory_order_relaxed);
  _core->bypassedFrames.store(0, std::memory_order_relaxed);
  _core->errorFrames.store(0, std::memory_order_relaxed);
  _core->lastLocalSnrDb.store(0.0f, std::memory_order_relaxed);
  _core->totalProcessTimeNs.store(0, std::memory_order_relaxed);
}

const NitroAudioBridge* HybridNoiseSuppressor::getAudioBridgeForTesting() const noexcept {
  if (_core == nullptr || _core->disposed.load(std::memory_order_acquire)) {
    return nullptr;
  }
  return &_core->bridge;
}

} // namespace margelo::nitro::webrtcns
