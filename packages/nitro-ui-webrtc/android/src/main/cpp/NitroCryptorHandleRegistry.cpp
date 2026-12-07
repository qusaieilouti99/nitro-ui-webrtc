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

JNIEXPORT jboolean JNICALL
Java_com_margelo_nitro_webrtc_WebRTCEngine_nativeAttachAudioStage(
    JNIEnv* env,
    jclass,
    jstring stageId,
    jint stageOrder,
    jlong bridgeToken) {
  if (stageId == nullptr) {
    return JNI_FALSE;
  }
  const char* utf = env->GetStringUTFChars(stageId, nullptr);
  if (utf == nullptr) {
    return JNI_FALSE;
  }
  const int attached = nitro_webrtc_attach_audio_stage(
      utf, static_cast<int32_t>(stageOrder), static_cast<int64_t>(bridgeToken));
  env->ReleaseStringUTFChars(stageId, utf);
  return (attached != 0) ? JNI_TRUE : JNI_FALSE;
}

JNIEXPORT void JNICALL
Java_com_margelo_nitro_webrtc_WebRTCEngine_nativeDetachAudioStage(
    JNIEnv* env,
    jclass,
    jstring stageId) {
  if (stageId == nullptr) {
    return;
  }
  const char* utf = env->GetStringUTFChars(stageId, nullptr);
  if (utf == nullptr) {
    return;
  }
  nitro_webrtc_detach_audio_stage(utf);
  env->ReleaseStringUTFChars(stageId, utf);
}

JNIEXPORT jlong JNICALL
Java_com_margelo_nitro_webrtc_WebRTCEngine_nativeGetCompositeAudioBridgePtr(
    JNIEnv*,
    jclass) {
  return static_cast<jlong>(nitro_webrtc_get_composite_audio_bridge_ptr());
}

} // extern "C"
