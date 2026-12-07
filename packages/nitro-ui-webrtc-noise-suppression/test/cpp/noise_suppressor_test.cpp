#include <NitroWebRTCNoiseSuppression/DeepFilterNetEngine.hpp>
#include <NitroWebRTCNoiseSuppression/HybridNoiseSuppressor.hpp>
#include <NitroWebRTCSPI/NitroWebRTCSPI.h>

#include <atomic>
#include <cassert>
#include <cmath>
#include <cstdint>
#include <cstdio>
#include <cstring>
#include <limits>
#include <memory>
#include <thread>
#include <vector>

using namespace margelo::nitro;
using namespace margelo::nitro::webrtcns;

namespace margelo::nitro::webrtcns {
HybridNoiseSuppressorSpec::~HybridNoiseSuppressorSpec() = default;
const std::shared_ptr<const HybridClass>& HybridNoiseSuppressorSpec::Class::get() {
  static const auto cls = std::make_shared<const HybridClass>();
  return cls;
}
} // namespace margelo::nitro::webrtcns

namespace {

void testBridgeLifecycleAndFloatScaling() {
  NoiseSuppressionConfig cfg(24.0, 0.02, std::nullopt);
  auto suppressor = std::make_shared<HybridNoiseSuppressor>(cfg);

  assert(suppressor->getIsReady());
  assert(suppressor->getBackend() == NoiseSuppressionBackend::DEEP_FILTER_NET_3);
  assert(suppressor->getEnabled());
  assert(std::abs(suppressor->getAttenuationLimitDb() - 24.0) < 1e-4);
  assert(std::abs(suppressor->getPostFilterBeta() - 0.02) < 1e-4);

  const int64_t token = suppressor->getNativeAudioBridgeHandle();
  assert(token >= 0x30000001LL && token <= 0x3FFFFFFFLL);

  int retained = 0;
  const int64_t rawPtr = nitro_webrtc_retain_audio_bridge(token, &retained);
  assert(rawPtr != 0 && retained == 1);

  const auto* bridge = reinterpret_cast<const NitroAudioBridge*>(static_cast<uintptr_t>(rawPtr));
  assert(bridge->magic == NITRO_AUDIO_BRIDGE_MAGIC);
  assert(bridge->version == NITRO_AUDIO_BRIDGE_VERSION);
  assert(bridge->process_capture_float_in_place != nullptr);
  assert(bridge->process_capture_in_place != nullptr);

  // 1) Low-amplitude noise frame in Chromium AudioBuffer scale [-32768, 32767] -> attenuated.
  std::vector<float> ch0(480, 327.68f); // 0.01 normalized (< 0.05 threshold)
  std::vector<float> ch1(480, -327.68f);
  float* chans[2] = {ch0.data(), ch1.data()};
  int rc = bridge->process_capture_float_in_place(bridge->context, chans, 480, 48000, 2);
  assert(rc == 0);
  // 24 dB attenuation ~= 0.063x amplitude -> ~20.67
  assert(std::abs(ch0[0]) < 30.0f);
  assert(std::abs(ch1[0]) < 30.0f);

  // 2) Speech-level frame -> preserved without clipping.
  std::vector<float> speech(480, 8192.0f); // 0.25 normalized
  float* speechChans[1] = {speech.data()};
  rc = bridge->process_capture_float_in_place(bridge->context, speechChans, 480, 48000, 1);
  assert(rc == 0);
  assert(std::abs(speech[0] - 8192.0f) < 1.0f);

  // 3) Disabled suppressor bypasses untouched and increments bypassedFrames.
  suppressor->setEnabled(false);
  std::vector<float> bypassBuf(480, 327.68f);
  float* bypassChans[1] = {bypassBuf.data()};
  rc = bridge->process_capture_float_in_place(bridge->context, bypassChans, 480, 48000, 1);
  assert(rc == 0);
  assert(std::abs(bypassBuf[0] - 327.68f) < 1e-3f);
  suppressor->setEnabled(true);

  // 4) Non-48kHz sample rate safely bypasses without crashing.
  std::vector<float> narrow(160, 100.0f);
  float* narrowChans[1] = {narrow.data()};
  rc = bridge->process_capture_float_in_place(bridge->context, narrowChans, 160, 16000, 1);
  assert(rc == 0);
  assert(std::abs(narrow[0] - 100.0f) < 1e-3f);

  // 5) NaN guard: corrupt frame fails cleanly and increments errorFrames.
  std::vector<float> corrupt(480, 100.0f);
  corrupt[17] = std::numeric_limits<float>::quiet_NaN();
  float* corruptChans[1] = {corrupt.data()};
  rc = bridge->process_capture_float_in_place(bridge->context, corruptChans, 480, 48000, 1);
  assert(rc != 0);

  // 6) Interleaved int16 fallback path.
  std::vector<int16_t> pcm16(480, 328);
  rc = bridge->process_capture_in_place(bridge->context, pcm16.data(), 480, 48000, 1);
  assert(rc == 0);
  assert(std::abs(pcm16[0]) < 35);

  const auto stats = suppressor->getStats();
  assert(stats.processedFrames == 3.0);
  assert(stats.bypassedFrames == 2.0);
  assert(stats.errorFrames == 1.0);

  // 7) Offline processFrame() API.
  std::vector<float> offlineIn(480, 0.01f);
  std::vector<uint8_t> rawBytes(480 * sizeof(float));
  std::memcpy(rawBytes.data(), offlineIn.data(), rawBytes.size());
  auto outBuf = suppressor->processFrame(ArrayBuffer::copy(rawBytes.data(), rawBytes.size()));
  assert(outBuf.size() == rawBytes.size());
  float firstOut = 0.0f;
  std::memcpy(&firstOut, outBuf.data(), sizeof(float));
  assert(std::abs(firstOut) < 0.002f);

  // 8) Teardown while bridge is still retained by Chromium audio thread must not UAF.
  suppressor->dispose();
  assert(suppressor->getNativeAudioBridgeHandle() == 0);
  assert(nitro_webrtc_resolve_audio_bridge(token) == 0);
  assert(!suppressor->getIsReady());

  // In-flight callback after dispose() safely bypasses without crashing.
  std::vector<float> postDispose(480, 500.0f);
  float* postChans[1] = {postDispose.data()};
  rc = bridge->process_capture_float_in_place(bridge->context, postChans, 480, 48000, 1);
  assert(rc == 0);
  assert(std::abs(postDispose[0] - 500.0f) < 1e-3f);

  // Drop the last reference held by simulated Chromium engine.
  nitro_webrtc_release_audio_bridge(rawPtr, retained);
}

void testConcurrentAudioThreadAndTeardownRace() {
  for (int iter = 0; iter < 16; ++iter) {
    auto suppressor = std::make_shared<HybridNoiseSuppressor>(std::nullopt);
    const int64_t token = suppressor->getNativeAudioBridgeHandle();
    int retained = 0;
    const int64_t rawPtr = nitro_webrtc_retain_audio_bridge(token, &retained);
    assert(rawPtr != 0 && retained == 1);
    const auto* bridge =
        reinterpret_cast<const NitroAudioBridge*>(static_cast<uintptr_t>(rawPtr));

    std::atomic<bool> stopAudio{false};
    std::thread audioThread([&]() {
      std::vector<float> frame(480, 200.0f);
      float* chans[1] = {frame.data()};
      while (!stopAudio.load(std::memory_order_relaxed)) {
        bridge->process_capture_float_in_place(bridge->context, chans, 480, 48000, 1);
      }
    });

    std::thread controlThread([&]() {
      for (int step = 0; step < 40; ++step) {
        suppressor->setAttenuationLimitDb((step % 2 == 0) ? 18.0 : 80.0);
        suppressor->setPostFilterBeta((step % 2 == 0) ? 0.01 : 0.03);
        suppressor->setEnabled((step % 3) != 0);
        (void)suppressor->getStats();
      }
      suppressor->dispose();
    });

    controlThread.join();
    stopAudio.store(true, std::memory_order_relaxed);
    audioThread.join();

    nitro_webrtc_release_audio_bridge(rawPtr, retained);
  }
}

} // namespace

int main() {
  testBridgeLifecycleAndFloatScaling();
  testConcurrentAudioThreadAndTeardownRace();
  std::printf("[noise_suppressor_test] ALL PASSED\n");
  return 0;
}
