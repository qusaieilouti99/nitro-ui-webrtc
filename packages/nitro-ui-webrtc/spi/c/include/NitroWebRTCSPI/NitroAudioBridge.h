#pragma once

#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

/**
 * ABI-stable pure-C v1 Audio Processing / PCM tap bridge (`'NWA1'`) for plugging native
 * neural noise suppression (e.g., DeepFilterNet3, RNNoise, Krisp), voice AI capture/playout
 * taps, and RMS/VAD metering into Chromium's `webrtc::AudioProcessing` (`CustomProcessing`)
 * pipeline without coupling to Chromium's internal C++ headers.
 *
 * Threading & lifetime contract:
 * - `process_capture_float_in_place` / `process_capture_in_place` and `on_capture_tap` run
 *   on Chromium's real-time audio capture/processing thread, AFTER Acoustic Echo Cancellation
 *   (AEC) and BEFORE Opus encoding. Never block, allocate large buffers, or acquire slow locks.
 * - `on_playout_tap` runs on Chromium's audio render/playout thread.
 * - `try_retain` (preferred) / `retain` and `release` keep the plugin context alive across
 *   concurrent audio callbacks and detachment from JS/Swift/Kotlin.
 */
#define NITRO_AUDIO_BRIDGE_MAGIC 0x4E574131u /* 'NWA1' */
#define NITRO_AUDIO_BRIDGE_VERSION 1u

typedef struct NitroAudioBridge {
  uint32_t magic;       /* NITRO_AUDIO_BRIDGE_MAGIC ('NWA1') */
  uint32_t struct_size; /* sizeof(NitroAudioBridge) */
  uint32_t version;     /* NITRO_AUDIO_BRIDGE_VERSION */
  uint32_t reserved;
  void* context;

  /** Acquires a native strong reference to `context` and this bridge struct. */
  void (*retain)(void* context);

  /** Releases a native strong reference previously acquired via `retain` or `try_retain`. */
  void (*release)(void* context);

  /**
   * Optional race-free retain invoked under the SPI registry mutex.
   * Returns non-zero if a reference was acquired, or 0 if tearing down.
   * May be NULL (registry falls back to `retain`).
   */
  int (*try_retain)(void* context);

  /**
   * Optional in-place post-AEC capture processor invoked with Chromium `AudioBuffer`-native
   * planar 32-bit float samples scaled to `[-32768.0f, 32767.0f]` (`num_channels` channel
   * pointers, each pointing to `frames_per_channel` floats — 10ms = 480 samples at 48 kHz).
   *
   * Preferred over `process_capture_in_place` because it avoids float <-> int16 conversions.
   * Returns 0 on success. On failure, the plugin must leave `channels` untouched and return non-zero.
   * May be NULL.
   */
  int (*process_capture_float_in_place)(
      void* context,
      float* const* channels,
      size_t frames_per_channel,
      int32_t sample_rate_hz,
      int32_t num_channels);

  /**
   * Optional in-place post-AEC capture processor invoked with interleaved signed 16-bit PCM
   * samples (`frames_per_channel * num_channels` samples). Only called when
   * `process_capture_float_in_place` is NULL.
   * Returns 0 on success. On failure, leave `samples` untouched and return non-zero.
   * May be NULL.
   */
  int (*process_capture_in_place)(
      void* context,
      int16_t* samples,
      size_t frames_per_channel,
      int32_t sample_rate_hz,
      int32_t num_channels);

  /**
   * Optional read-only tap invoked for post-AEC captured microphone frames (10ms chunks).
   * `channels` holds planar float samples scaled to `[-32768.0f, 32767.0f]`.
   * May be NULL.
   */
  void (*on_capture_tap)(
      void* context,
      const float* const* channels,
      size_t frames_per_channel,
      int32_t sample_rate_hz,
      int32_t num_channels,
      int64_t timestamp_ns);

  /**
   * Optional read-only tap invoked for remote/mixed playout frames (10ms chunks).
   * `channels` holds planar float samples scaled to `[-32768.0f, 32767.0f]`.
   * May be NULL.
   */
  void (*on_playout_tap)(
      void* context,
      const float* const* channels,
      size_t frames_per_channel,
      int32_t sample_rate_hz,
      int32_t num_channels,
      int64_t timestamp_ns);
} NitroAudioBridge;

#ifdef __cplusplus
}
#endif
