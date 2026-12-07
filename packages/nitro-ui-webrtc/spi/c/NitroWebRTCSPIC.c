#include <NitroWebRTCSPI/NitroWebRTCSPI.h>

#include <limits.h>
#include <pthread.h>
#include <stdatomic.h>
#include <stddef.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>

#if defined(__GNUC__) && __GNUC__ >= 4
#define NITRO_SPI_EXPORT __attribute__((visibility("default")))
#else
#define NITRO_SPI_EXPORT
#endif

typedef struct NitroHandleEntry {
  int64_t token;
  int64_t raw_ptr;
} NitroHandleEntry;

typedef struct NitroHandleTable {
  NitroHandleEntry* entries;
  size_t count;
  size_t capacity;
  int64_t next_token;
  int64_t min_token;
  int64_t max_token;
} NitroHandleTable;

/* Disjoint opaque token spaces so a cryptor, transformer, or audio bridge handle
 * can never collide even if passed to the wrong setter. */
#define NITRO_CRYPTOR_TOKEN_MIN 0x10000001LL
#define NITRO_CRYPTOR_TOKEN_MAX 0x1FFFFFFFLL
#define NITRO_TRANSFORMER_TOKEN_MIN 0x20000001LL
#define NITRO_TRANSFORMER_TOKEN_MAX 0x2FFFFFFFLL
#define NITRO_AUDIO_TOKEN_MIN 0x30000001LL
#define NITRO_AUDIO_TOKEN_MAX 0x3FFFFFFFLL

static pthread_mutex_t g_registry_mutex = PTHREAD_MUTEX_INITIALIZER;
static NitroHandleTable g_cryptor_table = {
    NULL, 0, 0, NITRO_CRYPTOR_TOKEN_MIN, NITRO_CRYPTOR_TOKEN_MIN, NITRO_CRYPTOR_TOKEN_MAX};
static NitroHandleTable g_transformer_table = {
    NULL, 0, 0, NITRO_TRANSFORMER_TOKEN_MIN, NITRO_TRANSFORMER_TOKEN_MIN, NITRO_TRANSFORMER_TOKEN_MAX};
static NitroHandleTable g_audio_table = {
    NULL, 0, 0, NITRO_AUDIO_TOKEN_MIN, NITRO_AUDIO_TOKEN_MIN, NITRO_AUDIO_TOKEN_MAX};

static size_t table_find_index_locked(const NitroHandleTable* table, int64_t token) {
  if (token < table->min_token || token > table->max_token) {
    return SIZE_MAX;
  }
  for (size_t i = 0; i < table->count; ++i) {
    if (table->entries[i].token == token) {
      return i;
    }
  }
  return SIZE_MAX;
}

static int64_t table_register_locked(NitroHandleTable* table, int64_t raw_ptr) {
  if (raw_ptr == 0) {
    return 0;
  }

  if (table->count == table->capacity) {
    size_t new_capacity = (table->capacity == 0) ? 16u : (table->capacity * 2u);
    if (new_capacity < table->capacity ||
        new_capacity > (SIZE_MAX / sizeof(NitroHandleEntry))) {
      return 0;
    }
    NitroHandleEntry* grown =
        (NitroHandleEntry*)realloc(table->entries, new_capacity * sizeof(NitroHandleEntry));
    if (grown == NULL) {
      return 0;
    }
    table->entries = grown;
    table->capacity = new_capacity;
  }

  int64_t token = table->next_token;
  if (token < table->min_token || token > table->max_token) {
    token = table->min_token;
  }
  while (table_find_index_locked(table, token) != SIZE_MAX) {
    token = (token >= table->max_token) ? table->min_token : (token + 1);
  }
  table->next_token = (token >= table->max_token) ? table->min_token : (token + 1);

  table->entries[table->count].token = token;
  table->entries[table->count].raw_ptr = raw_ptr;
  table->count += 1u;
  return token;
}

static void table_unregister_locked(NitroHandleTable* table, int64_t token) {
  if (token == 0) {
    return;
  }
  const size_t idx = table_find_index_locked(table, token);
  if (idx == SIZE_MAX) {
    return;
  }
  table->count -= 1u;
  if (idx < table->count) {
    table->entries[idx] = table->entries[table->count];
  }
}

