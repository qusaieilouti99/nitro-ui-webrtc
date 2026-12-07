#pragma once

#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

/**
 * Opaque real-time-safe screen audio mixer implementing the `NitroAudioBridge` (`NWA1`)
 * ABI so captured app/system playback audio can be mixed at `NITRO_AUDIO_STAGE_MIX` (300)
 * — strictly after AEC and neural noise suppression — without blocking or allocating on
 * Chromium's real-time audio capture thread.
 */
typedef struct NitroScreenAudioMixer NitroScreenAudioMixer;

/**
 * Allocates a new ref-counted `NitroScreenAudioMixer` with `initial_gain` (clamped to
 * `[0.0f, 2.0f]`; non-finite defaults to `1.0f`).
 */
NitroScreenAudioMixer* nitro_screen_audio_mixer_create(float initial_gain);

/**
 * Registers the mixer's `NitroAudioBridge` (`NWA1`) in `NitroWebRTCSPIC` and returns an
 * opaque non-zero handle token safe to attach via `NitroWebRTCSPI.attachAudioStage(...)`.
 * Idempotent: repeated calls return the existing token. Returns `0` on failure.
 */
int64_t nitro_screen_audio_mixer_register_bridge(NitroScreenAudioMixer* mixer);

/**
 * Pushes normalized float32 PCM (`[-1.0f, 1.0f]`) into the mixer.
 * - `is_non_interleaved == 0`: interleaved `[L0, R0, L1, R1, ...]`.
 * - `is_non_interleaved != 0`: contiguous planar `[L0..L_{N-1}, R0..R_{N-1}]`.
 */
void nitro_screen_audio_mixer_push_pcm_f32(
    NitroScreenAudioMixer* mixer,
    const float* samples,
    size_t frames_per_channel,
    int32_t sample_rate_hz,
    int32_t num_channels,
    int is_non_interleaved);

/**
 * Pushes normalized float32 PCM from separate per-channel pointers (e.g., CoreAudio
 * non-interleaved `AudioBufferList`).
 */
void nitro_screen_audio_mixer_push_pcm_f32_planar(
    NitroScreenAudioMixer* mixer,
    const float* const* channels,
    size_t frames_per_channel,
    int32_t sample_rate_hz,
    int32_t num_channels);

/**
 * Pushes signed 16-bit PCM into the mixer.
 * - `is_non_interleaved == 0`: interleaved `[L0, R0, ...]`; non-zero: contiguous planar.
 * - `is_big_endian != 0`: byte-swaps big-endian samples (e.g., iOS ReplayKit LPCM).
 */
void nitro_screen_audio_mixer_push_pcm_i16(
    NitroScreenAudioMixer* mixer,
    const int16_t* samples,
    size_t frames_per_channel,
    int32_t sample_rate_hz,
    int32_t num_channels,
    int is_non_interleaved,
    int is_big_endian);

/**
 * Pushes signed 16-bit PCM from separate per-channel pointers (e.g., CoreAudio
 * non-interleaved `AudioBufferList`), with optional big-endian byte swapping.
 */
void nitro_screen_audio_mixer_push_pcm_i16_planar(
    NitroScreenAudioMixer* mixer,
    const int16_t* const* channels,
    size_t frames_per_channel,
    int32_t sample_rate_hz,
    int32_t num_channels,
    int is_big_endian);

/** Updates the live linear mix gain (clamped to `[0.0f, 2.0f]`; non-finite defaults to `1.0f`). */
void nitro_screen_audio_mixer_set_gain(NitroScreenAudioMixer* mixer, float gain);

/** Returns the current linear mix gain. */
float nitro_screen_audio_mixer_get_gain(const NitroScreenAudioMixer* mixer);

/** Live mutes (`muted != 0`) or unmutes (`muted == 0`) captured screen audio. */
void nitro_screen_audio_mixer_set_muted(NitroScreenAudioMixer* mixer, int muted);

/** Returns non-zero if captured screen audio is currently muted. */
int nitro_screen_audio_mixer_is_muted(const NitroScreenAudioMixer* mixer);

/** Drops all queued screen audio and resets resampler phase state cleanly. */
void nitro_screen_audio_mixer_reset(NitroScreenAudioMixer* mixer);

/** Returns the approximate number of 48 kHz mono samples currently buffered (diagnostics/tests). */
size_t nitro_screen_audio_mixer_queued_samples(NitroScreenAudioMixer* mixer);

/**
 * Marks the mixer dead (`try_retain` returns 0), unregisters its `NitroAudioBridge` token,
 * and drops the owner's reference. Memory is freed once all in-flight audio thread references
 * have been released.
 */
void nitro_screen_audio_mixer_destroy(NitroScreenAudioMixer* mixer);

#ifdef __cplusplus
}
#endif
