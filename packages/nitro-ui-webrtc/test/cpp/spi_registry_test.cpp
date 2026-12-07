#include <NitroWebRTCSPI/NitroWebRTCSPI.h>

#include <atomic>
#include <cassert>
#include <cmath>
#include <cstdint>
#include <cstdio>
#include <cstring>
#include <limits>
#include <mutex>
#include <string>
#include <thread>
#include <vector>

namespace {

struct DummyAudioBridgeContext {
  std::atomic<int> refs{1};
  std::atomic<bool> allowRetain{true};
  std::atomic<int> releaseCount{0};
  int64_t token = 0;
  NitroAudioBridge bridge{};

  static void retain(void* ctx) {
    static_cast<DummyAudioBridgeContext*>(ctx)->refs.fetch_add(1, std::memory_order_relaxed);
  }

  static int tryRetain(void* ctx) {
    auto* self = static_cast<DummyAudioBridgeContext*>(ctx);
    if (!self->allowRetain.load(std::memory_order_acquire)) {
      return 0;
    }
    int current = self->refs.load(std::memory_order_relaxed);
    while (current > 0) {
      if (self->refs.compare_exchange_weak(
              current, current + 1, std::memory_order_acq_rel, std::memory_order_relaxed)) {
        return 1;
      }
    }
    return 0;
  }

  static void release(void* ctx) {
    auto* self = static_cast<DummyAudioBridgeContext*>(ctx);
    self->releaseCount.fetch_add(1, std::memory_order_relaxed);
    // Verify releasing outside the registry mutex does not deadlock when unregistering.
    if (self->refs.fetch_sub(1, std::memory_order_acq_rel) == 1) {
      nitro_webrtc_unregister_audio_bridge(self->token);
    }
  }
};

struct StageAudioContext {
  std::atomic<int> refs{1};
  std::atomic<int> floatCalls{0};
  std::atomic<int> int16Calls{0};
  std::atomic<int> captureTapCalls{0};
  std::atomic<int> playoutTapCalls{0};
  std::atomic<int> releaseCount{0};
  int64_t token = 0;
  std::string label;
  float multiply = 1.0f;
  float add = 0.0f;
  int16_t int16Add = 0;
  int returnCode = 0;
  bool reenterDetachOnLastRelease = false;
  bool deleteOnLastRelease = false;
  std::atomic<int>* liveCounter = nullptr;
  std::mutex* logMutex = nullptr;
  std::vector<std::string>* log = nullptr;
  std::atomic<float> lastCaptureTapSample{0.0f};
  std::atomic<float> lastPlayoutTapSample{0.0f};
  std::atomic<int64_t> lastCaptureTapTimestampNs{0};
  std::atomic<int64_t> lastPlayoutTapTimestampNs{0};
  NitroAudioBridge bridge{};

  static void retain(void* ctx) {
    static_cast<StageAudioContext*>(ctx)->refs.fetch_add(1, std::memory_order_relaxed);
  }

  static int tryRetain(void* ctx) {
    auto* self = static_cast<StageAudioContext*>(ctx);
    int current = self->refs.load(std::memory_order_relaxed);
    while (current > 0) {
      if (self->refs.compare_exchange_weak(
              current, current + 1, std::memory_order_acq_rel, std::memory_order_relaxed)) {
        return 1;
      }
    }
    return 0;
  }

  static void release(void* ctx) {
    auto* self = static_cast<StageAudioContext*>(ctx);
    self->releaseCount.fetch_add(1, std::memory_order_relaxed);
    if (self->refs.fetch_sub(1, std::memory_order_acq_rel) == 1) {
      nitro_webrtc_unregister_audio_bridge(self->token);
      if (self->reenterDetachOnLastRelease) {
        // Re-enter g_audio_chain_mutex inside release() to prove release runs outside all locks.
        nitro_webrtc_detach_audio_stage("__reentrant_probe__");
      }
      if (self->liveCounter != nullptr) {
        self->liveCounter->fetch_sub(1, std::memory_order_acq_rel);
      }
      if (self->deleteOnLastRelease) {
        delete self;
      }
    }
  }

  static int processFloat(
      void* ctx,
      float* const* channels,
      size_t frames,
      int32_t sampleRate,
      int32_t numChannels) {
    (void)sampleRate;
    auto* self = static_cast<StageAudioContext*>(ctx);
    self->floatCalls.fetch_add(1, std::memory_order_relaxed);
    if (self->log != nullptr && self->logMutex != nullptr) {
      std::lock_guard<std::mutex> guard(*self->logMutex);
      self->log->push_back("float:" + self->label);
    }
    if (self->returnCode != 0) {
      return self->returnCode;
    }
    for (int32_t c = 0; c < numChannels; ++c) {
      for (size_t f = 0; f < frames; ++f) {
        channels[c][f] = channels[c][f] * self->multiply + self->add;
      }
    }
    return 0;
  }