static int64_t table_resolve_locked(const NitroHandleTable* table, int64_t token) {
  if (token == 0) {
    return 0;
  }
  const size_t idx = table_find_index_locked(table, token);
  if (idx == SIZE_MAX) {
    return 0;
  }
  return table->entries[idx].raw_ptr;
}

NITRO_SPI_EXPORT
uint32_t nitro_webrtc_spi_version(void) {
  return NITRO_WEBRTC_SPI_VERSION;
}

/* --- FrameCryptor Handle Registry --- */

NITRO_SPI_EXPORT
int64_t nitro_webrtc_register_frame_cryptor_bridge(int64_t raw_ptr) {
  if (raw_ptr == 0) {
    return 0;
  }
  pthread_mutex_lock(&g_registry_mutex);
  const int64_t token = table_register_locked(&g_cryptor_table, raw_ptr);
  pthread_mutex_unlock(&g_registry_mutex);
  return token;
}

NITRO_SPI_EXPORT
void nitro_webrtc_unregister_frame_cryptor_bridge(int64_t token) {
  if (token == 0) {
    return;
  }
  pthread_mutex_lock(&g_registry_mutex);
  table_unregister_locked(&g_cryptor_table, token);
  pthread_mutex_unlock(&g_registry_mutex);
}

NITRO_SPI_EXPORT
int64_t nitro_webrtc_resolve_frame_cryptor_bridge(int64_t token) {
  if (token == 0) {
    return 0;
  }
  pthread_mutex_lock(&g_registry_mutex);
  const int64_t raw_ptr = table_resolve_locked(&g_cryptor_table, token);
  pthread_mutex_unlock(&g_registry_mutex);
  return raw_ptr;
}

NITRO_SPI_EXPORT
int64_t nitro_webrtc_retain_frame_cryptor_bridge(int64_t token, int* out_retained) {
  if (out_retained != NULL) {
    *out_retained = 0;
  }
  if (token == 0) {
    return 0;
  }

  pthread_mutex_lock(&g_registry_mutex);
  const int64_t raw_ptr = table_resolve_locked(&g_cryptor_table, token);
  if (raw_ptr == 0) {
    pthread_mutex_unlock(&g_registry_mutex);
    return 0;
  }

  const NitroFrameCryptorBridge* bridge =
      (const NitroFrameCryptorBridge*)(uintptr_t)raw_ptr;
  if (bridge->magic != NITRO_FRAME_CRYPTOR_BRIDGE_MAGIC) {
    pthread_mutex_unlock(&g_registry_mutex);
    return 0;
  }

  int retained = 0;
  if (bridge->version >= NITRO_FRAME_CRYPTOR_BRIDGE_VERSION_3 &&
      bridge->release != NULL) {
    const NitroFrameCryptorBridgeV3* bridge_v3 =
        (const NitroFrameCryptorBridgeV3*)(uintptr_t)raw_ptr;
    if (bridge_v3->try_retain != NULL) {
      if (bridge_v3->try_retain(bridge->context) == 0) {
        pthread_mutex_unlock(&g_registry_mutex);
        return 0;
      }
      retained = 1;
    } else if (bridge->retain != NULL) {
      bridge->retain(bridge->context);
      retained = 1;
    }
  } else if (bridge->version >= NITRO_FRAME_CRYPTOR_BRIDGE_VERSION &&
             bridge->retain != NULL &&
             bridge->release != NULL) {
    bridge->retain(bridge->context);
    retained = 1;
  }

  pthread_mutex_unlock(&g_registry_mutex);

  if (out_retained != NULL) {
    *out_retained = retained;
  }
  return raw_ptr;
}

NITRO_SPI_EXPORT
void nitro_webrtc_release_frame_cryptor_bridge(int64_t raw_ptr, int was_retained) {
  if (raw_ptr == 0 || was_retained == 0) {
    return;
  }

  const NitroFrameCryptorBridge* bridge =
      (const NitroFrameCryptorBridge*)(uintptr_t)raw_ptr;
  if (bridge->magic != NITRO_FRAME_CRYPTOR_BRIDGE_MAGIC ||
      bridge->version < NITRO_FRAME_CRYPTOR_BRIDGE_VERSION ||
      bridge->release == NULL) {
    return;
  }

  /* Invoke `release` strictly outside `g_registry_mutex` so dropping the last
   * reference cannot deadlock if destruction calls `unregister`. */
  bridge->release(bridge->context);
}

