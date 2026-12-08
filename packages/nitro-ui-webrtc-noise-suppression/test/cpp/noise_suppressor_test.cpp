#include <NitroWebRTCNoiseSuppression/AudioResampler.hpp>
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

  // 4) Unsupported sample rate (e.g. 44.1 kHz) safely bypasses without crashing.
  std::vector<float> oddRate(441, 100.0f);
  float* oddChans[1] = {oddRate.data()};
  rc = bridge->process_capture_float_in_place(bridge->context, oddChans, 441, 44100, 1);
  assert(rc == 0);
  assert(std::abs(oddRate[0] - 100.0f) < 1e-3f);

  // 4b) Mismatched frame length for a supported rate safely bypasses.
  std::vector<float> badLen(128, 100.0f);
  float* badLenChans[1] = {badLen.data()};
  rc = bridge->process_capture_float_in_place(bridge->context, badLenChans, 128, 16000, 1);
  assert(rc == 0);
  assert(std::abs(badLen[0] - 100.0f) < 1e-3f);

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
  assert(stats.bypassedFrames == 3.0);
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

void testResampledBluetoothRatesAndMidCallSwitch() {
  constexpr double kPi = 3.14159265358979323846;

  // 1) Pure AudioResampler round-trip fidelity (DC unity gain + passband sine preservation)
  //    across all four Bluetooth/wideband rates: 8, 16, 24, 32 kHz.
  const int32_t rates[] = {8000, 16000, 24000, 32000};
  for (int32_t rate : rates) {
    const size_t n = static_cast<size_t>(rate / 100);
    AudioResampler resampler;
    assert(resampler.configureForRate(rate));

    // DC unity gain across 6 consecutive 10 ms frames (steady-state after filter warmup).
    std::vector<float> in(n, 0.5f);
    std::vector<float> up(480, 0.0f);
    std::vector<float> out(n, 0.0f);
    for (int frame = 0; frame < 6; ++frame) {
      assert(resampler.upsampleTo48k(in.data(), n, up.data()));
      assert(resampler.downsampleFrom48k(up.data(), out.data(), n));
    }
    for (size_t i = 0; i < n; ++i) {
      assert(std::abs(out[i] - 0.5f) < 1e-4f);
    }

    // 1 kHz speech-band sine wave energy preservation across 8 consecutive 10 ms frames.
    resampler.reset();
    double inEnergy = 0.0;
    double outEnergy = 0.0;
    size_t sampleIdx = 0;
    for (int frame = 0; frame < 8; ++frame) {
      for (size_t i = 0; i < n; ++i) {
        in[i] = 0.4f * static_cast<float>(std::sin(
                            2.0 * kPi * 1000.0 * static_cast<double>(sampleIdx++) /
                            static_cast<double>(rate)));
      }
      assert(resampler.upsampleTo48k(in.data(), n, up.data()));
      assert(resampler.downsampleFrom48k(up.data(), out.data(), n));
      if (frame >= 3) {
        for (size_t i = 0; i < n; ++i) {
          inEnergy += static_cast<double>(in[i]) * static_cast<double>(in[i]);
          outEnergy += static_cast<double>(out[i]) * static_cast<double>(out[i]);
        }
      }
    }
    const double rmsRatio = std::sqrt(outEnergy / inEnergy);
    assert(rmsRatio > 0.97 && rmsRatio < 1.03);
  }

  // 2) Full HybridNoiseSuppressor pipeline at 8, 16, 24, 32 kHz (float32 + int16, mono + stereo)
  //    plus dynamic mid-call route switching (48k -> 16k -> 24k -> 32k -> 8k -> 48k).
  NoiseSuppressionConfig cfg(24.0, 0.02, std::nullopt);
  auto suppressor = std::make_shared<HybridNoiseSuppressor>(cfg);
  const int64_t token = suppressor->getNativeAudioBridgeHandle();
  int retained = 0;
  const int64_t rawPtr = nitro_webrtc_retain_audio_bridge(token, &retained);
  assert(rawPtr != 0 && retained == 1);
  const auto* bridge = reinterpret_cast<const NitroAudioBridge*>(static_cast<uintptr_t>(rawPtr));

  uint64_t expectedProcessed = 0;
  for (int32_t rate : rates) {
    const size_t n = static_cast<size_t>(rate / 100);

    // Run 4 frames of low-level noise (0.01 normalized -> 327.68 Chromium scale) in stereo:
    // steady-state output must be attenuated (~20.7, well below 35.0).
    for (int f = 0; f < 4; ++f) {
      std::vector<float> ch0(n, 327.68f);
      std::vector<float> ch1(n, -327.68f);
      float* chans[2] = {ch0.data(), ch1.data()};
      const int rc = bridge->process_capture_float_in_place(bridge->context, chans, n, rate, 2);
      assert(rc == 0);
      expectedProcessed += 1;
      if (f == 3) {
        assert(std::abs(ch0[n / 2]) < 35.0f);
        assert(std::abs(ch1[n / 2]) < 35.0f);
      }
    }

    // Run 4 frames of speech-level signal (0.25 normalized -> 8192) in mono:
    // steady-state output must stay near 8192 without clipping or attenuation.
    for (int f = 0; f < 4; ++f) {
      std::vector<float> speech(n, 8192.0f);
      float* chans[1] = {speech.data()};
      const int rc = bridge->process_capture_float_in_place(bridge->context, chans, n, rate, 1);
      assert(rc == 0);
      expectedProcessed += 1;
      if (f == 3) {
        assert(std::abs(speech[n / 2] - 8192.0f) < 5.0f);
      }
    }

    // Int16 path at Bluetooth rate (16 kHz / 8 kHz / 24 kHz / 32 kHz).
    for (int f = 0; f < 4; ++f) {
      std::vector<int16_t> pcm16(n, 328);
      const int rc = bridge->process_capture_in_place(bridge->context, pcm16.data(), n, rate, 1);
      assert(rc == 0);
      expectedProcessed += 1;
      if (f == 3) {
        assert(std::abs(pcm16[n / 2]) < 40);
      }
    }
  }

  // NaN guard on resampled path must fail cleanly and leave buffer untouched.
  std::vector<float> nan16k(160, 500.0f);
  nan16k[42] = std::numeric_limits<float>::quiet_NaN();
  float* nanChans[1] = {nan16k.data()};
  assert(bridge->process_capture_float_in_place(bridge->context, nanChans, 160, 16000, 1) != 0);
  assert(std::abs(nan16k[0] - 500.0f) < 1e-3f);

  // Return cleanly to 48 kHz fast path after Bluetooth rates.
  std::vector<float> back48(480, 327.68f);
  float* backChans[1] = {back48.data()};
  assert(bridge->process_capture_float_in_place(bridge->context, backChans, 480, 48000, 1) == 0);
  assert(std::abs(back48[0]) < 30.0f);
  expectedProcessed += 1;

  const auto stats = suppressor->getStats();
  assert(stats.processedFrames == static_cast<double>(expectedProcessed));
  assert(stats.bypassedFrames == 0.0);
  assert(stats.errorFrames == 1.0);

  suppressor->dispose();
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
      const int32_t cycleRates[] = {48000, 16000, 24000, 32000, 8000};
      std::vector<float> frame(480, 200.0f);
      float* chans[1] = {frame.data()};
      size_t idx = 0;
      while (!stopAudio.load(std::memory_order_relaxed)) {
        const int32_t rate = cycleRates[(idx++ / 8) % 5];
        const size_t n = static_cast<size_t>(rate / 100);
        bridge->process_capture_float_in_place(bridge->context, chans, n, rate, 1);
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
  testResampledBluetoothRatesAndMidCallSwitch();
  testConcurrentAudioThreadAndTeardownRace();
  std::printf("[noise_suppressor_test] ALL PASSED\n");
  return 0;
}
