#include <NitroWebRTCSPI/NitroWebRTCSPI.h>
#include <jni.h>

#include <cstddef>
#include <cstdint>
#include <mutex>
#include <unordered_map>

namespace {

std::mutex& registryMutex() {
  static std::mutex mutex;
  return mutex;
}

std::unordered_map<int64_t, int64_t>& registryMap() {
  static std::unordered_map<int64_t, int64_t> map;
  return map;
}

// Tracks temporary v2 bridge retains acquired by `nativeRetainCryptorBridge` so
// `nativeReleaseCryptorBridge` never dereferences an unretained v1 bridge pointer.
std::unordered_map<int64_t, size_t>& activeRetainsMap() {
  static std::unordered_map<int64_t, size_t> map;
  return map;
}

int64_t& nextTokenCounter() {
  static int64_t nextToken = 1;
  return nextToken;
}

} // namespace

extern "C" {

__attribute__((visibility("default"))) int64_t nitro_webrtc_register_frame_cryptor_bridge(
    int64_t rawPtr) {
  if (rawPtr == 0) {
    return 0;
  }
  std::lock_guard<std::mutex> lock(registryMutex());
  auto& nextToken = nextTokenCounter();
  const int64_t token = nextToken;
  ++nextToken;
  if (nextToken <= 0) {
    nextToken = 1;
  }
  registryMap()[token] = rawPtr;
  return token;
}

__attribute__((visibility("default"))) void nitro_webrtc_unregister_frame_cryptor_bridge(
    int64_t token) {
  if (token == 0) {
    return;
  }
  std::lock_guard<std::mutex> lock(registryMutex());
  registryMap().erase(token);
}

JNIEXPORT jlong JNICALL
Java_com_margelo_nitro_webrtc_WebRTCEngine_nativeResolveCryptorBridge(
    JNIEnv*,
    jclass,
    jlong token) {
  if (token == 0) {
    return 0;
  }
  std::lock_guard<std::mutex> lock(registryMutex());
  const auto& map = registryMap();
  const auto it = map.find(static_cast<int64_t>(token));
  if (it == map.end()) {
    return 0;
  }
  return static_cast<jlong>(it->second);
}

JNIEXPORT jlong JNICALL
Java_com_margelo_nitro_webrtc_WebRTCEngine_nativeRetainCryptorBridge(
    JNIEnv*,
    jclass,
    jlong token) {
  if (token == 0) {
    return 0;
  }
  std::lock_guard<std::mutex> lock(registryMutex());
  const auto& map = registryMap();
  const auto it = map.find(static_cast<int64_t>(token));
  if (it == map.end()) {
    return 0;
  }
  const int64_t rawPtr = it->second;
  if (rawPtr == 0) {
    return 0;
  }
  const auto* bridge =
      reinterpret_cast<const NitroFrameCryptorBridge*>(static_cast<uintptr_t>(rawPtr));
  if (bridge->magic == NITRO_FRAME_CRYPTOR_BRIDGE_MAGIC &&
      bridge->version >= NITRO_FRAME_CRYPTOR_BRIDGE_VERSION &&
      bridge->retain != nullptr &&
      bridge->release != nullptr) {
    bridge->retain(bridge->context);
    activeRetainsMap()[rawPtr] += 1;
  }
  return static_cast<jlong>(rawPtr);
}

JNIEXPORT void JNICALL
Java_com_margelo_nitro_webrtc_WebRTCEngine_nativeReleaseCryptorBridge(
    JNIEnv*,
    jclass,
    jlong rawPtr) {
  if (rawPtr == 0) {
    return;
  }
  void (*releaseFn)(void*) = nullptr;
  void* context = nullptr;
  {
    std::lock_guard<std::mutex> lock(registryMutex());
    auto& retains = activeRetainsMap();
    const auto it = retains.find(static_cast<int64_t>(rawPtr));
    if (it == retains.end() || it->second == 0) {
      return;
    }
    if (it->second == 1) {
      retains.erase(it);
    } else {
      it->second -= 1;
    }
    const auto* bridge =
        reinterpret_cast<const NitroFrameCryptorBridge*>(static_cast<uintptr_t>(rawPtr));
    releaseFn = bridge->release;
    context = bridge->context;
  }
  // Invoke `release` strictly outside `registryMutex()` to prevent deadlock if dropping
  // the last reference triggers `~CryptorCore()` -> `nitro_webrtc_unregister_frame_cryptor_bridge`.
  if (releaseFn != nullptr) {
    releaseFn(context);
  }
}

} // extern "C"