/* --- EncodedFrameTransformer Handle Registry --- */

NITRO_SPI_EXPORT
int64_t nitro_webrtc_register_frame_transformer_bridge(int64_t raw_ptr) {
  if (raw_ptr == 0) {
    return 0;
  }
  pthread_mutex_lock(&g_registry_mutex);
  const int64_t token = table_register_locked(&g_transformer_table, raw_ptr);
  pthread_mutex_unlock(&g_registry_mutex);
  return token;
}

NITRO_SPI_EXPORT
void nitro_webrtc_unregister_frame_transformer_bridge(int64_t token) {
  if (token == 0) {
    return;
  }
  pthread_mutex_lock(&g_registry_mutex);
  table_unregister_locked(&g_transformer_table, token);
  pthread_mutex_unlock(&g_registry_mutex);
}

NITRO_SPI_EXPORT
int64_t nitro_webrtc_resolve_frame_transformer_bridge(int64_t token) {
  if (token == 0) {
    return 0;
  }
  pthread_mutex_lock(&g_registry_mutex);
  const int64_t raw_ptr = table_resolve_locked(&g_transformer_table, token);
  pthread_mutex_unlock(&g_registry_mutex);
  return raw_ptr;
}

NITRO_SPI_EXPORT
int64_t nitro_webrtc_retain_frame_transformer_bridge(int64_t token, int* out_retained) {
  if (out_retained != NULL) {
    *out_retained = 0;
  }
  if (token == 0) {
    return 0;
  }

  pthread_mutex_lock(&g_registry_mutex);
  const int64_t raw_ptr = table_resolve_locked(&g_transformer_table, token);
  if (raw_ptr == 0) {
    pthread_mutex_unlock(&g_registry_mutex);
    return 0;
  }

  const NitroEncodedFrameTransformerBridge* bridge =
      (const NitroEncodedFrameTransformerBridge*)(uintptr_t)raw_ptr;
  const size_t min_v1_size =
      offsetof(NitroEncodedFrameTransformerBridge, max_output_byte_size) +
      sizeof(bridge->max_output_byte_size);
  if (bridge->magic != NITRO_ENCODED_FRAME_TRANSFORMER_BRIDGE_MAGIC ||
      bridge->version < NITRO_ENCODED_FRAME_TRANSFORMER_BRIDGE_VERSION ||
      bridge->struct_size < min_v1_size) {
    pthread_mutex_unlock(&g_registry_mutex);
    return 0;
  }

  int retained = 0;
  const size_t try_retain_end =
      offsetof(NitroEncodedFrameTransformerBridge, try_retain) +
      sizeof(bridge->try_retain);
  if (bridge->struct_size >= try_retain_end &&
      bridge->try_retain != NULL &&
      bridge->release != NULL) {
    if (bridge->try_retain(bridge->context) == 0) {
      pthread_mutex_unlock(&g_registry_mutex);
      return 0;
    }
    retained = 1;
  } else if (bridge->retain != NULL && bridge->release != NULL) {
    bridge->retain(bridge->context);
    retained = 1;
  }

  pthread_mutex_unlock(&g_registry_mutex);

  if (out_retained != NULL) {
    *out_retained = retained;
  }
  return raw_ptr;
}

NITRO_SPI_EXPORT
void nitro_webrtc_release_frame_transformer_bridge(int64_t raw_ptr, int was_retained) {
  if (raw_ptr == 0 || was_retained == 0) {
    return;
  }

  const NitroEncodedFrameTransformerBridge* bridge =
      (const NitroEncodedFrameTransformerBridge*)(uintptr_t)raw_ptr;
  if (bridge->magic != NITRO_ENCODED_FRAME_TRANSFORMER_BRIDGE_MAGIC ||
      bridge->release == NULL) {
    return;
  }

  /* Invoke `release` strictly outside `g_registry_mutex` to prevent deadlock. */
  bridge->release(bridge->context);
}

/* --- AudioBridge Handle Registry --- */

