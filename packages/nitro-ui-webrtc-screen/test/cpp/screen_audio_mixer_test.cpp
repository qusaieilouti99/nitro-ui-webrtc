#include <NitroWebRTCSPI/NitroWebRTCSPI.h>
#include <NitroWebRTCScreenAudio/ScreenAudioMixer.h>

#include <algorithm>
#include <atomic>
#include <cassert>
#include <cmath>
#include <cstdint>
#include <cstdio>
#include <cstring>
#include <limits>
#include <thread>
#include <vector>

namespace {

constexpr float kPi = 3.14159265358979323846f;
constexpr float kChromiumScale = 32768.0f;

// Helper to retain the mixer's registered NitroAudioBridge pointer.
struct RetainedBridge {
  int64_t rawPtr = 0;
  int retained = 0;
  const NitroAudioBridge* bridge = nullptr;

  explicit RetainedBridge(int64_t token) {
    rawPtr = nitro_webrtc_retain_audio_bridge(token, &retained);
    assert(rawPtr != 0 && retained == 1);
    bridge = reinterpret_cast<const NitroAudioBridge*>(static_cast<uintptr_t>(rawPtr));
    assert(bridge->magic == NITRO_AUDIO_BRIDGE_MAGIC);
    assert(bridge->version == NITRO_AUDIO_BRIDGE_VERSION);
    assert(bridge->process_capture_float_in_place != nullptr);
  }

  ~RetainedBridge() {
    if (rawPtr != 0) {
      nitro_webrtc_release_audio_bridge(rawPtr, retained);
    }
  }
};

// Mock noise-suppressor stage at DENOISE (200) that erases mic input by scaling by 0.1x.
// Used to verify MIX (300) executes strictly AFTER DENOISE (200) so shared screen audio is untouched!
struct MockDenoiseStage {
  int callCount = 0;
  NitroAudioBridge bridge{};

  static void retain(void*) {}
  static void release(void*) {}
  static int tryRetain(void*) { return 1; }
  static int processFloat(
      void* ctx,
      float* const* channels,
      size_t frames,
      int32_t,
      int32_t numChannels) {
    auto* self = static_cast<MockDenoiseStage*>(ctx);
    self->callCount += 1;
    for (int32_t c = 0; c < numChannels; ++c) {
      for (size_t f = 0; f < frames; ++f) {
        channels[c][f] *= 0.1f;
      }
    }
    return 0;
  }

