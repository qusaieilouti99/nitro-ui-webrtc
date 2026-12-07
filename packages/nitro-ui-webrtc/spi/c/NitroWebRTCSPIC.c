#include <NitroWebRTCSPI/NitroWebRTCSPI.h>

#include <limits.h>
#include <pthread.h>
#include <stddef.h>
#include <stdint.h>
#include <stdlib.h>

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