NITRO_SPI_EXPORT
int64_t nitro_webrtc_register_audio_bridge(int64_t raw_ptr) {
  if (raw_ptr == 0) {
    return 0;
  }
  pthread_mutex_lock(&g_registry_mutex);
  const int64_t token = table_register_locked(&g_audio_table, raw_ptr);
  pthread_mutex_unlock(&g_registry_mutex);
  return token;
}

NITRO_SPI_EXPORT
void nitro_webrtc_unregister_audio_bridge(int64_t token) {
  if (token == 0) {
    return;
  }
  pthread_mutex_lock(&g_registry_mutex);
  table_unregister_locked(&g_audio_table, token);
  pthread_mutex_unlock(&g_registry_mutex);
}

NITRO_SPI_EXPORT
int64_t nitro_webrtc_resolve_audio_bridge(int64_t token) {
  if (token == 0) {
    return 0;
  }
  pthread_mutex_lock(&g_registry_mutex);
  const int64_t raw_ptr = table_resolve_locked(&g_audio_table, token);
  pthread_mutex_unlock(&g_registry_mutex);
  return raw_ptr;
}

NITRO_SPI_EXPORT
int64_t nitro_webrtc_retain_audio_bridge(int64_t token, int* out_retained) {
  if (out_retained != NULL) {
    *out_retained = 0;
  }
  if (token == 0) {
    return 0;
  }

  pthread_mutex_lock(&g_registry_mutex);
  const int64_t raw_ptr = table_resolve_locked(&g_audio_table, token);
  if (raw_ptr == 0) {
    pthread_mutex_unlock(&g_registry_mutex);
    return 0;
  }

  const NitroAudioBridge* bridge =
      (const NitroAudioBridge*)(uintptr_t)raw_ptr;
  const size_t min_v1_size =
      offsetof(NitroAudioBridge, on_playout_tap) + sizeof(bridge->on_playout_tap);
  if (bridge->magic != NITRO_AUDIO_BRIDGE_MAGIC ||
      bridge->version < NITRO_AUDIO_BRIDGE_VERSION ||
      bridge->struct_size < min_v1_size) {
    pthread_mutex_unlock(&g_registry_mutex);
    return 0;
  }

  int retained = 0;
  if (bridge->try_retain != NULL && bridge->release != NULL) {
    if (bridge->try_retain(bridge->context) == 0) {
      pthread_mutex_unlock(&g_registry_mutex);
      return 0;
    }
    retained = 1;
  } else if (bridge->retain != NULL && bridge->release != NULL) {
    bridge->retain(bridge->context);
    retained = 1;
  } else {
    /* Engine requires release + (try_retain or retain) to hold the bridge across audio threads. */
    pthread_mutex_unlock(&g_registry_mutex);
    return 0;
  }

  pthread_mutex_unlock(&g_registry_mutex);

  if (out_retained != NULL) {
    *out_retained = retained;
  }
  return raw_ptr;
}

NITRO_SPI_EXPORT
void nitro_webrtc_release_audio_bridge(int64_t raw_ptr, int was_retained) {
  if (raw_ptr == 0 || was_retained == 0) {
    return;
  }

  const NitroAudioBridge* bridge =
      (const NitroAudioBridge*)(uintptr_t)raw_ptr;
  if (bridge->magic != NITRO_AUDIO_BRIDGE_MAGIC ||
      bridge->release == NULL) {
    return;
  }

  /* Invoke `release` strictly outside `g_registry_mutex` to prevent deadlock. */
  bridge->release(bridge->context);
}

/* --- Ordered Multi-Stage Composite AudioBridge Pipeline --- */

#define NITRO_AUDIO_STAGE_ID_MAX 256u
#define NITRO_COMPOSITE_PCM16_STACK_SAMPLES 1920u /* 960 frames * 2 channels (3.84 KB stack) */
#define NITRO_COMPOSITE_FLOAT_STACK_SAMPLES 1920u
#define NITRO_COMPOSITE_MAX_CHANNELS 8u

typedef struct NitroAudioStageEntry {
  char stage_id[NITRO_AUDIO_STAGE_ID_MAX];
  int32_t stage_order;
  uint64_t insert_seq;
  int64_t raw_ptr;
  int was_retained;
} NitroAudioStageEntry;

