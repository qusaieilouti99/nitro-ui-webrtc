#include <NitroWebRTCSPI/NitroWebRTCSPI.h>
#include <jni.h>

#include <cstdint>

extern "C" {

JNIEXPORT jlong JNICALL
Java_com_margelo_nitro_webrtc_WebRTCEngine_nativeResolveCryptorBridge(
    JNIEnv*,
    jclass,
    jlong token) {
  return static_cast<jlong>(
      nitro_webrtc_resolve_frame_cryptor_bridge(static_cast<int64_t>(token)));
}

JNIEXPORT jlong JNICALL
Java_com_margelo_nitro_webrtc_WebRTCEngine_nativeRetainCryptorBridge(
    JNIEnv* env,
    jclass,
    jlong token,
    jbooleanArray outRetained) {
  int retained = 0;
  const int64_t rawPtr =
      nitro_webrtc_retain_frame_cryptor_bridge(static_cast<int64_t>(token), &retained);
  if (outRetained != nullptr && env->GetArrayLength(outRetained) > 0) {
    const jboolean flag = (retained != 0) ? JNI_TRUE : JNI_FALSE;
    env->SetBooleanArrayRegion(outRetained, 0, 1, &flag);
  }
  return static_cast<jlong>(rawPtr);
}

JNIEXPORT void JNICALL
Java_com_margelo_nitro_webrtc_WebRTCEngine_nativeReleaseCryptorBridge(
    JNIEnv*,
    jclass,
    jlong rawPtr,
    jboolean wasRetained) {
  nitro_webrtc_release_frame_cryptor_bridge(
      static_cast<int64_t>(rawPtr), (wasRetained == JNI_TRUE) ? 1 : 0);
}

JNIEXPORT jlong JNICALL
Java_com_margelo_nitro_webrtc_WebRTCEngine_nativeResolveTransformerBridge(
    JNIEnv*,
    jclass,
    jlong token) {
  return static_cast<jlong>(
      nitro_webrtc_resolve_frame_transformer_bridge(static_cast<int64_t>(token)));
}

JNIEXPORT jlong JNICALL
Java_com_margelo_nitro_webrtc_WebRTCEngine_nativeRetainTransformerBridge(
    JNIEnv* env,
    jclass,
    jlong token,
    jbooleanArray outRetained) {
  int retained = 0;
  const int64_t rawPtr =
      nitro_webrtc_retain_frame_transformer_bridge(static_cast<int64_t>(token), &retained);
  if (outRetained != nullptr && env->GetArrayLength(outRetained) > 0) {
    const jboolean flag = (retained != 0) ? JNI_TRUE : JNI_FALSE;
    env->SetBooleanArrayRegion(outRetained, 0, 1, &flag);
  }
  return static_cast<jlong>(rawPtr);
}

JNIEXPORT void JNICALL
Java_com_margelo_nitro_webrtc_WebRTCEngine_nativeReleaseTransformerBridge(
    JNIEnv*,
    jclass,
    jlong rawPtr,
    jboolean wasRetained) {
  nitro_webrtc_release_frame_transformer_bridge(
      static_cast<int64_t>(rawPtr), (wasRetained == JNI_TRUE) ? 1 : 0);
}

JNIEXPORT jlong JNICALL
Java_com_margelo_nitro_webrtc_WebRTCEngine_nativeRegisterAudioBridge(
    JNIEnv*,
    jclass,
    jlong rawPtr) {
  return static_cast<jlong>(
      nitro_webrtc_register_audio_bridge(static_cast<int64_t>(rawPtr)));
}

JNIEXPORT void JNICALL
Java_com_margelo_nitro_webrtc_WebRTCEngine_nativeUnregisterAudioBridge(
    JNIEnv*,
    jclass,
    jlong token) {
  nitro_webrtc_unregister_audio_bridge(static_cast<int64_t>(token));
}

JNIEXPORT jlong JNICALL
Java_com_margelo_nitro_webrtc_WebRTCEngine_nativeResolveAudioBridge(
    JNIEnv*,
    jclass,
    jlong token) {
  return static_cast<jlong>(
      nitro_webrtc_resolve_audio_bridge(static_cast<int64_t>(token)));
}

JNIEXPORT jlong JNICALL
Java_com_margelo_nitro_webrtc_WebRTCEngine_nativeRetainAudioBridge(
    JNIEnv* env,
    jclass,
    jlong token,
    jbooleanArray outRetained) {
  int retained = 0;
  const int64_t rawPtr =
      nitro_webrtc_retain_audio_bridge(static_cast<int64_t>(token), &retained);
  if (outRetained != nullptr && env->GetArrayLength(outRetained) > 0) {
    const jboolean flag = (retained != 0) ? JNI_TRUE : JNI_FALSE;
    env->SetBooleanArrayRegion(outRetained, 0, 1, &flag);
  }
  return static_cast<jlong>(rawPtr);
}

JNIEXPORT void JNICALL
Java_com_margelo_nitro_webrtc_WebRTCEngine_nativeReleaseAudioBridge(
    JNIEnv*,
    jclass,
    jlong rawPtr,
    jboolean wasRetained) {
  nitro_webrtc_release_audio_bridge(
      static_cast<int64_t>(rawPtr), (wasRetained == JNI_TRUE) ? 1 : 0);
}

} // extern "C"
