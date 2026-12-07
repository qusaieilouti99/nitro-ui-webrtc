#include <NitroWebRTCNoiseSuppression/DeepFilterNetEngine.hpp>

#include <algorithm>
#include <cmath>
#include <cstring>

#if defined(NITRO_NS_USE_DEEPFILTERNET) && NITRO_NS_USE_DEEPFILTERNET
extern "C" {
struct DFState;
DFState* df_create(const char* path, float atten_lim, const char* log_level);
size_t df_get_frame_length(DFState* st);
void df_set_atten_lim(DFState* st, float lim_db);
void df_set_post_filter_beta(DFState* st, float beta);
float df_process_frame(DFState* st, float* input, float* output);
void df_free(DFState* st);
}
#endif

namespace margelo::nitro::webrtcns {

namespace {

inline float clampAttenDb(float db) noexcept {
  if (!std::isfinite(db)) {
    return 100.0f;
  }
  return std::clamp(db, 0.0f, 100.0f);
}

inline float clampPostFilterBeta(float beta) noexcept {
  if (!std::isfinite(beta)) {
    return 0.02f;
  }
  return std::clamp(beta, 0.0f, 0.05f);
}

} // namespace

bool DeepFilterNetEngine::isCompiledWithDeepFilterNet() noexcept {
#if defined(NITRO_NS_USE_DEEPFILTERNET) && NITRO_NS_USE_DEEPFILTERNET
  return true;
#elif defined(NITRO_NS_TEST_BACKEND) && NITRO_NS_TEST_BACKEND
  return true;
#else
  return false;
#endif
}

DeepFilterNetEngine::DeepFilterNetEngine(
    float attenuationLimitDb,
    float postFilterBeta,
    const std::string& modelPath)
    : _attenuationLimitDb(clampAttenDb(attenuationLimitDb)),
      _postFilterBeta(clampPostFilterBeta(postFilterBeta)) {
#if defined(NITRO_NS_USE_DEEPFILTERNET) && NITRO_NS_USE_DEEPFILTERNET
  const char* pathArg = modelPath.empty() ? nullptr : modelPath.c_str();
  DFState* state = df_create(pathArg, _attenuationLimitDb, nullptr);
  if (state != nullptr) {
    const size_t reportedLen = df_get_frame_length(state);
    if (reportedLen == kDefaultFrameLength) {
      df_set_post_filter_beta(state, _postFilterBeta);
      _dfState = state;
      _frameLength = reportedLen;
      _ready = true;
    } else {
      df_free(state);
    }
  }
#elif defined(NITRO_NS_TEST_BACKEND) && NITRO_NS_TEST_BACKEND
  (void)modelPath;
  _frameLength = kDefaultFrameLength;
  _ready = true;
#else
  (void)modelPath;
  _ready = false;
#endif
}

DeepFilterNetEngine::~DeepFilterNetEngine() {
#if defined(NITRO_NS_USE_DEEPFILTERNET) && NITRO_NS_USE_DEEPFILTERNET
  if (_dfState != nullptr) {
    df_free(static_cast<DFState*>(_dfState));
    _dfState = nullptr;
  }
#endif
  _ready = false;
}

bool DeepFilterNetEngine::isReady() const noexcept {
  return _ready;
}

size_t DeepFilterNetEngine::estimatedMemoryBytes() const noexcept {
#if defined(NITRO_NS_USE_DEEPFILTERNET) && NITRO_NS_USE_DEEPFILTERNET
  return _ready ? (4u * 1024u * 1024u) : 4096u;
#else
  return 4096u;
#endif
}

void DeepFilterNetEngine::setAttenuationLimitDb(float limitDb) noexcept {
  _attenuationLimitDb = clampAttenDb(limitDb);
#if defined(NITRO_NS_USE_DEEPFILTERNET) && NITRO_NS_USE_DEEPFILTERNET
  if (_dfState != nullptr) {
    df_set_atten_lim(static_cast<DFState*>(_dfState), _attenuationLimitDb);
  }
#endif
}

void DeepFilterNetEngine::setPostFilterBeta(float beta) noexcept {
  _postFilterBeta = clampPostFilterBeta(beta);
#if defined(NITRO_NS_USE_DEEPFILTERNET) && NITRO_NS_USE_DEEPFILTERNET
  if (_dfState != nullptr) {
    df_set_post_filter_beta(static_cast<DFState*>(_dfState), _postFilterBeta);
  }
#endif
}

bool DeepFilterNetEngine::processFrameNormalized(
    const float* input,
    float* output,
    size_t numSamples,
    float* outLocalSnrDb) noexcept {
  if (input == nullptr || output == nullptr || numSamples != _frameLength || !_ready) {
    return false;
  }

  // Guard against corrupt input frames (NaN / Inf) before touching neural state.
  for (size_t i = 0; i < numSamples; ++i) {
    if (!std::isfinite(input[i])) {
      return false;
    }
  }

#if defined(NITRO_NS_USE_DEEPFILTERNET) && NITRO_NS_USE_DEEPFILTERNET
  // DeepFilterNet3's C API takes mutable float* for input; copy into a local stack buffer
  // when aliasing or to preserve original input on error without allocating on the heap.
  float inputCopy[kDefaultFrameLength];
  std::memcpy(inputCopy, input, numSamples * sizeof(float));
  const float snrDb = df_process_frame(
      static_cast<DFState*>(_dfState),
      inputCopy,
      _scratchOut);

  for (size_t i = 0; i < numSamples; ++i) {
    if (!std::isfinite(_scratchOut[i])) {
      if (output != input) {
        std::memcpy(output, input, numSamples * sizeof(float));
      }
      return false;
    }
    output[i] = std::clamp(_scratchOut[i], -1.0f, 1.0f);
  }
  if (outLocalSnrDb != nullptr) {
    *outLocalSnrDb = std::isfinite(snrDb) ? snrDb : 0.0f;
  }
  return true;
#elif defined(NITRO_NS_TEST_BACKEND) && NITRO_NS_TEST_BACKEND
  // Deterministic test-only spectral gate used solely by host ASan/UBSan/TSan unit tests
  // to validate NitroAudioBridge (NWA1) scaling, attenuation, and thread-safety invariants.
  double energySum = 0.0;
  for (size_t i = 0; i < numSamples; ++i) {
    energySum += static_cast<double>(input[i]) * static_cast<double>(input[i]);
  }
  const float rms = static_cast<float>(std::sqrt(energySum / static_cast<double>(numSamples)));
  const float snrDb = (rms > 1e-6f) ? (20.0f * std::log10(rms / 0.01f)) : -60.0f;

  // Attenuate low-level noise frames up to `_attenuationLimitDb` while preserving speech-level frames.
  float gain = 1.0f;
  if (rms < 0.05f && _attenuationLimitDb > 0.0f) {
    const float attenLinear = std::pow(10.0f, -_attenuationLimitDb / 20.0f);
    gain = std::clamp(attenLinear, 0.0f, 1.0f);
  }
  for (size_t i = 0; i < numSamples; ++i) {
    output[i] = std::clamp(input[i] * gain, -1.0f, 1.0f);
  }
  if (outLocalSnrDb != nullptr) {
    *outLocalSnrDb = snrDb;
  }
  return true;
#else
  if (output != input) {
    std::memcpy(output, input, numSamples * sizeof(float));
  }
  if (outLocalSnrDb != nullptr) {
    *outLocalSnrDb = 0.0f;
  }
  return false;
#endif
}

} // namespace margelo::nitro::webrtcns