  static int processInt16(
      void* ctx,
      int16_t* samples,
      size_t frames,
      int32_t sampleRate,
      int32_t numChannels) {
    (void)sampleRate;
    auto* self = static_cast<StageAudioContext*>(ctx);
    self->int16Calls.fetch_add(1, std::memory_order_relaxed);
    if (self->log != nullptr && self->logMutex != nullptr) {
      std::lock_guard<std::mutex> guard(*self->logMutex);
      self->log->push_back("int16:" + self->label);
    }
    if (self->returnCode != 0) {
      return self->returnCode;
    }
    const size_t total = frames * static_cast<size_t>(numChannels);
    for (size_t i = 0; i < total; ++i) {
      const int32_t updated = static_cast<int32_t>(samples[i]) + static_cast<int32_t>(self->int16Add);
      if (updated > 32767) {
        samples[i] = 32767;
      } else if (updated < -32768) {
        samples[i] = -32768;
      } else {
        samples[i] = static_cast<int16_t>(updated);
      }
    }
    return 0;
  }

  static void onCaptureTap(
      void* ctx,
      const float* const* channels,
      size_t frames,
      int32_t sampleRate,
      int32_t numChannels,
      int64_t timestampNs) {
    (void)sampleRate;
    auto* self = static_cast<StageAudioContext*>(ctx);
    self->captureTapCalls.fetch_add(1, std::memory_order_relaxed);
    if (frames > 0 && numChannels > 0 && channels != nullptr && channels[0] != nullptr) {
      self->lastCaptureTapSample.store(channels[0][0], std::memory_order_relaxed);
    }
    self->lastCaptureTapTimestampNs.store(timestampNs, std::memory_order_relaxed);
    if (self->log != nullptr && self->logMutex != nullptr) {
      std::lock_guard<std::mutex> guard(*self->logMutex);
      self->log->push_back("capture_tap:" + self->label);
    }
  }

  static void onPlayoutTap(
      void* ctx,
      const float* const* channels,
      size_t frames,
      int32_t sampleRate,
      int32_t numChannels,
      int64_t timestampNs) {
    (void)sampleRate;
    auto* self = static_cast<StageAudioContext*>(ctx);
    self->playoutTapCalls.fetch_add(1, std::memory_order_relaxed);
    if (frames > 0 && numChannels > 0 && channels != nullptr && channels[0] != nullptr) {
      self->lastPlayoutTapSample.store(channels[0][0], std::memory_order_relaxed);
    }
    self->lastPlayoutTapTimestampNs.store(timestampNs, std::memory_order_relaxed);
    if (self->log != nullptr && self->logMutex != nullptr) {
      std::lock_guard<std::mutex> guard(*self->logMutex);
      self->log->push_back("playout_tap:" + self->label);
    }
  }