typedef struct NitroAudioStageSnapshot {
  const NitroAudioBridge* bridges[NITRO_MAX_AUDIO_STAGES];
  size_t count;
} NitroAudioStageSnapshot;

/* Dedicated lightweight mutex strictly disjoint from `g_registry_mutex` (never nested). */
static pthread_mutex_t g_audio_chain_mutex = PTHREAD_MUTEX_INITIALIZER;
static NitroAudioStageEntry g_audio_stages[NITRO_MAX_AUDIO_STAGES];
static size_t g_audio_stage_count = 0u;
static uint64_t g_audio_stage_next_seq = 0u;
static int g_composite_audio_bridge_context = 0;
static atomic_int g_capture_proc_count = 0;
static atomic_int g_capture_tap_count = 0;
static atomic_int g_playout_tap_count = 0;

static void recompute_audio_stage_counts_locked(void) {
  int proc_count = 0;
  int capture_tap_count = 0;
  int playout_tap_count = 0;
  for (size_t i = 0u; i < g_audio_stage_count; ++i) {
    const NitroAudioBridge* bridge =
        (const NitroAudioBridge*)(uintptr_t)g_audio_stages[i].raw_ptr;
    if (bridge == NULL) {
      continue;
    }
    if (bridge->process_capture_float_in_place != NULL ||
        bridge->process_capture_in_place != NULL) {
      proc_count += 1;
    }
    if (bridge->on_capture_tap != NULL) {
      capture_tap_count += 1;
    }
    if (bridge->on_playout_tap != NULL) {
      playout_tap_count += 1;
    }
  }
  atomic_store_explicit(&g_capture_proc_count, proc_count, memory_order_release);
  atomic_store_explicit(&g_capture_tap_count, capture_tap_count, memory_order_release);
  atomic_store_explicit(&g_playout_tap_count, playout_tap_count, memory_order_release);
}

static int snapshot_audio_stages(NitroAudioStageSnapshot* out) {
  out->count = 0u;
  if (pthread_mutex_trylock(&g_audio_chain_mutex) != 0) {
    return 0;
  }
  for (size_t i = 0u; i < g_audio_stage_count; ++i) {
    const NitroAudioBridge* bridge =
        (const NitroAudioBridge*)(uintptr_t)g_audio_stages[i].raw_ptr;
    if (bridge == NULL || bridge->release == NULL) {
      continue;
    }
    if (bridge->try_retain != NULL) {
      if (bridge->try_retain(bridge->context) != 0) {
        out->bridges[out->count++] = bridge;
      }
    } else if (bridge->retain != NULL) {
      bridge->retain(bridge->context);
      out->bridges[out->count++] = bridge;
    }
  }
  pthread_mutex_unlock(&g_audio_chain_mutex);
  return (out->count > 0u) ? 1 : 0;
}

static void release_audio_stage_snapshot(const NitroAudioStageSnapshot* snap) {
  /* Invoke `release` strictly outside `g_audio_chain_mutex` and `g_registry_mutex`. */
  for (size_t i = 0u; i < snap->count; ++i) {
    const NitroAudioBridge* bridge = snap->bridges[i];
    if (bridge != NULL && bridge->release != NULL) {
      bridge->release(bridge->context);
    }
  }
}

static int16_t clamp_float_to_int16(float sample) {
  if (!(sample == sample)) { /* NaN check without <math.h> dependency */
    return 0;
  }
  if (sample >= 32767.0f) {
    return 32767;
  }
  if (sample <= -32768.0f) {
    return -32768;
  }
  const float rounded = (sample >= 0.0f) ? (sample + 0.5f) : (sample - 0.5f);
  if (rounded >= 32767.0f) {
    return 32767;
  }
  if (rounded <= -32768.0f) {
    return -32768;
  }
  return (int16_t)(int32_t)rounded;
}

