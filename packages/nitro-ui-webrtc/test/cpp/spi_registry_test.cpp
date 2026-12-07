#include <NitroWebRTCSPI/NitroWebRTCSPI.h>

#include <atomic>
#include <cassert>
#include <cstdint>
#include <cstdio>
#include <cstring>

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

} // namespace

int main() {
  testDisjointTokenSpacesAndAudioRegistry();
  testInvalidAudioBridgeValidation();
  std::printf("[spi_registry_test] ALL PASSED\n");
  return 0;
}