  void initBridge(bool enableFloat, bool enableInt16, bool enableCaptureTap, bool enablePlayoutTap) {
    bridge = NitroAudioBridge{};
    bridge.magic = NITRO_AUDIO_BRIDGE_MAGIC;
    bridge.struct_size = sizeof(NitroAudioBridge);
    bridge.version = NITRO_AUDIO_BRIDGE_VERSION;
    bridge.context = this;
    bridge.retain = &StageAudioContext::retain;
    bridge.release = &StageAudioContext::release;
    bridge.try_retain = &StageAudioContext::tryRetain;
    bridge.process_capture_float_in_place = enableFloat ? &StageAudioContext::processFloat : nullptr;
    bridge.process_capture_in_place = enableInt16 ? &StageAudioContext::processInt16 : nullptr;
    bridge.on_capture_tap = enableCaptureTap ? &StageAudioContext::onCaptureTap : nullptr;
    bridge.on_playout_tap = enablePlayoutTap ? &StageAudioContext::onPlayoutTap : nullptr;
    token = nitro_webrtc_register_audio_bridge(reinterpret_cast<int64_t>(&bridge));
    assert(token != 0);
  }
};

void testDisjointTokenSpacesAndAudioRegistry() {
  assert(nitro_webrtc_spi_version() == NITRO_WEBRTC_SPI_VERSION);

  DummyAudioBridgeContext ctx;
  ctx.bridge.magic = NITRO_AUDIO_BRIDGE_MAGIC;
  ctx.bridge.struct_size = sizeof(NitroAudioBridge);
  ctx.bridge.version = NITRO_AUDIO_BRIDGE_VERSION;
  ctx.bridge.context = &ctx;
  ctx.bridge.retain = &DummyAudioBridgeContext::retain;
  ctx.bridge.release = &DummyAudioBridgeContext::release;
  ctx.bridge.try_retain = &DummyAudioBridgeContext::tryRetain;

  const int64_t rawPtr = reinterpret_cast<int64_t>(&ctx.bridge);
  const int64_t audioToken = nitro_webrtc_register_audio_bridge(rawPtr);
  ctx.token = audioToken;
  assert(audioToken >= 0x30000001LL && audioToken <= 0x3FFFFFFFLL);
  assert(nitro_webrtc_resolve_audio_bridge(audioToken) == rawPtr);

  // Audio tokens must NEVER resolve as cryptor or transformer tokens.
  assert(nitro_webrtc_resolve_frame_cryptor_bridge(audioToken) == 0);
  assert(nitro_webrtc_resolve_frame_transformer_bridge(audioToken) == 0);
  int retained = 0;
  assert(nitro_webrtc_retain_frame_cryptor_bridge(audioToken, &retained) == 0);
  assert(retained == 0);
  assert(nitro_webrtc_retain_frame_transformer_bridge(audioToken, &retained) == 0);
  assert(retained == 0);

  // Valid retain + release lifecycle via try_retain.
  const int64_t retainedPtr = nitro_webrtc_retain_audio_bridge(audioToken, &retained);
  assert(retainedPtr == rawPtr);
  assert(retained == 1);
  assert(ctx.refs.load() == 2);

  nitro_webrtc_release_audio_bridge(retainedPtr, retained);
  assert(ctx.refs.load() == 1);
  assert(ctx.releaseCount.load() == 1);

  // When try_retain refuses (tearing down), retain must fail closed.
  ctx.allowRetain.store(false, std::memory_order_release);
  retained = 1;
  assert(nitro_webrtc_retain_audio_bridge(audioToken, &retained) == 0);
  assert(retained == 0);
  ctx.allowRetain.store(true, std::memory_order_release);

  // Last release invokes nitro_webrtc_unregister_audio_bridge inside release() —
  // must not deadlock (proving release runs outside g_registry_mutex).
  const int64_t ptr2 = nitro_webrtc_retain_audio_bridge(audioToken, &retained);
  assert(ptr2 == rawPtr && retained == 1);
  ctx.refs.fetch_sub(1, std::memory_order_acq_rel); // Drop creator ref so release drops last ref
  nitro_webrtc_release_audio_bridge(ptr2, retained);
  assert(ctx.refs.load() == 0);
  assert(nitro_webrtc_resolve_audio_bridge(audioToken) == 0);
}

void testInvalidAudioBridgeValidation() {
  NitroAudioBridge badMagic{};
  badMagic.magic = 0xDEADBEEFu;
  badMagic.struct_size = sizeof(NitroAudioBridge);
  badMagic.version = NITRO_AUDIO_BRIDGE_VERSION;

  const int64_t t1 = nitro_webrtc_register_audio_bridge(reinterpret_cast<int64_t>(&badMagic));
  assert(t1 != 0);
  int retained = 0;
  assert(nitro_webrtc_retain_audio_bridge(t1, &retained) == 0);
  assert(retained == 0);
  nitro_webrtc_unregister_audio_bridge(t1);

  NitroAudioBridge smallStruct{};
  smallStruct.magic = NITRO_AUDIO_BRIDGE_MAGIC;
  smallStruct.struct_size = 16;
  smallStruct.version = NITRO_AUDIO_BRIDGE_VERSION;

  const int64_t t2 = nitro_webrtc_register_audio_bridge(reinterpret_cast<int64_t>(&smallStruct));
  assert(t2 != 0);
  assert(nitro_webrtc_retain_audio_bridge(t2, &retained) == 0);
  assert(retained == 0);
  nitro_webrtc_unregister_audio_bridge(t2);

  NitroAudioBridge missingLifecycle{};
  missingLifecycle.magic = NITRO_AUDIO_BRIDGE_MAGIC;
  missingLifecycle.struct_size = sizeof(NitroAudioBridge);
  missingLifecycle.version = NITRO_AUDIO_BRIDGE_VERSION;
  const int64_t t3 = nitro_webrtc_register_audio_bridge(reinterpret_cast<int64_t>(&missingLifecycle));
  assert(t3 != 0);
  assert(nitro_webrtc_retain_audio_bridge(t3, &retained) == 0);
  assert(retained == 0);
  nitro_webrtc_unregister_audio_bridge(t3);

  assert(nitro_webrtc_register_audio_bridge(0) == 0);
  assert(nitro_webrtc_resolve_audio_bridge(0) == 0);
  assert(nitro_webrtc_retain_audio_bridge(0, &retained) == 0);
}

void testAudioStageOrderingAndTaps() {
  assert(nitro_webrtc_audio_stage_count() == 0);
  assert(nitro_webrtc_get_composite_audio_bridge_ptr() == 0);

  std::mutex logMutex;
  std::vector<std::string> log;

  // Attach MIX before DENOISE (and TAP/POST before PRE) to verify deterministic ordering.
  StageAudioContext mixCtx;
  mixCtx.label = "mix";
  mixCtx.multiply = 1.0f;
  mixCtx.add = 100.0f;
  mixCtx.logMutex = &logMutex;
  mixCtx.log = &log;
  mixCtx.initBridge(true, false, false, true);

  StageAudioContext denoiseCtx;
  denoiseCtx.label = "denoise";
  denoiseCtx.multiply = 2.0f;
  denoiseCtx.add = 0.0f;
  denoiseCtx.logMutex = &logMutex;
  denoiseCtx.log = &log;
  denoiseCtx.initBridge(true, false, true, false);

  StageAudioContext denoiseTieCtx;
  denoiseTieCtx.label = "denoise_second";
  denoiseTieCtx.multiply = 1.0f;
  denoiseTieCtx.add = 5.0f;
  denoiseTieCtx.logMutex = &logMutex;
  denoiseTieCtx.log = &log;
  denoiseTieCtx.initBridge(true, false, false, false);

  StageAudioContext tapCtx;
  tapCtx.label = "tap";
  tapCtx.logMutex = &logMutex;
  tapCtx.log = &log;
  tapCtx.initBridge(false, false, true, true);

  // Attach out-of-order: MIX first, then TAP, then DENOISE ("default"), then second DENOISE.
  assert(nitro_webrtc_attach_audio_stage("screen", NITRO_AUDIO_STAGE_MIX, mixCtx.token) == 1);
  assert(nitro_webrtc_attach_audio_stage("meter", NITRO_AUDIO_STAGE_TAP, tapCtx.token) == 1);
  assert(nitro_webrtc_attach_audio_stage("default", NITRO_AUDIO_STAGE_DENOISE, denoiseCtx.token) == 1);
  assert(nitro_webrtc_attach_audio_stage("denoise2", NITRO_AUDIO_STAGE_DENOISE, denoiseTieCtx.token) == 1);
  assert(nitro_webrtc_audio_stage_count() == 4);

  const int64_t compPtr = nitro_webrtc_get_composite_audio_bridge_ptr();
  assert(compPtr != 0);
  const auto* composite =
      reinterpret_cast<const NitroAudioBridge*>(static_cast<uintptr_t>(compPtr));
  assert(composite->magic == NITRO_AUDIO_BRIDGE_MAGIC);
  assert(composite->struct_size == sizeof(NitroAudioBridge));
  assert(composite->version == NITRO_AUDIO_BRIDGE_VERSION);
  assert(composite->try_retain != nullptr && composite->try_retain(composite->context) == 1);
  composite->retain(composite->context);
  composite->release(composite->context);

  // Starting from 50.0f:
  //   1) denoise (200, seq 3): 50 * 2 = 100
  //   2) denoise_second (200, seq 4): 100 + 5 = 105
  //   3) mix (300, seq 1): 105 + 100 = 205
  std::vector<float> ch0(480, 50.0f);
  std::vector<float> ch1(480, -25.0f);
  float* chans[2] = {ch0.data(), ch1.data()};
  assert(composite->process_capture_float_in_place(composite->context, chans, 480, 48000, 2) == 0);
  assert(std::abs(ch0[0] - 205.0f) < 1e-4f);
  assert(std::abs(ch1[0] - 55.0f) < 1e-4f); // (-25 * 2) + 5 + 100 = 55

  // Chromium invokes on_capture_tap right after process_capture_float_in_place.
  const float* constChans[2] = {ch0.data(), ch1.data()};
  composite->on_capture_tap(composite->context, constChans, 480, 48000, 2, 123456789LL);
  assert(denoiseCtx.captureTapCalls.load() == 1);
  assert(tapCtx.captureTapCalls.load() == 1);
  assert(std::abs(denoiseCtx.lastCaptureTapSample.load() - 205.0f) < 1e-4f);
  assert(std::abs(tapCtx.lastCaptureTapSample.load() - 205.0f) < 1e-4f);
  assert(tapCtx.lastCaptureTapTimestampNs.load() == 123456789LL);

  // Playout tap invokes every stage providing on_playout_tap in ascending order.
  std::vector<float> play0(480, 777.0f);
  const float* playChans[1] = {play0.data()};
  composite->on_playout_tap(composite->context, playChans, 480, 48000, 1, 987654321LL);
  assert(mixCtx.playoutTapCalls.load() == 1);
  assert(tapCtx.playoutTapCalls.load() == 1);
  assert(std::abs(mixCtx.lastPlayoutTapSample.load() - 777.0f) < 1e-4f);
  assert(std::abs(tapCtx.lastPlayoutTapSample.load() - 777.0f) < 1e-4f);
  assert(tapCtx.lastPlayoutTapTimestampNs.load() == 987654321LL);

  // Verify exact invocation order across processors and taps.
  const std::vector<std::string> expected = {
      "float:denoise",
      "float:denoise_second",
      "float:mix",
      "capture_tap:denoise",
      "capture_tap:tap",
      "playout_tap:mix",
      "playout_tap:tap",
  };
  assert(log == expected);

  // Clean up all stages.
  nitro_webrtc_detach_audio_stage("default");
  nitro_webrtc_detach_audio_stage("denoise2");
  nitro_webrtc_detach_audio_stage("screen");
  nitro_webrtc_detach_audio_stage("meter");
  assert(nitro_webrtc_audio_stage_count() == 0);
  assert(nitro_webrtc_get_composite_audio_bridge_ptr() == 0);

  // All chain references must be released (back to creator's single ref).
  assert(mixCtx.refs.load() == 1);
  assert(denoiseCtx.refs.load() == 1);
  assert(denoiseTieCtx.refs.load() == 1);
  assert(tapCtx.refs.load() == 1);

  nitro_webrtc_unregister_audio_bridge(mixCtx.token);
  nitro_webrtc_unregister_audio_bridge(denoiseCtx.token);
  nitro_webrtc_unregister_audio_bridge(denoiseTieCtx.token);
  nitro_webrtc_unregister_audio_bridge(tapCtx.token);
}

void testAudioStageReplaceAndReleaseOutsideLocks() {
  assert(nitro_webrtc_audio_stage_count() == 0);

  std::atomic<int> liveCount{2};
  auto* oldCtx = new StageAudioContext();
  oldCtx->label = "old";
  oldCtx->add = 10.0f;
  oldCtx->reenterDetachOnLastRelease = true;
  oldCtx->deleteOnLastRelease = true;
  oldCtx->liveCounter = &liveCount;
  oldCtx->initBridge(true, false, false, false);
  const int64_t oldToken = oldCtx->token;

  auto* newCtx = new StageAudioContext();
  newCtx->label = "new";
  newCtx->add = 42.0f;
  newCtx->reenterDetachOnLastRelease = true;
  newCtx->deleteOnLastRelease = true;
  newCtx->liveCounter = &liveCount;
  newCtx->initBridge(true, false, false, false);
  const int64_t newToken = newCtx->token;

  assert(nitro_webrtc_attach_audio_stage("default", NITRO_AUDIO_STAGE_DENOISE, oldToken) == 1);
  // Drop creator ref on oldCtx so the composite chain holds the ONLY remaining reference!
  StageAudioContext::release(oldCtx);
  assert(liveCount.load() == 2);

  // Replace "default" with newCtx: oldCtx must be released strictly outside mutexes
  // (its release() unregisters its token AND re-enters nitro_webrtc_detach_audio_stage).
  assert(nitro_webrtc_attach_audio_stage("default", NITRO_AUDIO_STAGE_DENOISE, newToken) == 1);
  assert(liveCount.load() == 1);
  assert(nitro_webrtc_resolve_audio_bridge(oldToken) == 0);
  assert(nitro_webrtc_audio_stage_count() == 1);

  // Self-replacement (same token, different stage order) must not drop last ref.
  StageAudioContext::release(newCtx); // Chain now holds the only reference to newCtx.
  assert(nitro_webrtc_attach_audio_stage("default", NITRO_AUDIO_STAGE_PRE_PROCESS, newToken) == 1);
  assert(liveCount.load() == 1);

  const auto* composite = reinterpret_cast<const NitroAudioBridge*>(
      static_cast<uintptr_t>(nitro_webrtc_get_composite_audio_bridge_ptr()));
  assert(composite != nullptr);
  std::vector<float> buf(160, 0.0f);
  float* chans[1] = {buf.data()};
  assert(composite->process_capture_float_in_place(composite->context, chans, 160, 16000, 1) == 0);
  assert(std::abs(buf[0] - 42.0f) < 1e-4f);

  // Detach drops the last ref to newCtx cleanly outside locks.
  nitro_webrtc_detach_audio_stage("default");
  assert(liveCount.load() == 0);
  assert(nitro_webrtc_resolve_audio_bridge(newToken) == 0);
  assert(nitro_webrtc_audio_stage_count() == 0);
  assert(nitro_webrtc_get_composite_audio_bridge_ptr() == 0);
}

void testAudioStageDetachAndCapacity() {
  assert(nitro_webrtc_audio_stage_count() == 0);
  assert(nitro_webrtc_get_composite_audio_bridge_ptr() == 0);

  // Invalid attach arguments fail cleanly.
  assert(nitro_webrtc_attach_audio_stage(nullptr, NITRO_AUDIO_STAGE_DENOISE, 0x30000001LL) == 0);
  assert(nitro_webrtc_attach_audio_stage("", NITRO_AUDIO_STAGE_DENOISE, 0x30000001LL) == 0);
  assert(nitro_webrtc_attach_audio_stage("default", NITRO_AUDIO_STAGE_DENOISE, 0) == 0);
  assert(nitro_webrtc_attach_audio_stage("default", NITRO_AUDIO_STAGE_DENOISE, 0x3000FFFFLL) == 0);
  assert(nitro_webrtc_audio_stage_count() == 0);

  // Detaching "default" must keep "screen" active; detaching last stage returns 0 pointer.
  StageAudioContext defaultCtx;
  defaultCtx.add = 10.0f;
  defaultCtx.initBridge(true, false, false, false);

  StageAudioContext screenCtx;
  screenCtx.add = 200.0f;
  screenCtx.initBridge(true, false, false, false);

  assert(nitro_webrtc_attach_audio_stage("default", NITRO_AUDIO_STAGE_DENOISE, defaultCtx.token) == 1);
  const int64_t compPtr1 = nitro_webrtc_get_composite_audio_bridge_ptr();
  assert(compPtr1 != 0);

  assert(nitro_webrtc_attach_audio_stage("screen", NITRO_AUDIO_STAGE_MIX, screenCtx.token) == 1);
  assert(nitro_webrtc_audio_stage_count() == 2);
  assert(nitro_webrtc_get_composite_audio_bridge_ptr() == compPtr1);

  // Detach "default" -> "screen" stays active with the exact same composite bridge pointer.
  nitro_webrtc_detach_audio_stage("default");
  assert(nitro_webrtc_audio_stage_count() == 1);
  assert(nitro_webrtc_get_composite_audio_bridge_ptr() == compPtr1);
  assert(defaultCtx.refs.load() == 1);
  assert(screenCtx.refs.load() == 2);

  const auto* composite =
      reinterpret_cast<const NitroAudioBridge*>(static_cast<uintptr_t>(compPtr1));
  std::vector<float> buf(480, 1.0f);
  float* chans[1] = {buf.data()};
  assert(composite->process_capture_float_in_place(composite->context, chans, 480, 48000, 1) == 0);
  assert(std::abs(buf[0] - 201.0f) < 1e-4f);

  // Detach final stage -> composite pointer returns 0.
  nitro_webrtc_detach_audio_stage("screen");
  assert(nitro_webrtc_audio_stage_count() == 0);
  assert(nitro_webrtc_get_composite_audio_bridge_ptr() == 0);
  assert(screenCtx.refs.load() == 1);

  // Fill table to NITRO_MAX_AUDIO_STAGES (16); 17th unique stage fails without leaking retain.
  std::vector<std::string> ids;
  for (int i = 0; i < NITRO_MAX_AUDIO_STAGES; ++i) {
    ids.push_back("stage_" + std::to_string(i));
    assert(nitro_webrtc_attach_audio_stage(ids.back().c_str(), NITRO_AUDIO_STAGE_MIX + i, defaultCtx.token) == 1);
  }
  assert(nitro_webrtc_audio_stage_count() == NITRO_MAX_AUDIO_STAGES);

  const int refsBeforeFullFail = screenCtx.refs.load();
  assert(nitro_webrtc_attach_audio_stage("overflow_stage", NITRO_AUDIO_STAGE_TAP, screenCtx.token) == 0);
  assert(screenCtx.refs.load() == refsBeforeFullFail); // No leaked retain on full-table rejection!

  // Replacing an existing stage while table is full must still succeed.
  assert(nitro_webrtc_attach_audio_stage("stage_0", NITRO_AUDIO_STAGE_PRE_PROCESS, screenCtx.token) == 1);
  assert(nitro_webrtc_audio_stage_count() == NITRO_MAX_AUDIO_STAGES);

  for (const auto& id : ids) {
    nitro_webrtc_detach_audio_stage(id.c_str());
  }
  assert(nitro_webrtc_audio_stage_count() == 0);
  assert(nitro_webrtc_get_composite_audio_bridge_ptr() == 0);
  assert(defaultCtx.refs.load() == 1);
  assert(screenCtx.refs.load() == 1);

  nitro_webrtc_unregister_audio_bridge(defaultCtx.token);
  nitro_webrtc_unregister_audio_bridge(screenCtx.token);
}

void testInt16FallbackAndErrorContinuation() {
  assert(nitro_webrtc_audio_stage_count() == 0);

  // Stage 1 (DENOISE): int16-only stage adds +500.
  StageAudioContext int16Stage;
  int16Stage.int16Add = 500;
  int16Stage.initBridge(false, true, false, false);

  // Stage 2 (MIX): failing float stage returns -1 (must NOT block subsequent stages!).
  StageAudioContext failingStage;
  failingStage.returnCode = -1;
  failingStage.add = 9999.0f;
  failingStage.initBridge(true, false, false, false);

  // Stage 3 (POST_PROCESS): float stage adds +25.
  StageAudioContext postStage;
  postStage.add = 25.0f;
  postStage.initBridge(true, false, false, false);

  assert(nitro_webrtc_attach_audio_stage("int16_stage", NITRO_AUDIO_STAGE_DENOISE, int16Stage.token) == 1);
  assert(nitro_webrtc_attach_audio_stage("fail_stage", NITRO_AUDIO_STAGE_MIX, failingStage.token) == 1);
  assert(nitro_webrtc_attach_audio_stage("post_stage", NITRO_AUDIO_STAGE_POST_PROCESS, postStage.token) == 1);

  const auto* composite = reinterpret_cast<const NitroAudioBridge*>(
      static_cast<uintptr_t>(nitro_webrtc_get_composite_audio_bridge_ptr()));
  assert(composite != nullptr);

  // Stereo 10ms @ 48 kHz (480 frames x 2 channels = 960 samples <= 1920 stack limit).
  // Also include out-of-range and NaN floats to verify UB-free clamping in int16 conversion.
  std::vector<float> left(480, 1000.0f);
  std::vector<float> right(480, -1000.0f);
  left[1] = 40000.0f; // clamps to 32767 -> +500 saturates 32767 -> +25 = 32792
  right[1] = -40000.0f; // clamps to -32768 -> +500 = -32268 -> +25 = -32243
  left[2] = std::numeric_limits<float>::quiet_NaN(); // clamps to 0 -> +500 = 500 -> +25 = 525
  float* chans[2] = {left.data(), right.data()};

  assert(composite->process_capture_float_in_place(composite->context, chans, 480, 48000, 2) == 0);
  assert(int16Stage.int16Calls.load() == 1);
  assert(failingStage.floatCalls.load() == 1);
  assert(postStage.floatCalls.load() == 1);

  assert(std::abs(left[0] - 1525.0f) < 1e-3f);
  assert(std::abs(right[0] - (-475.0f)) < 1e-3f);
  assert(std::abs(left[1] - 32792.0f) < 1e-3f);
  assert(std::abs(right[1] - (-32243.0f)) < 1e-3f);
  assert(std::abs(left[2] - 525.0f) < 1e-3f);

  // Also verify calling composite->process_capture_in_place runs both int16 and float-only stages.
  std::vector<int16_t> interleaved(480 * 2, 100);
  assert(composite->process_capture_in_place(composite->context, interleaved.data(), 480, 48000, 2) == 0);
  assert(interleaved[0] == 625); // 100 + 500 (int16) + 0 (fail) + 25 (float) = 625

  nitro_webrtc_detach_audio_stage("int16_stage");
  nitro_webrtc_detach_audio_stage("fail_stage");
  nitro_webrtc_detach_audio_stage("post_stage");
  assert(nitro_webrtc_audio_stage_count() == 0);
  assert(nitro_webrtc_get_composite_audio_bridge_ptr() == 0);

  nitro_webrtc_unregister_audio_bridge(int16Stage.token);
  nitro_webrtc_unregister_audio_bridge(failingStage.token);
  nitro_webrtc_unregister_audio_bridge(postStage.token);
}

void testConcurrentAudioStageStress() {
  assert(nitro_webrtc_audio_stage_count() == 0);

  // Anchor stage so we have a stable composite pointer to drive concurrently while other
  // stages attach, replace, and detach (including heap-allocated stages destroyed on last ref).
  StageAudioContext anchor;
  anchor.add = 1.0f;
  anchor.initBridge(true, false, true, true);
  assert(nitro_webrtc_attach_audio_stage("anchor", NITRO_AUDIO_STAGE_PRE_PROCESS, anchor.token) == 1);

  const auto* composite = reinterpret_cast<const NitroAudioBridge*>(
      static_cast<uintptr_t>(nitro_webrtc_get_composite_audio_bridge_ptr()));
  assert(composite != nullptr);

  std::atomic<bool> stop{false};
  std::atomic<int> liveDynamic{0};

  std::thread captureThread([&]() {
    std::vector<float> ch0(480, 10.0f);
    std::vector<float> ch1(480, -10.0f);
    float* chans[2] = {ch0.data(), ch1.data()};
    const float* constChans[2] = {ch0.data(), ch1.data()};
    int64_t ts = 0;
    while (!stop.load(std::memory_order_acquire)) {
      ch0[0] = 10.0f;
      ch1[0] = -10.0f;
      composite->process_capture_float_in_place(composite->context, chans, 480, 48000, 2);
      composite->on_capture_tap(composite->context, constChans, 480, 48000, 2, ++ts);
    }
  });

  std::thread playoutThread([&]() {
    std::vector<float> ch0(480, 25.0f);
    const float* constChans[1] = {ch0.data()};
    int64_t ts = 0;
    while (!stop.load(std::memory_order_acquire)) {
      composite->on_playout_tap(composite->context, constChans, 480, 48000, 1, ++ts);
    }
  });

  auto runControlLoop = [&](const char* stageId, int32_t stageOrder, bool useInt16Only) {
    for (int iter = 0; iter < 150; ++iter) {
      auto* dyn = new StageAudioContext();
      dyn->add = 2.0f;
      dyn->int16Add = 3;
      dyn->deleteOnLastRelease = true;
      dyn->liveCounter = &liveDynamic;
      liveDynamic.fetch_add(1, std::memory_order_acq_rel);
      dyn->initBridge(!useInt16Only, useInt16Only, true, true);

      const int attached = nitro_webrtc_attach_audio_stage(stageId, stageOrder, dyn->token);
      assert(attached == 1);
      // Drop creator ref immediately so the stage chain + in-flight audio callbacks own lifetime.
      StageAudioContext::release(dyn);

      if ((iter % 3) == 0) {
        nitro_webrtc_detach_audio_stage(stageId);
      }
    }
    nitro_webrtc_detach_audio_stage(stageId);
  };

  std::thread ctrl1(runControlLoop, "default", NITRO_AUDIO_STAGE_DENOISE, false);
  std::thread ctrl2(runControlLoop, "screen", NITRO_AUDIO_STAGE_MIX, true);

  ctrl1.join();
  ctrl2.join();
  stop.store(true, std::memory_order_release);
  captureThread.join();
  playoutThread.join();

  nitro_webrtc_detach_audio_stage("anchor");
  assert(nitro_webrtc_audio_stage_count() == 0);
  assert(nitro_webrtc_get_composite_audio_bridge_ptr() == 0);
  assert(liveDynamic.load(std::memory_order_acquire) == 0);
  assert(anchor.refs.load() == 1);
  nitro_webrtc_unregister_audio_bridge(anchor.token);
}

void testAtomicCounterFastPathBypass() {
  assert(nitro_webrtc_audio_stage_count() == 0);

  // 1) Attach processor-only stage: tap callbacks must short-circuit with zero retain/release traffic.
  StageAudioContext procOnly;
  procOnly.add = 5.0f;
  procOnly.initBridge(true, false, false, false);
  assert(nitro_webrtc_attach_audio_stage("proc_only", NITRO_AUDIO_STAGE_MIX, procOnly.token) == 1);

  const auto* composite = reinterpret_cast<const NitroAudioBridge*>(
      static_cast<uintptr_t>(nitro_webrtc_get_composite_audio_bridge_ptr()));
  assert(composite != nullptr);

  std::vector<float> ch0(480, 10.0f);
  float* chans[1] = {ch0.data()};
  const float* constChans[1] = {ch0.data()};
  const int releasesBeforeTaps = procOnly.releaseCount.load();
  composite->on_capture_tap(composite->context, constChans, 480, 48000, 1, 111LL);
  composite->on_playout_tap(composite->context, constChans, 480, 48000, 1, 222LL);
  // Zero snapshot_audio_stages calls -> zero retain/release cycles on procOnly!
  assert(procOnly.releaseCount.load() == releasesBeforeTaps);

  // Processor still runs normally.
  assert(composite->process_capture_float_in_place(composite->context, chans, 480, 48000, 1) == 0);
  assert(procOnly.floatCalls.load() == 1);
  assert(procOnly.releaseCount.load() == releasesBeforeTaps + 1);
  assert(std::abs(ch0[0] - 15.0f) < 1e-4f);

  nitro_webrtc_detach_audio_stage("proc_only");
  nitro_webrtc_unregister_audio_bridge(procOnly.token);

  // 2) Attach playout-tap-only stage: capture processor & capture tap must short-circuit.
  StageAudioContext playoutOnly;
  playoutOnly.initBridge(false, false, false, true);
  assert(nitro_webrtc_attach_audio_stage("playout_only", NITRO_AUDIO_STAGE_TAP, playoutOnly.token) == 1);

  const int playoutReleasesBefore = playoutOnly.releaseCount.load();
  std::vector<int16_t> pcm16(480, 100);
  assert(composite->process_capture_float_in_place(composite->context, chans, 480, 48000, 1) == 0);
  assert(composite->process_capture_in_place(composite->context, pcm16.data(), 480, 48000, 1) == 0);
  composite->on_capture_tap(composite->context, constChans, 480, 48000, 1, 333LL);
  assert(playoutOnly.releaseCount.load() == playoutReleasesBefore);

  // Playout tap runs normally.
  composite->on_playout_tap(composite->context, constChans, 480, 48000, 1, 444LL);
  assert(playoutOnly.playoutTapCalls.load() == 1);
  assert(playoutOnly.releaseCount.load() == playoutReleasesBefore + 1);

  nitro_webrtc_detach_audio_stage("playout_only");
  nitro_webrtc_unregister_audio_bridge(playoutOnly.token);
  assert(nitro_webrtc_audio_stage_count() == 0);
}

} // namespace

int main() {
  testDisjointTokenSpacesAndAudioRegistry();
  testInvalidAudioBridgeValidation();
  testAudioStageOrderingAndTaps();
  testAudioStageReplaceAndReleaseOutsideLocks();
  testAudioStageDetachAndCapacity();
  testInt16FallbackAndErrorContinuation();
  testAtomicCounterFastPathBypass();
  testConcurrentAudioStageStress();
  std::printf("[spi_registry_test] ALL PASSED\n");
  return 0;
}
