#include <NitroWebRTCScreenAudio/ScreenAudioMixer.h>
#include <jni.h>

#include <cstddef>
#include <cstdint>

extern "C" {

JNIEXPORT jlong JNICALL
Java_com_margelo_nitro_webrtcscreen_ScreenAudioMixerNative_nativeCreate(
    JNIEnv*,
    jclass,
    jfloat initialGain) {
  NitroScreenAudioMixer* mixer = nitro_screen_audio_mixer_create(static_cast<float>(initialGain));
  return static_cast<jlong>(reinterpret_cast<uintptr_t>(mixer));
}

JNIEXPORT jlong JNICALL
Java_com_margelo_nitro_webrtcscreen_ScreenAudioMixerNative_nativeRegisterBridge(
    JNIEnv*,
    jclass,
    jlong mixerPtr) {
  auto* mixer = reinterpret_cast<NitroScreenAudioMixer*>(static_cast<uintptr_t>(mixerPtr));
  if (mixer == nullptr) {
    return 0;
  }
  return static_cast<jlong>(nitro_screen_audio_mixer_register_bridge(mixer));
}

JNIEXPORT void JNICALL
Java_com_margelo_nitro_webrtcscreen_ScreenAudioMixerNative_nativePushPcmI16(
    JNIEnv* env,
    jclass,
    jlong mixerPtr,
    jshortArray samples,
    jint framesPerChannel,
    jint sampleRateHz,
    jint numChannels) {
  auto* mixer = reinterpret_cast<NitroScreenAudioMixer*>(static_cast<uintptr_t>(mixerPtr));
  if (mixer == nullptr || samples == nullptr || framesPerChannel <= 0 || numChannels <= 0) {
    return;
  }

  const jsize arrayLen = env->GetArrayLength(samples);
  const int64_t requiredSamples =
      static_cast<int64_t>(framesPerChannel) * static_cast<int64_t>(numChannels);
  if (requiredSamples <= 0 || requiredSamples > static_cast<int64_t>(arrayLen)) {
    return;
  }

  jshort* elems = env->GetShortArrayElements(samples, nullptr);
  if (elems == nullptr) {
    return;
  }

  nitro_screen_audio_mixer_push_pcm_i16(
      mixer,
      reinterpret_cast<const int16_t*>(elems),
      static_cast<size_t>(framesPerChannel),
      static_cast<int32_t>(sampleRateHz),
      static_cast<int32_t>(numChannels),
      0 /* interleaved */,
      0 /* native little-endian */);

  env->ReleaseShortArrayElements(samples, elems, JNI_ABORT);
}

JNIEXPORT void JNICALL
Java_com_margelo_nitro_webrtcscreen_ScreenAudioMixerNative_nativeSetGain(
    JNIEnv*,
    jclass,
    jlong mixerPtr,
    jfloat gain) {
  auto* mixer = reinterpret_cast<NitroScreenAudioMixer*>(static_cast<uintptr_t>(mixerPtr));
  if (mixer == nullptr) {
    return;
  }
  nitro_screen_audio_mixer_set_gain(mixer, static_cast<float>(gain));
}

JNIEXPORT void JNICALL
Java_com_margelo_nitro_webrtcscreen_ScreenAudioMixerNative_nativeSetMuted(
    JNIEnv*,
    jclass,
    jlong mixerPtr,
    jboolean muted) {
  auto* mixer = reinterpret_cast<NitroScreenAudioMixer*>(static_cast<uintptr_t>(mixerPtr));
  if (mixer == nullptr) {
    return;
  }
  nitro_screen_audio_mixer_set_muted(mixer, (muted == JNI_TRUE) ? 1 : 0);
}

JNIEXPORT void JNICALL
Java_com_margelo_nitro_webrtcscreen_ScreenAudioMixerNative_nativeReset(
    JNIEnv*,
    jclass,
    jlong mixerPtr) {
  auto* mixer = reinterpret_cast<NitroScreenAudioMixer*>(static_cast<uintptr_t>(mixerPtr));
  if (mixer == nullptr) {
    return;
  }
  nitro_screen_audio_mixer_reset(mixer);
}

JNIEXPORT void JNICALL
Java_com_margelo_nitro_webrtcscreen_ScreenAudioMixerNative_nativeDestroy(
    JNIEnv*,
    jclass,
    jlong mixerPtr) {
  auto* mixer = reinterpret_cast<NitroScreenAudioMixer*>(static_cast<uintptr_t>(mixerPtr));
  if (mixer == nullptr) {
    return;
  }
  nitro_screen_audio_mixer_destroy(mixer);
}

} // extern "C"
