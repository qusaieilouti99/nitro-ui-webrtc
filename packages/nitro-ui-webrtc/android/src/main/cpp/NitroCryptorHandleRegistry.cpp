#include <jni.h>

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

} // extern "C"