static void run_int16_stage_on_planar_float(
    const NitroAudioBridge* bridge,
    float* const* channels,
    size_t frames_per_channel,
    int32_t sample_rate_hz,
    int32_t num_channels) {
  const size_t ch_count = (size_t)num_channels;
  if (ch_count == 0u || frames_per_channel > (NITRO_COMPOSITE_PCM16_STACK_SAMPLES / ch_count)) {
    return;
  }
  for (size_t c = 0u; c < ch_count; ++c) {
    if (channels[c] == NULL) {
      return;
    }
  }

  int16_t pcm16_buf[NITRO_COMPOSITE_PCM16_STACK_SAMPLES];
  for (size_t f = 0u; f < frames_per_channel; ++f) {
    const size_t base = f * ch_count;
    for (size_t c = 0u; c < ch_count; ++c) {
      pcm16_buf[base + c] = clamp_float_to_int16(channels[c][f]);
    }
  }

  if (bridge->process_capture_in_place(
          bridge->context, pcm16_buf, frames_per_channel, sample_rate_hz, num_channels) == 0) {
    for (size_t f = 0u; f < frames_per_channel; ++f) {
      const size_t base = f * ch_count;
      for (size_t c = 0u; c < ch_count; ++c) {
        channels[c][f] = (float)pcm16_buf[base + c];
      }
    }
  }
}

static void run_float_stage_on_interleaved_int16(
    const NitroAudioBridge* bridge,
    int16_t* samples,
    size_t frames_per_channel,
    int32_t sample_rate_hz,
    int32_t num_channels) {
  const size_t ch_count = (size_t)num_channels;
  if (ch_count == 0u ||
      ch_count > NITRO_COMPOSITE_MAX_CHANNELS ||
      frames_per_channel > (NITRO_COMPOSITE_FLOAT_STACK_SAMPLES / ch_count)) {
    return;
  }

  float planar_buf[NITRO_COMPOSITE_FLOAT_STACK_SAMPLES];
  float* ch_ptrs[NITRO_COMPOSITE_MAX_CHANNELS];
  for (size_t c = 0u; c < ch_count; ++c) {
    ch_ptrs[c] = &planar_buf[c * frames_per_channel];
  }
  for (size_t f = 0u; f < frames_per_channel; ++f) {
    const size_t base = f * ch_count;
    for (size_t c = 0u; c < ch_count; ++c) {
      ch_ptrs[c][f] = (float)samples[base + c];
    }
  }

  if (bridge->process_capture_float_in_place(
          bridge->context, ch_ptrs, frames_per_channel, sample_rate_hz, num_channels) == 0) {
    for (size_t f = 0u; f < frames_per_channel; ++f) {
      const size_t base = f * ch_count;
      for (size_t c = 0u; c < ch_count; ++c) {
        samples[base + c] = clamp_float_to_int16(ch_ptrs[c][f]);
      }
    }
  }
}

static void composite_audio_retain(void* context) {
  (void)context;
}

static void composite_audio_release(void* context) {
  (void)context;
}

static int composite_audio_try_retain(void* context) {
  (void)context;
  return 1;
}

static int composite_process_capture_float_in_place(
    void* context,
    float* const* channels,
    size_t frames_per_channel,
    int32_t sample_rate_hz,
    int32_t num_channels) {
  (void)context;
  if (channels == NULL || frames_per_channel == 0u || num_channels <= 0) {
    return 0;
  }
  if (atomic_load_explicit(&g_capture_proc_count, memory_order_acquire) == 0) {
    return 0;
  }

  NitroAudioStageSnapshot snap;
  if (!snapshot_audio_stages(&snap)) {
    return 0;
  }

  for (size_t i = 0u; i < snap.count; ++i) {
    const NitroAudioBridge* bridge = snap.bridges[i];
    if (bridge->process_capture_float_in_place != NULL) {
      (void)bridge->process_capture_float_in_place(
          bridge->context, channels, frames_per_channel, sample_rate_hz, num_channels);
    } else if (bridge->process_capture_in_place != NULL) {
      run_int16_stage_on_planar_float(
          bridge, channels, frames_per_channel, sample_rate_hz, num_channels);
    }
  }

  release_audio_stage_snapshot(&snap);
  return 0;
}