  MockDenoiseStage() {
    bridge.magic = NITRO_AUDIO_BRIDGE_MAGIC;
    bridge.struct_size = static_cast<uint32_t>(sizeof(NitroAudioBridge));
    bridge.version = NITRO_AUDIO_BRIDGE_VERSION;
    bridge.context = this;
    bridge.retain = &MockDenoiseStage::retain;
    bridge.release = &MockDenoiseStage::release;
    bridge.try_retain = &MockDenoiseStage::tryRetain;
    bridge.process_capture_float_in_place = &MockDenoiseStage::processFloat;
  }
};

void test48kMixingGainMuteAndStageOrder() {
  NitroScreenAudioMixer* mixer = nitro_screen_audio_mixer_create(1.0f);
  assert(mixer != nullptr);
  assert(std::abs(nitro_screen_audio_mixer_get_gain(mixer) - 1.0f) < 1e-6f);
  assert(nitro_screen_audio_mixer_is_muted(mixer) == 0);

  // Gain clamping & NaN guard.
  nitro_screen_audio_mixer_set_gain(mixer, 5.0f);
  assert(std::abs(nitro_screen_audio_mixer_get_gain(mixer) - 2.0f) < 1e-6f);
  nitro_screen_audio_mixer_set_gain(mixer, -1.0f);
  assert(std::abs(nitro_screen_audio_mixer_get_gain(mixer) - 0.0f) < 1e-6f);
  nitro_screen_audio_mixer_set_gain(mixer, std::numeric_limits<float>::quiet_NaN());
  assert(std::abs(nitro_screen_audio_mixer_get_gain(mixer) - 1.0f) < 1e-6f);

  const int64_t token = nitro_screen_audio_mixer_register_bridge(mixer);
  assert(token != 0);
  // Idempotent registration returns the exact same token.
  assert(nitro_screen_audio_mixer_register_bridge(mixer) == token);

  {
    RetainedBridge rb(token);

    // 1) 48 kHz stereo interleaved push: L = 0.25, R = 0.75 -> mono average = 0.50.
    std::vector<float> stereo(480 * 2);
    for (size_t i = 0; i < 480; ++i) {
      stereo[i * 2] = 0.25f;
      stereo[i * 2 + 1] = 0.75f;
    }
    nitro_screen_audio_mixer_push_pcm_f32(mixer, stereo.data(), 480, 48000, 2, 0);
    assert(nitro_screen_audio_mixer_queued_samples(mixer) == 480u);

    // Mix with gain 0.5 into 2-channel mic buffer containing 1000.0f and -1000.0f.
    nitro_screen_audio_mixer_set_gain(mixer, 0.5f);
    std::vector<float> ch0(480, 1000.0f);
    std::vector<float> ch1(480, -1000.0f);
    float* chans[2] = {ch0.data(), ch1.data()};
    int rc = rb.bridge->process_capture_float_in_place(rb.bridge->context, chans, 480, 48000, 2);
    assert(rc == 0);

    // Expected screen contribution = 0.5 * 0.5 * 32768 = 8192.0f.
    const float expected0 = 1000.0f + 8192.0f;
    const float expected1 = -1000.0f + 8192.0f;
    for (size_t i = 0; i < 480; ++i) {
      assert(std::abs(ch0[i] - expected0) < 1.0f);
      assert(std::abs(ch1[i] - expected1) < 1.0f);
    }
    assert(nitro_screen_audio_mixer_queued_samples(mixer) == 0u);

    // 2) Muting leaves mic untouched AND drains queued screen audio so unmuting doesn't replay stale data.
    std::vector<float> loud(480, 0.5f);
    nitro_screen_audio_mixer_push_pcm_f32(mixer, loud.data(), 480, 48000, 1, 0);
    nitro_screen_audio_mixer_set_muted(mixer, 1);
    assert(nitro_screen_audio_mixer_is_muted(mixer) == 1);

    std::vector<float> mic(480, 500.0f);
    float* monoChans[1] = {mic.data()};
    rc = rb.bridge->process_capture_float_in_place(rb.bridge->context, monoChans, 480, 48000, 1);
    assert(rc == 0);
    for (float v : mic) {
      assert(std::abs(v - 500.0f) < 1e-4f);
    }

    // Unmute with no new audio pushed -> buffer was drained, so mic stays untouched.
    nitro_screen_audio_mixer_set_muted(mixer, 0);
    std::fill(mic.begin(), mic.end(), 500.0f);
    rc = rb.bridge->process_capture_float_in_place(rb.bridge->context, monoChans, 480, 48000, 1);
    assert(rc == 0);
    for (float v : mic) {
      assert(std::abs(v - 500.0f) < 1e-4f);
    }
  }

  // 3) Multi-stage composite ordering: DENOISE (200) runs BEFORE MIX (300).
  MockDenoiseStage denoise;
  const int64_t denoiseToken = nitro_webrtc_register_audio_bridge(
      static_cast<int64_t>(reinterpret_cast<uintptr_t>(&denoise.bridge)));
  assert(denoiseToken != 0);
  assert(nitro_webrtc_attach_audio_stage("test.denoise", NITRO_AUDIO_STAGE_DENOISE, denoiseToken) == 1);
  assert(nitro_webrtc_attach_audio_stage("com.nitroui.screen.audio", NITRO_AUDIO_STAGE_MIX, token) == 1);

  nitro_screen_audio_mixer_set_gain(mixer, 1.0f);
  std::vector<float> screenTone(480, 0.25f); // +8192.0f
  nitro_screen_audio_mixer_push_pcm_f32(mixer, screenTone.data(), 480, 48000, 1, 0);

  const int64_t compositePtr = nitro_webrtc_get_composite_audio_bridge_ptr();
  assert(compositePtr != 0);
  const auto* composite =
      reinterpret_cast<const NitroAudioBridge*>(static_cast<uintptr_t>(compositePtr));

  std::vector<float> micBuf(480, 2000.0f);
  float* micPtrs[1] = {micBuf.data()};
  assert(composite->process_capture_float_in_place(composite->context, micPtrs, 480, 48000, 1) == 0);
  assert(denoise.callCount == 1);
  // Mic (2000) is attenuated by DENOISE -> 200, then MIX adds full 8192 -> 8392 (NOT 0.1 * (2000 + 8192) = 1019.2).
  for (size_t i = 0; i < 480; ++i) {
    assert(std::abs(micBuf[i] - 8392.0f) < 1.5f);
  }

  nitro_webrtc_detach_audio_stage("com.nitroui.screen.audio");
  nitro_webrtc_detach_audio_stage("test.denoise");
  nitro_webrtc_unregister_audio_bridge(denoiseToken);
  nitro_screen_audio_mixer_destroy(mixer);
  assert(nitro_webrtc_resolve_audio_bridge(token) == 0);
}

void test44100To48000And48000To16000Resampling() {
  NitroScreenAudioMixer* mixer = nitro_screen_audio_mixer_create(1.0f);
  const int64_t token = nitro_screen_audio_mixer_register_bridge(mixer);
  RetainedBridge rb(token);

  // 1) Push 100 ms (10 x 441 frames) of a 1000 Hz sine wave at 44100 Hz.
  constexpr double kFreqHz = 1000.0;
  constexpr int kChunks = 10;
  constexpr size_t kChunkFrames441 = 441;
  size_t sampleIdx = 0;
  std::vector<float> out48k;
  out48k.reserve(4800);

  for (int c = 0; c < kChunks; ++c) {
    std::vector<float> in441(kChunkFrames441);
    for (size_t i = 0; i < kChunkFrames441; ++i, ++sampleIdx) {
      in441[i] = 0.5f * std::sin(2.0f * kPi * static_cast<float>(kFreqHz * sampleIdx / 44100.0));
    }
    nitro_screen_audio_mixer_push_pcm_f32(mixer, in441.data(), kChunkFrames441, 44100, 1, 0);

    // Pull 480 samples (10 ms at 48 kHz).
    std::vector<float> frame(480, 0.0f);
    float* ptrs[1] = {frame.data()};
    assert(rb.bridge->process_capture_float_in_place(rb.bridge->context, ptrs, 480, 48000, 1) == 0);
    for (float v : frame) {
      assert(std::isfinite(v));
      out48k.push_back(v / kChromiumScale);
    }
  }

  // Verify amplitude, zero NaNs, and accurate 1000 Hz zero-crossing rate over the interior 80 ms.
  float peak = 0.0f;
  int risingZeroCrossings = 0;
  for (size_t i = 480; i < 4800 - 480; ++i) {
    peak = std::max(peak, std::abs(out48k[i]));
    if (out48k[i - 1] <= 0.0f && out48k[i] > 0.0f) {
      risingZeroCrossings += 1;
    }
  }
  assert(peak > 0.45f && peak < 0.52f);
  // 80 ms of 1000 Hz sine = 80 cycles (+/- 1 cycle boundary tolerance).
  assert(risingZeroCrossings >= 79 && risingZeroCrossings <= 81);

  // 2) Reset and test dynamic 48 kHz -> 16 kHz output resampling (Bluetooth HFP).
  nitro_screen_audio_mixer_reset(mixer);
  assert(nitro_screen_audio_mixer_queued_samples(mixer) == 0u);

  std::vector<float> out16k;
  out16k.reserve(1600);
  size_t s48 = 0;
  for (int c = 0; c < 10; ++c) {
    std::vector<float> in48(480);
    for (size_t i = 0; i < 480; ++i, ++s48) {
      in48[i] = 0.5f * std::sin(2.0f * kPi * static_cast<float>(500.0 * s48 / 48000.0));
    }
    nitro_screen_audio_mixer_push_pcm_f32(mixer, in48.data(), 480, 48000, 1, 0);

    std::vector<float> frame16(160, 0.0f);
    float* ptrs[1] = {frame16.data()};
    assert(rb.bridge->process_capture_float_in_place(rb.bridge->context, ptrs, 160, 16000, 1) == 0);
    for (float v : frame16) {
      assert(std::isfinite(v));
      out16k.push_back(v / kChromiumScale);
    }
  }

  float peak16 = 0.0f;
  int crossings16 = 0;
  for (size_t i = 160; i < 1600 - 160; ++i) {
    peak16 = std::max(peak16, std::abs(out16k[i]));
    if (out16k[i - 1] <= 0.0f && out16k[i] > 0.0f) {
      crossings16 += 1;
    }
  }
  assert(peak16 > 0.45f && peak16 < 0.52f);
  // 80 ms of 500 Hz sine = 40 cycles (+/- 1).
  assert(crossings16 >= 39 && crossings16 <= 41);

  nitro_screen_audio_mixer_destroy(mixer);
}

void testBigEndianReplayKitAndPlanarInputs() {
  NitroScreenAudioMixer* mixer = nitro_screen_audio_mixer_create(1.0f);
  const int64_t token = nitro_screen_audio_mixer_register_bridge(mixer);
  RetainedBridge rb(token);

  // 1) Big-endian interleaved Int16 (standard iOS ReplayKit .audioApp format).
  // L = +16384 (0x4000 -> BE bytes 0x40, 0x00), R = +8192 (0x2000 -> BE bytes 0x20, 0x00).
  // Mono average = +12288.
  std::vector<uint8_t> beInterleaved(480 * 2 * 2);
  for (size_t i = 0; i < 480; ++i) {
    beInterleaved[i * 4 + 0] = 0x40;
    beInterleaved[i * 4 + 1] = 0x00;
    beInterleaved[i * 4 + 2] = 0x20;
    beInterleaved[i * 4 + 3] = 0x00;
  }
  nitro_screen_audio_mixer_push_pcm_i16(
      mixer,
      reinterpret_cast<const int16_t*>(beInterleaved.data()),
      480,
      48000,
      2,
      0 /* interleaved */,
      1 /* big-endian */);

  std::vector<float> out(480, 0.0f);
  float* ptrs[1] = {out.data()};
  assert(rb.bridge->process_capture_float_in_place(rb.bridge->context, ptrs, 480, 48000, 1) == 0);
  for (size_t i = 0; i < 480; ++i) {
    assert(std::abs(out[i] - 12288.0f) < 1.0f);
  }

  // 2) Big-endian separate planar Int16 pointers (negative value -16384 = 0xC000).
  std::vector<uint8_t> beCh0(480 * 2);
  std::vector<uint8_t> beCh1(480 * 2);
  for (size_t i = 0; i < 480; ++i) {
    beCh0[i * 2 + 0] = 0xC0;
    beCh0[i * 2 + 1] = 0x00; // -16384
    beCh1[i * 2 + 0] = 0xE0;
    beCh1[i * 2 + 1] = 0x00; // -8192
  }
  const int16_t* planarI16[2] = {
      reinterpret_cast<const int16_t*>(beCh0.data()),
      reinterpret_cast<const int16_t*>(beCh1.data()),
  };
  nitro_screen_audio_mixer_push_pcm_i16_planar(mixer, planarI16, 480, 48000, 2, 1);

  std::fill(out.begin(), out.end(), 0.0f);
  assert(rb.bridge->process_capture_float_in_place(rb.bridge->context, ptrs, 480, 48000, 1) == 0);
  for (size_t i = 0; i < 480; ++i) {
    assert(std::abs(out[i] - (-12288.0f)) < 1.0f);
  }

  // 3) Non-interleaved contiguous planar Float32: [L0..L479, R0..R479].
  std::vector<float> planarF32(480 * 2);
  for (size_t i = 0; i < 480; ++i) {
    planarF32[i] = 0.2f;
    planarF32[480 + i] = 0.6f; // avg = 0.4 -> 13107.2
  }
  nitro_screen_audio_mixer_push_pcm_f32(mixer, planarF32.data(), 480, 48000, 2, 1);

  std::fill(out.begin(), out.end(), 0.0f);
  assert(rb.bridge->process_capture_float_in_place(rb.bridge->context, ptrs, 480, 48000, 1) == 0);
  for (size_t i = 0; i < 480; ++i) {
    assert(std::abs(out[i] - (0.4f * kChromiumScale)) < 1.0f);
  }

  // 4) Non-interleaved separate-pointer planar Float32.
  std::vector<float> fCh0(480, -0.5f);
  std::vector<float> fCh1(480, 0.1f); // avg = -0.2 -> -6553.6
  const float* planarF32Ptrs[2] = {fCh0.data(), fCh1.data()};
  nitro_screen_audio_mixer_push_pcm_f32_planar(mixer, planarF32Ptrs, 480, 48000, 2);

  std::fill(out.begin(), out.end(), 0.0f);
  assert(rb.bridge->process_capture_float_in_place(rb.bridge->context, ptrs, 480, 48000, 1) == 0);
  for (size_t i = 0; i < 480; ++i) {
    assert(std::abs(out[i] - (-0.2f * kChromiumScale)) < 1.0f);
  }

  nitro_screen_audio_mixer_destroy(mixer);
}

void testSoftClippingAndHeadroom() {
  NitroScreenAudioMixer* mixer = nitro_screen_audio_mixer_create(2.0f);
  const int64_t token = nitro_screen_audio_mixer_register_bridge(mixer);
  RetainedBridge rb(token);

  // Push full-scale positive and negative screen audio with 2.0x gain on top of loud mic audio.
  std::vector<float> screen(480);
  std::vector<float> mic(480);
  for (size_t i = 0; i < 480; ++i) {
    if (i < 160) {
      // Below knee (0.5 + 0.25 = 0.75 < 0.9): must remain bit-exact linear sum.
      screen[i] = 0.125f; // * 2.0 = 0.25
      mic[i] = 0.5f * kChromiumScale;
    } else if (i < 320) {
      // Extreme positive overload (1.0 mic + 2.0 screen = 3.0x full scale): smooth soft clip < 32767.
      screen[i] = 1.0f;
      mic[i] = kChromiumScale;
    } else {
      // Extreme negative overload (-1.0 mic - 2.0 screen = -3.0x full scale): smooth soft clip > -32768.
      screen[i] = -1.0f;
      mic[i] = -kChromiumScale;
    }
  }
  nitro_screen_audio_mixer_push_pcm_f32(mixer, screen.data(), 480, 48000, 1, 0);

  float* ptrs[1] = {mic.data()};
  assert(rb.bridge->process_capture_float_in_place(rb.bridge->context, ptrs, 480, 48000, 1) == 0);

  for (size_t i = 0; i < 160; ++i) {
    assert(std::abs(mic[i] - (0.75f * kChromiumScale)) < 1e-2f);
  }
  for (size_t i = 160; i < 320; ++i) {
    assert(std::isfinite(mic[i]));
    assert(mic[i] > 0.9f * kChromiumScale);
    assert(mic[i] <= 32767.0f);
  }
  for (size_t i = 320; i < 480; ++i) {
    assert(std::isfinite(mic[i]));
    assert(mic[i] < -0.9f * kChromiumScale);
    assert(mic[i] >= -32768.0f);
  }

  nitro_screen_audio_mixer_destroy(mixer);
}

void testOverflowDropOldestBounding() {
  NitroScreenAudioMixer* mixer = nitro_screen_audio_mixer_create(1.0f);
  const int64_t token = nitro_screen_audio_mixer_register_bridge(mixer);
  RetainedBridge rb(token);

  // Push 2 seconds (200 x 480 samples) of monotonically increasing tagged chunks while consumer is paused.
  for (int chunk = 0; chunk < 200; ++chunk) {
    const float tag = static_cast<float>(chunk) / 250.0f; // 0.0 .. 0.796 (< 0.9 knee)
    std::vector<float> buf(480, tag);
    nitro_screen_audio_mixer_push_pcm_f32(mixer, buf.data(), 480, 48000, 1, 0);
  }

  // Latency must stay strictly bounded to <= 120 ms (5760 samples @ 48 kHz).
  const size_t queued = nitro_screen_audio_mixer_queued_samples(mixer);
  assert(queued > 0u && queued <= 5760u);

  // First popped frame must come from the RECENT end (chunk >= 180), proving OLDEST samples were dropped.
  std::vector<float> out(480, 0.0f);
  float* ptrs[1] = {out.data()};
  assert(rb.bridge->process_capture_float_in_place(rb.bridge->context, ptrs, 480, 48000, 1) == 0);
  const float observedTag = out[0] / kChromiumScale;
  assert(observedTag >= (180.0f / 250.0f));

  nitro_screen_audio_mixer_destroy(mixer);
}

void testPrimingAndUnderrunSmoothFade() {
  NitroScreenAudioMixer* mixer = nitro_screen_audio_mixer_create(1.0f);
  const int64_t token = nitro_screen_audio_mixer_register_bridge(mixer);
  RetainedBridge rb(token);

  // 1) Initial priming: pushing < 480 samples holds in priming without draining or emitting.
  std::vector<float> halfChunk(240, 0.5f);
  nitro_screen_audio_mixer_push_pcm_f32(mixer, halfChunk.data(), 240, 48000, 1, 0);
  assert(nitro_screen_audio_mixer_queued_samples(mixer) == 240u);

  std::vector<float> out(480, 0.0f);
  float* ptrs[1] = {out.data()};
  assert(rb.bridge->process_capture_float_in_place(rb.bridge->context, ptrs, 480, 48000, 1) == 0);
  for (float v : out) {
    assert(std::abs(v) < 1e-4f);
  }
  assert(nitro_screen_audio_mixer_queued_samples(mixer) == 240u);

  // Pushing 240 more reaches 480 samples -> exits priming and emits full 480-sample block.
  nitro_screen_audio_mixer_push_pcm_f32(mixer, halfChunk.data(), 240, 48000, 1, 0);
  assert(nitro_screen_audio_mixer_queued_samples(mixer) == 480u);
  assert(rb.bridge->process_capture_float_in_place(rb.bridge->context, ptrs, 480, 48000, 1) == 0);
  for (size_t i = 0; i < 480; ++i) {
    assert(std::abs(out[i] - 16384.0f) < 1.0f);
  }

  // 2) Mid-block underrun at 48 kHz: push 120 samples while active, pull 480 frames ->
  //    frames 0..119 emit 16384, frames 120..135 smoothly fade down to 0, frames 136..479 are 0.
  std::vector<float> partial(120, 0.5f);
  nitro_screen_audio_mixer_push_pcm_f32(mixer, partial.data(), 120, 48000, 1, 0);
  std::fill(out.begin(), out.end(), 0.0f);
  assert(rb.bridge->process_capture_float_in_place(rb.bridge->context, ptrs, 480, 48000, 1) == 0);

  for (size_t i = 0; i < 120; ++i) {
    assert(std::abs(out[i] - 16384.0f) < 1.0f);
  }
  // Smooth monotonic ramp with bounded per-sample step (no hard 16384 -> 0 click!).
  float prev = out[119];
  for (size_t i = 120; i < 136; ++i) {
    assert(out[i] > 0.0f && out[i] < prev);
    assert((prev - out[i]) <= (16384.0f / 16.0f) + 1.0f);
    prev = out[i];
  }
  assert(prev <= (16384.0f / 16.0f) + 1.0f);
  for (size_t i = 136; i < 480; ++i) {
    assert(std::abs(out[i]) < 1e-4f);
  }

  // 3) After underrun, priming is re-armed: < 480 samples must buffer silently until >= 480.
  std::vector<float> small(200, 0.5f);
  nitro_screen_audio_mixer_push_pcm_f32(mixer, small.data(), 200, 48000, 1, 0);
  std::fill(out.begin(), out.end(), 0.0f);
  assert(rb.bridge->process_capture_float_in_place(rb.bridge->context, ptrs, 480, 48000, 1) == 0);
  for (float v : out) {
    assert(std::abs(v) < 1e-4f);
  }
  assert(nitro_screen_audio_mixer_queued_samples(mixer) == 200u);

  std::vector<float> rest(280, 0.5f);
  nitro_screen_audio_mixer_push_pcm_f32(mixer, rest.data(), 280, 48000, 1, 0);
  assert(rb.bridge->process_capture_float_in_place(rb.bridge->context, ptrs, 480, 48000, 1) == 0);
  for (size_t i = 0; i < 480; ++i) {
    assert(std::abs(out[i] - 16384.0f) < 1.0f);
  }

  // 4) Reset clears last_out_sample & re-arms priming; resampled 16 kHz underrun also fades smoothly.
  nitro_screen_audio_mixer_reset(mixer);
  std::vector<float> resampTone(600, -0.5f); // 480 for block 1 (160 @ 16k consumes ~479) + ~121 for block 2
  nitro_screen_audio_mixer_push_pcm_f32(mixer, resampTone.data(), 600, 48000, 1, 0);

  std::vector<float> out16(160, 0.0f);
  float* ptrs16[1] = {out16.data()};
  assert(rb.bridge->process_capture_float_in_place(rb.bridge->context, ptrs16, 160, 16000, 1) == 0);
  for (size_t i = 0; i < 160; ++i) {
    assert(std::abs(out16[i] - (-16384.0f)) < 1.5f);
  }

  // Second 16 kHz block underruns mid-block and must smoothly ramp from -16384 toward 0 without clicks.
  std::fill(out16.begin(), out16.end(), 0.0f);
  assert(rb.bridge->process_capture_float_in_place(rb.bridge->context, ptrs16, 160, 16000, 1) == 0);
  size_t fadeStart = 0;
  while (fadeStart < 160 && std::abs(out16[fadeStart] - (-16384.0f)) < 1.5f) {
    ++fadeStart;
  }
  assert(fadeStart >= 35 && fadeStart <= 45);
  float prev16 = out16[fadeStart - 1];
  for (size_t i = fadeStart; i < fadeStart + 16; ++i) {
    assert(out16[i] < 0.0f && out16[i] > prev16);
    assert((out16[i] - prev16) <= (16384.0f / 16.0f) + 1.5f);
    prev16 = out16[i];
  }
  assert(std::abs(out16[fadeStart + 16]) < 1e-4f);

  nitro_screen_audio_mixer_destroy(mixer);
}

void testConcurrentProducerConsumerAndDestroyStress() {
  for (int iter = 0; iter < 64; ++iter) {
    NitroScreenAudioMixer* mixer = nitro_screen_audio_mixer_create(1.0f);
    assert(mixer != nullptr);
    const int64_t token = nitro_screen_audio_mixer_register_bridge(mixer);
    assert(token != 0);

    int retained = 0;
    const int64_t rawPtr = nitro_webrtc_retain_audio_bridge(token, &retained);
    assert(rawPtr != 0 && retained == 1);
    const auto* bridge =
        reinterpret_cast<const NitroAudioBridge*>(static_cast<uintptr_t>(rawPtr));

    std::atomic<bool> stopProducer{false};
    std::atomic<bool> stopConsumer{false};

    // Producer thread simulating ReplayKit / Android AudioRecord pushing varied rates & formats.
    std::thread producer([&]() {
      std::vector<int16_t> pcm16(960, 4000);
      std::vector<float> pcmF32(882, 0.25f);
      int step = 0;
      while (!stopProducer.load(std::memory_order_relaxed)) {
        if ((step % 3) == 0) {
          nitro_screen_audio_mixer_push_pcm_i16(mixer, pcm16.data(), 480, 48000, 2, 0, (step & 1));
        } else {
          nitro_screen_audio_mixer_push_pcm_f32(mixer, pcmF32.data(), 441, 44100, 2, (step & 1));
        }
        if ((step % 17) == 0) {
          nitro_screen_audio_mixer_set_gain(mixer, (step % 2 == 0) ? 0.75f : 1.25f);
          nitro_screen_audio_mixer_set_muted(mixer, (step % 5 == 0) ? 1 : 0);
        }
        if ((step % 29) == 0) {
          nitro_screen_audio_mixer_reset(mixer);
        }
        ++step;
      }
    });

    // Consumer thread simulating Chromium's real-time audio capture thread.
    std::thread consumer([&]() {
      std::vector<float> ch0(480, 100.0f);
      std::vector<float> ch1(480, -100.0f);
      float* chans[2] = {ch0.data(), ch1.data()};
      int step = 0;
      while (!stopConsumer.load(std::memory_order_relaxed)) {
        const int32_t rate = (step % 4 == 0) ? 16000 : 48000;
        const size_t frames = (rate == 16000) ? 160u : 480u;
        std::fill(ch0.begin(), ch0.begin() + static_cast<ptrdiff_t>(frames), 100.0f);
        std::fill(ch1.begin(), ch1.begin() + static_cast<ptrdiff_t>(frames), -100.0f);
        const int rc =
            bridge->process_capture_float_in_place(bridge->context, chans, frames, rate, 2);
        assert(rc == 0);
        for (size_t i = 0; i < frames; ++i) {
          assert(std::isfinite(ch0[i]) && ch0[i] >= -32768.0f && ch0[i] <= 32767.0f);
          assert(std::isfinite(ch1[i]) && ch1[i] >= -32768.0f && ch1[i] <= 32767.0f);
        }
        ++step;
      }
    });

    std::this_thread::sleep_for(std::chrono::milliseconds(10));
    stopProducer.store(true, std::memory_order_relaxed);
    producer.join();

    // Destroy mixer WHILE consumer is still actively calling process_capture_float_in_place!
    nitro_screen_audio_mixer_destroy(mixer);
    assert(nitro_webrtc_resolve_audio_bridge(token) == 0);

    std::this_thread::sleep_for(std::chrono::milliseconds(3));
    stopConsumer.store(true, std::memory_order_relaxed);
    consumer.join();

    // Dropping the last retained Chromium reference frees the mixer cleanly with zero leaks/UAF.
    nitro_webrtc_release_audio_bridge(rawPtr, retained);
  }
}

} // namespace

int main() {
  test48kMixingGainMuteAndStageOrder();
  test44100To48000And48000To16000Resampling();
  testBigEndianReplayKitAndPlanarInputs();
  testSoftClippingAndHeadroom();
  testOverflowDropOldestBounding();
  testPrimingAndUnderrunSmoothFade();
  testConcurrentProducerConsumerAndDestroyStress();
  std::printf("[screen_audio_mixer_test] ALL PASSED\n");
  return 0;
}
