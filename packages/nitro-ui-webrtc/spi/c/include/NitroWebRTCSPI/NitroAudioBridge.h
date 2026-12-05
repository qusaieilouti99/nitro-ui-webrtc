#pragma once

#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

/**
 * ABI-stable pure-C v1 Audio Processing / PCM tap bridge for plugging native noise
 * suppression, voice AI capture/playout taps, and RMS/VAD metering into Chromium's
 * audio pipeline without coupling to Chromium's internal C++ headers.
 */
#define NITRO_AUDIO_BRIDGE_MAGIC 0x4E574131u /* 'NWA1' */
#define NITRO_AUDIO_BRIDGE_VERSION 1u

typedef struct NitroAudioBridge {
  uint32_t magic;
  uint32_t struct_size;
  uint32_t version;
  uint32_t reserved;
  void* context;

  /** Acquires a native strong reference to `context` and this bridge struct. */
  void (*retain)(void* context);

  /** Releases a native strong reference previously acquired via `retain`. */
  void (*release)(void* context);

  /**
   * Optional in-place capture processor invoked on Chromium's audio capture thread.
   * `samples` holds `frames_per_channel * num_channels` interleaved signed 16-bit PCM samples.
   * Returns 0 on success; non-zero leaves audio handling unchanged / signals an error.
   * May be NULL if the plugin only observes taps.
   */
  int (*process_capture_in_place)(
      void* context,
      int16_t* samples,
      size_t frames_per_channel,
      int32_t sample_rate_hz,
      int32_t num_channels);

  /**
   * Optional read-only tap invoked for captured microphone PCM frames (10ms chunks).
   * May be NULL.
   */
  void (*on_capture_tap)(
      void* context,
      const int16_t* samples,
      size_t frames_per_channel,
      int32_t sample_rate_hz,
      int32_t num_channels,
      int64_t timestamp_ns);

  /**
   * Optional read-only tap invoked for remote/mixed playout PCM frames (10ms chunks).
   * May be NULL.
   */
  void (*on_playout_tap)(
      void* context,
      const int16_t* samples,
      size_t frames_per_channel,
      int32_t sample_rate_hz,
      int32_t num_channels,
      int64_t timestamp_ns);
} NitroAudioBridge;

#ifdef __cplusplus
}
#endif