static int composite_process_capture_in_place(
    void* context,
    int16_t* samples,
    size_t frames_per_channel,
    int32_t sample_rate_hz,
    int32_t num_channels) {
  (void)context;
  if (samples == NULL || frames_per_channel == 0u || num_channels <= 0) {
    return 0;
  }
  if (atomic_load_explicit(&g_capture_proc_count, memory_order_acquire) == 0) {
    return 0;
  }

  NitroAudioStageSnapshot snap;
  if (!snapshot_audio_stages(&snap)) {
    return 0;
  }

  for (size_t i = 0u; i < snap.count; ++i) {
    const NitroAudioBridge* bridge = snap.bridges[i];
    if (bridge->process_capture_in_place != NULL) {
      (void)bridge->process_capture_in_place(
          bridge->context, samples, frames_per_channel, sample_rate_hz, num_channels);
    } else if (bridge->process_capture_float_in_place != NULL) {
      run_float_stage_on_interleaved_int16(
          bridge, samples, frames_per_channel, sample_rate_hz, num_channels);
    }
  }

  release_audio_stage_snapshot(&snap);
  return 0;
}

static void composite_on_capture_tap(
    void* context,
    const float* const* channels,
    size_t frames_per_channel,
    int32_t sample_rate_hz,
    int32_t num_channels,
    int64_t timestamp_ns) {
  (void)context;
  if (channels == NULL || frames_per_channel == 0u || num_channels <= 0) {
    return;
  }
  if (atomic_load_explicit(&g_capture_tap_count, memory_order_acquire) == 0) {
    return;
  }

  NitroAudioStageSnapshot snap;
  if (!snapshot_audio_stages(&snap)) {
    return;
  }

  for (size_t i = 0u; i < snap.count; ++i) {
    const NitroAudioBridge* bridge = snap.bridges[i];
    if (bridge->on_capture_tap != NULL) {
      bridge->on_capture_tap(
          bridge->context,
          channels,
          frames_per_channel,
          sample_rate_hz,
          num_channels,
          timestamp_ns);
    }
  }

  release_audio_stage_snapshot(&snap);
}

static void composite_on_playout_tap(
    void* context,
    const float* const* channels,
    size_t frames_per_channel,
    int32_t sample_rate_hz,
    int32_t num_channels,
    int64_t timestamp_ns) {
  (void)context;
  if (channels == NULL || frames_per_channel == 0u || num_channels <= 0) {
    return;
  }
  if (atomic_load_explicit(&g_playout_tap_count, memory_order_acquire) == 0) {
    return;
  }

  NitroAudioStageSnapshot snap;
  if (!snapshot_audio_stages(&snap)) {
    return;
  }

  for (size_t i = 0u; i < snap.count; ++i) {
    const NitroAudioBridge* bridge = snap.bridges[i];
    if (bridge->on_playout_tap != NULL) {
      bridge->on_playout_tap(
          bridge->context,
          channels,
          frames_per_channel,
          sample_rate_hz,
          num_channels,
          timestamp_ns);
    }
  }

  release_audio_stage_snapshot(&snap);
}

static const NitroAudioBridge g_composite_audio_bridge = {
    .magic = NITRO_AUDIO_BRIDGE_MAGIC,
    .struct_size = (uint32_t)sizeof(NitroAudioBridge),
    .version = NITRO_AUDIO_BRIDGE_VERSION,
    .reserved = 0u,
    .context = &g_composite_audio_bridge_context,
    .retain = composite_audio_retain,
    .release = composite_audio_release,
    .try_retain = composite_audio_try_retain,
    .process_capture_float_in_place = composite_process_capture_float_in_place,
    .process_capture_in_place = composite_process_capture_in_place,
    .on_capture_tap = composite_on_capture_tap,
    .on_playout_tap = composite_on_playout_tap,
};

NITRO_SPI_EXPORT
int nitro_webrtc_attach_audio_stage(
    const char* stage_id,
    int32_t stage_order,
    int64_t bridge_token) {
  if (stage_id == NULL || bridge_token == 0) {
    return 0;
  }
  const size_t id_len = strlen(stage_id);
  if (id_len == 0u || id_len >= NITRO_AUDIO_STAGE_ID_MAX) {
    return 0;
  }

  /* Acquire retain under `g_registry_mutex` strictly BEFORE acquiring `g_audio_chain_mutex`. */
  int new_retained = 0;
  const int64_t new_raw_ptr = nitro_webrtc_retain_audio_bridge(bridge_token, &new_retained);
  if (new_raw_ptr == 0 || new_retained == 0) {
    return 0;
  }

  int64_t old_raw_ptr = 0;
  int old_retained = 0;

  pthread_mutex_lock(&g_audio_chain_mutex);

  size_t existing_idx = SIZE_MAX;
  for (size_t i = 0u; i < g_audio_stage_count; ++i) {
    if (strcmp(g_audio_stages[i].stage_id, stage_id) == 0) {
      existing_idx = i;
      break;
    }
  }

  if (existing_idx != SIZE_MAX) {
    old_raw_ptr = g_audio_stages[existing_idx].raw_ptr;
    old_retained = g_audio_stages[existing_idx].was_retained;
    g_audio_stage_count -= 1u;
    for (size_t i = existing_idx; i < g_audio_stage_count; ++i) {
      g_audio_stages[i] = g_audio_stages[i + 1u];
    }
  } else if (g_audio_stage_count >= NITRO_MAX_AUDIO_STAGES) {
    pthread_mutex_unlock(&g_audio_chain_mutex);
    nitro_webrtc_release_audio_bridge(new_raw_ptr, new_retained);
    return 0;
  }

  g_audio_stage_next_seq += 1u;
  const uint64_t seq = g_audio_stage_next_seq;

  size_t insert_pos = 0u;
  while (insert_pos < g_audio_stage_count) {
    const NitroAudioStageEntry* cur = &g_audio_stages[insert_pos];
    if (cur->stage_order < stage_order ||
        (cur->stage_order == stage_order && cur->insert_seq < seq)) {
      insert_pos += 1u;
    } else {
      break;
    }
  }

  for (size_t i = g_audio_stage_count; i > insert_pos; --i) {
    g_audio_stages[i] = g_audio_stages[i - 1u];
  }

  NitroAudioStageEntry* slot = &g_audio_stages[insert_pos];
  memcpy(slot->stage_id, stage_id, id_len + 1u);
  slot->stage_order = stage_order;
  slot->insert_seq = seq;
  slot->raw_ptr = new_raw_ptr;
  slot->was_retained = new_retained;
  g_audio_stage_count += 1u;
  recompute_audio_stage_counts_locked();

  pthread_mutex_unlock(&g_audio_chain_mutex);

  /* Release any replaced bridge strictly outside all mutexes. */
  if (old_raw_ptr != 0) {
    nitro_webrtc_release_audio_bridge(old_raw_ptr, old_retained);
  }
  return 1;
}

NITRO_SPI_EXPORT
void nitro_webrtc_detach_audio_stage(const char* stage_id) {
  if (stage_id == NULL || stage_id[0] == '\0') {
    return;
  }

  int64_t old_raw_ptr = 0;
  int old_retained = 0;

  pthread_mutex_lock(&g_audio_chain_mutex);
  for (size_t i = 0u; i < g_audio_stage_count; ++i) {
    if (strcmp(g_audio_stages[i].stage_id, stage_id) == 0) {
      old_raw_ptr = g_audio_stages[i].raw_ptr;
      old_retained = g_audio_stages[i].was_retained;
      g_audio_stage_count -= 1u;
      for (size_t j = i; j < g_audio_stage_count; ++j) {
        g_audio_stages[j] = g_audio_stages[j + 1u];
      }
      recompute_audio_stage_counts_locked();
      break;
    }
  }
  pthread_mutex_unlock(&g_audio_chain_mutex);

  /* Release detached bridge strictly outside all mutexes. */
  if (old_raw_ptr != 0) {
    nitro_webrtc_release_audio_bridge(old_raw_ptr, old_retained);
  }
}

NITRO_SPI_EXPORT
int32_t nitro_webrtc_audio_stage_count(void) {
  pthread_mutex_lock(&g_audio_chain_mutex);
  const int32_t count = (int32_t)g_audio_stage_count;
  pthread_mutex_unlock(&g_audio_chain_mutex);
  return count;
}

NITRO_SPI_EXPORT
int64_t nitro_webrtc_get_composite_audio_bridge_ptr(void) {
  pthread_mutex_lock(&g_audio_chain_mutex);
  const size_t count = g_audio_stage_count;
  pthread_mutex_unlock(&g_audio_chain_mutex);
  return (count > 0u) ? (int64_t)(uintptr_t)&g_composite_audio_bridge : 0;
}
