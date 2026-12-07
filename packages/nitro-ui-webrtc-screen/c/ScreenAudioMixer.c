#include <NitroWebRTCScreenAudio/ScreenAudioMixer.h>
#include <NitroWebRTCSPI/NitroWebRTCSPI.h>

#include <pthread.h>
#include <stdatomic.h>
#include <stddef.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>

#define NITRO_SCREEN_AUDIO_INTERNAL_RATE_HZ 48000
#define NITRO_SCREEN_AUDIO_MIN_RATE_HZ 8000
#define NITRO_SCREEN_AUDIO_MAX_RATE_HZ 192000
#define NITRO_SCREEN_AUDIO_MAX_CHANNELS 8

/* 64 slots x 256 samples = 16,384 floats (~341 ms at 48 kHz, ~64 KB fixed footprint). */
#define NITRO_MIXER_NUM_SLOTS 64u
#define NITRO_MIXER_SLOT_MASK (NITRO_MIXER_NUM_SLOTS - 1u)
#define NITRO_MIXER_SLOT_CAPACITY 256u
/* Drop oldest queued audio above 120 ms (5,760 samples @ 48 kHz) so latency never drifts. */
#define NITRO_MIXER_MAX_LATENCY_SAMPLES 5760u
/* Prime 10 ms (480 samples @ 48 kHz) when transitioning from idle/empty/underrun to active. */
#define NITRO_MIXER_PRIMING_SAMPLES 480u
/* Smoothly ramp last emitted sample down to 0 over up to 16 samples on underrun (anti-click). */
#define NITRO_MIXER_UNDERRUN_FADE_SAMPLES 16u

#define NITRO_CHROMIUM_PCM_SCALE 32768.0f
#define NITRO_CHROMIUM_PCM_MAX 32767.0f
#define NITRO_CHROMIUM_PCM_MIN (-32768.0f)
#define NITRO_INV_INT16_SCALE (1.0f / 32768.0f)
#define NITRO_SOFT_CLIP_KNEE 0.9f
#define NITRO_SOFT_CLIP_HEADROOM (1.0f - NITRO_SOFT_CLIP_KNEE)

typedef struct NitroAudioSlot {
  uint32_t count;
  uint64_t start_sample;
  float samples[NITRO_MIXER_SLOT_CAPACITY];
} NitroAudioSlot;

struct NitroScreenAudioMixer {
  _Atomic int ref_count;
  _Atomic int dead;
  _Atomic int64_t bridge_token;
  _Atomic uint32_t gain_bits;
  _Atomic int muted;

  NitroAudioBridge bridge;

  /* Producer & control state (guarded by producer_mutex; NEVER acquired on audio thread). */
  pthread_mutex_t producer_mutex;
  double src_phase;
  float src_prev_sample;
  int src_has_prev;
  int32_t src_last_rate;
  uint64_t total_pushed_samples;
  uint64_t slot_start_sample[NITRO_MIXER_NUM_SLOTS];

  /* Lock-free hazard-pointer slot ring: producer writes slots & drops oldest safely,
   * consumer reads strictly wait-free / lock-free on Chromium's real-time audio thread. */
  _Atomic uint64_t write_seq;
  _Atomic uint64_t read_seq;
  _Atomic uint64_t consumer_pin;
  _Atomic uint64_t reset_gen;
  _Atomic uint64_t published_total_samples;
  NitroAudioSlot slots[NITRO_MIXER_NUM_SLOTS];

  /* Consumer-only state (accessed exclusively on Chromium's audio capture thread). */
  float dst_buf[NITRO_MIXER_SLOT_CAPACITY];
  size_t dst_buf_pos;
  size_t dst_buf_len;
  uint64_t dst_seen_reset_gen;
  float dst_prev_sample;
  float dst_cur_sample;
  int dst_has_prev; /* 0 = empty, 1 = prev only, 2 = prev & cur */
  double dst_phase;
  int32_t dst_last_rate;
  int priming; /* 1 while waiting for NITRO_MIXER_PRIMING_SAMPLES before emitting */
  float last_out_sample; /* last normalized screen sample mixed, for anti-click underrun fade */
};

static inline float clamp_gain(float gain) {
  if (!(gain == gain)) { /* NaN check without <math.h> */
    return 1.0f;
  }
  if (gain < 0.0f) {
    return 0.0f;
  }
  if (gain > 2.0f) {
    return 2.0f;
  }
  return gain;
}

static inline uint32_t float_to_bits(float v) {
  uint32_t bits = 0u;
  memcpy(&bits, &v, sizeof(bits));
  return bits;
}

static inline float bits_to_float(uint32_t bits) {
  float v = 0.0f;
  memcpy(&v, &bits, sizeof(v));
  return v;
}

static inline float sanitize_normalized_float(float v) {
  if (!(v == v)) {
    return 0.0f;
  }
  if (v > 4.0f) {
    return 4.0f;
  }
  if (v < -4.0f) {
    return -4.0f;
  }
  return v;
}

static inline int16_t decode_i16_sample(const int16_t* ptr, int is_big_endian) {
  if (is_big_endian) {
    const uint8_t* bytes = (const uint8_t*)ptr;
    const uint16_t raw = (uint16_t)(((uint16_t)bytes[0] << 8u) | (uint16_t)bytes[1]);
    return (int16_t)raw;
  }
  int16_t val = 0;
  memcpy(&val, ptr, sizeof(val));
  return val;
}

/**
 * C^1-continuous rational soft-clipper in Chromium `[-32768.0f, 32767.0f]` float PCM scale:
 * - Linear and bit-exact for `|x| <= 0.9 * 32768` (`29491.2f`).
 * - Smoothly compresses peaks above 90% full scale asymptotically toward `+/-32768` with
 *   derivative 1.0 at the knee, then hard-clamps to `[-32768.0f, 32767.0f]`.
 */
static inline float soft_clip_chromium_pcm(float sample) {
  if (!(sample == sample)) {
    return 0.0f;
  }
  const float norm = sample * NITRO_INV_INT16_SCALE;
  if (norm >= 1e6f) {
    return NITRO_CHROMIUM_PCM_MAX;
  }
  if (norm <= -1e6f) {
    return NITRO_CHROMIUM_PCM_MIN;
  }
  float shaped;
  if (norm > NITRO_SOFT_CLIP_KNEE) {
    const float excess = norm - NITRO_SOFT_CLIP_KNEE;
    shaped = NITRO_SOFT_CLIP_KNEE +
             NITRO_SOFT_CLIP_HEADROOM * (excess / (NITRO_SOFT_CLIP_HEADROOM + excess));
  } else if (norm < -NITRO_SOFT_CLIP_KNEE) {
    const float excess = (-norm) - NITRO_SOFT_CLIP_KNEE;
    shaped = -(NITRO_SOFT_CLIP_KNEE +
               NITRO_SOFT_CLIP_HEADROOM * (excess / (NITRO_SOFT_CLIP_HEADROOM + excess)));
  } else {
    shaped = norm;
  }
  const float scaled = shaped * NITRO_CHROMIUM_PCM_SCALE;
  if (scaled > NITRO_CHROMIUM_PCM_MAX) {
    return NITRO_CHROMIUM_PCM_MAX;
  }
  if (scaled < NITRO_CHROMIUM_PCM_MIN) {
    return NITRO_CHROMIUM_PCM_MIN;
  }
  return scaled;
}

/* --- NitroAudioBridge Lifecycle Callbacks --- */

static void mixer_bridge_retain(void* context) {
  NitroScreenAudioMixer* m = (NitroScreenAudioMixer*)context;
  if (m == NULL) {
    return;
  }
  atomic_fetch_add_explicit(&m->ref_count, 1, memory_order_relaxed);
}

static void mixer_bridge_release(void* context) {
  NitroScreenAudioMixer* m = (NitroScreenAudioMixer*)context;
  if (m == NULL) {
    return;
  }
  if (atomic_fetch_sub_explicit(&m->ref_count, 1, memory_order_acq_rel) == 1) {
    pthread_mutex_destroy(&m->producer_mutex);
    free(m);
  }
}

static int mixer_bridge_try_retain(void* context) {
  NitroScreenAudioMixer* m = (NitroScreenAudioMixer*)context;
  if (m == NULL || atomic_load_explicit(&m->dead, memory_order_acquire) != 0) {
    return 0;
  }
  int current = atomic_load_explicit(&m->ref_count, memory_order_relaxed);
  while (current > 0) {
    if (atomic_compare_exchange_weak_explicit(
            &m->ref_count,
            &current,
            current + 1,
            memory_order_acq_rel,
            memory_order_relaxed)) {
      if (atomic_load_explicit(&m->dead, memory_order_acquire) != 0) {
        mixer_bridge_release(context);
        return 0;
      }
      return 1;
    }
  }
  return 0;
}

/* --- Lock-Free Slot Ring (Producer Side, under producer_mutex) --- */

static void producer_push_slot_locked(
    NitroScreenAudioMixer* m,
    const float* samples,
    size_t count) {
  if (count == 0u || count > NITRO_MIXER_SLOT_CAPACITY) {
    return;
  }

  const uint64_t w = atomic_load_explicit(&m->write_seq, memory_order_relaxed);
  uint64_t r = atomic_load_explicit(&m->read_seq, memory_order_seq_cst);

  /* Drop oldest slots whenever ring is full or buffered latency exceeds 120 ms.
   * Because we advance `read_seq` (seq_cst) BEFORE checking `consumer_pin` (seq_cst),
   * Dekker's total order guarantees we never overwrite a slot currently read by the consumer. */
  while (w > r) {
    const uint64_t queued = m->total_pushed_samples - m->slot_start_sample[r & NITRO_MIXER_SLOT_MASK];
    if ((w - r) < NITRO_MIXER_NUM_SLOTS &&
        (queued + (uint64_t)count) <= (uint64_t)NITRO_MIXER_MAX_LATENCY_SAMPLES) {
      break;
    }
    uint64_t expected = r;
    if (atomic_compare_exchange_strong_explicit(
            &m->read_seq,
            &expected,
            r + 1u,
            memory_order_seq_cst,
            memory_order_seq_cst)) {
      r += 1u;
    } else {
      r = expected;
    }
  }

  const uint64_t idx = w & NITRO_MIXER_SLOT_MASK;
  const uint64_t pin = atomic_load_explicit(&m->consumer_pin, memory_order_seq_cst);
  if (pin != UINT64_MAX && (pin & NITRO_MIXER_SLOT_MASK) == idx) {
    /* Consumer is actively reading this exact physical slot; drop incoming chunk wait-free. */
    return;
  }

  m->slots[idx].count = (uint32_t)count;
  m->slots[idx].start_sample = m->total_pushed_samples;
  memcpy(m->slots[idx].samples, samples, count * sizeof(float));
  m->slot_start_sample[idx] = m->total_pushed_samples;
  m->total_pushed_samples += (uint64_t)count;

  atomic_store_explicit(&m->write_seq, w + 1u, memory_order_release);
  atomic_store_explicit(&m->published_total_samples, m->total_pushed_samples, memory_order_release);
}

typedef struct ProducerResampleAccum {
  float out_buf[NITRO_MIXER_SLOT_CAPACITY];
  size_t out_len;
} ProducerResampleAccum;

static inline void accum_emit_sample_locked(
    NitroScreenAudioMixer* m,
    ProducerResampleAccum* acc,
    float sample) {
  acc->out_buf[acc->out_len++] = sample;
  if (acc->out_len == NITRO_MIXER_SLOT_CAPACITY) {
    producer_push_slot_locked(m, acc->out_buf, acc->out_len);
    acc->out_len = 0u;
  }
}

static inline void accum_flush_locked(NitroScreenAudioMixer* m, ProducerResampleAccum* acc) {
  if (acc->out_len > 0u) {
    producer_push_slot_locked(m, acc->out_buf, acc->out_len);
    acc->out_len = 0u;
  }
}

static void producer_resample_mono_batch_locked(
    NitroScreenAudioMixer* m,
    ProducerResampleAccum* acc,
    const float* mono,
    size_t count,
    int32_t sample_rate_hz) {
  if (count == 0u) {
    return;
  }

  if (sample_rate_hz == NITRO_SCREEN_AUDIO_INTERNAL_RATE_HZ) {
    if (m->src_last_rate != NITRO_SCREEN_AUDIO_INTERNAL_RATE_HZ) {
      m->src_last_rate = NITRO_SCREEN_AUDIO_INTERNAL_RATE_HZ;
      m->src_phase = 0.0;
    }
    for (size_t i = 0u; i < count; ++i) {
      accum_emit_sample_locked(m, acc, mono[i]);
    }
    m->src_prev_sample = mono[count - 1u];
    m->src_has_prev = 1;
    return;
  }

  if (m->src_last_rate != sample_rate_hz) {
    m->src_last_rate = sample_rate_hz;
    m->src_phase = 0.0;
    m->src_has_prev = 0;
  }

  const double step = (double)sample_rate_hz / (double)NITRO_SCREEN_AUDIO_INTERNAL_RATE_HZ;
  const float prev = m->src_has_prev ? m->src_prev_sample : mono[0];
  double pos = m->src_phase;
  const double limit = (double)(count - 1u);

  while (pos <= limit) {
    float out_sample;
    if (pos < 0.0) {
      const float frac = (float)(pos + 1.0);
      out_sample = prev + frac * (mono[0] - prev);
    } else {
      const size_t idx = (size_t)pos;
      if (idx + 1u < count) {
        const float frac = (float)(pos - (double)idx);
        out_sample = mono[idx] + frac * (mono[idx + 1u] - mono[idx]);
      } else {
        out_sample = mono[count - 1u];
      }
    }
    accum_emit_sample_locked(m, acc, out_sample);
    pos += step;
  }

  m->src_prev_sample = mono[count - 1u];
  m->src_has_prev = 1;
  m->src_phase = pos - (double)count;
}

/* --- Lock-Free Slot Ring (Consumer Side, Chromium Real-Time Audio Thread) --- */

static inline void consumer_sync_reset(NitroScreenAudioMixer* m) {
  const uint64_t gen = atomic_load_explicit(&m->reset_gen, memory_order_acquire);
  if (gen != m->dst_seen_reset_gen) {
    m->dst_seen_reset_gen = gen;
    m->dst_buf_pos = 0u;
    m->dst_buf_len = 0u;
    m->dst_has_prev = 0;
    m->dst_phase = 0.0;
    m->last_out_sample = 0.0f;
    m->priming = 1;
  }
}

static void consumer_drain_all(NitroScreenAudioMixer* m) {
  m->dst_buf_pos = 0u;
  m->dst_buf_len = 0u;
  m->dst_has_prev = 0;
  m->dst_phase = 0.0;
  m->last_out_sample = 0.0f;
  m->priming = 1;

  const uint64_t w = atomic_load_explicit(&m->write_seq, memory_order_acquire);
  uint64_t r = atomic_load_explicit(&m->read_seq, memory_order_seq_cst);
  while (r < w) {
    if (atomic_compare_exchange_weak_explicit(
            &m->read_seq,
            &r,
            w,
            memory_order_seq_cst,
            memory_order_seq_cst)) {
      break;
    }
  }
}

static size_t consumer_buffered_samples_48k(NitroScreenAudioMixer* m) {
  for (;;) {
    consumer_sync_reset(m);
    const size_t local_avail = (m->dst_buf_len > m->dst_buf_pos)
                                   ? (m->dst_buf_len - m->dst_buf_pos)
                                   : 0u;

    const uint64_t r = atomic_load_explicit(&m->read_seq, memory_order_seq_cst);
    const uint64_t w = atomic_load_explicit(&m->write_seq, memory_order_acquire);
    if (r >= w) {
      return local_avail;
    }

    /* Hazard-pointer pin: announce `r` before re-checking `read_seq` under seq_cst. */
    atomic_store_explicit(&m->consumer_pin, r, memory_order_seq_cst);
    const uint64_t r2 = atomic_load_explicit(&m->read_seq, memory_order_seq_cst);
    if (r2 != r) {
      atomic_store_explicit(&m->consumer_pin, UINT64_MAX, memory_order_seq_cst);
      continue;
    }

    const uint64_t start = m->slots[r & NITRO_MIXER_SLOT_MASK].start_sample;
    const uint64_t total =
        atomic_load_explicit(&m->published_total_samples, memory_order_acquire);

    atomic_store_explicit(&m->consumer_pin, UINT64_MAX, memory_order_seq_cst);

    const uint64_t ring_avail = (total >= start) ? (total - start) : 0u;
    return local_avail + (size_t)ring_avail;
  }
}

static void consumer_handle_underrun(
    NitroScreenAudioMixer* m,
    float* const* channels,
    size_t start_frame,
    size_t frames_per_channel,
    int32_t num_channels,
    float scale) {
  const float last = m->last_out_sample;
  if (last != 0.0f && start_frame < frames_per_channel) {
    size_t fade_len = frames_per_channel - start_frame;
    if (fade_len > NITRO_MIXER_UNDERRUN_FADE_SAMPLES) {
      fade_len = NITRO_MIXER_UNDERRUN_FADE_SAMPLES;
    }
    const float denom = (float)(fade_len + 1u);
    for (size_t k = 0u; k < fade_len; ++k) {
      const float faded = last * ((float)(fade_len - k) / denom);
      const float add = faded * scale;
      const size_t f = start_frame + k;
      for (int32_t c = 0; c < num_channels; ++c) {
        channels[c][f] = soft_clip_chromium_pcm(channels[c][f] + add);
      }
    }
  }
  m->last_out_sample = 0.0f;
  m->priming = 1;
  m->dst_has_prev = 0;
  m->dst_phase = 0.0;
}

static int consumer_pop_48k_sample(NitroScreenAudioMixer* m, float* out_sample) {
  if (m->dst_buf_pos < m->dst_buf_len) {
    *out_sample = m->dst_buf[m->dst_buf_pos++];
    return 1;
  }

  for (;;) {
    consumer_sync_reset(m);

    const uint64_t r = atomic_load_explicit(&m->read_seq, memory_order_seq_cst);
    const uint64_t w = atomic_load_explicit(&m->write_seq, memory_order_acquire);
    if (r >= w) {
      return 0;
    }

    /* Hazard-pointer pin: announce `r` before re-checking `read_seq` under seq_cst. */
    atomic_store_explicit(&m->consumer_pin, r, memory_order_seq_cst);
    const uint64_t r2 = atomic_load_explicit(&m->read_seq, memory_order_seq_cst);
    if (r2 != r) {
      atomic_store_explicit(&m->consumer_pin, UINT64_MAX, memory_order_seq_cst);
      continue;
    }

    const NitroAudioSlot* slot = &m->slots[r & NITRO_MIXER_SLOT_MASK];
    uint32_t cnt = slot->count;
    if (cnt > NITRO_MIXER_SLOT_CAPACITY) {
      cnt = NITRO_MIXER_SLOT_CAPACITY;
    }
    if (cnt > 0u) {
      memcpy(m->dst_buf, slot->samples, (size_t)cnt * sizeof(float));
    }

    uint64_t expected = r;
    (void)atomic_compare_exchange_strong_explicit(
        &m->read_seq,
        &expected,
        r + 1u,
        memory_order_acq_rel,
        memory_order_acquire);

    atomic_store_explicit(&m->consumer_pin, UINT64_MAX, memory_order_seq_cst);

    if (cnt == 0u) {
      continue;
    }

    m->dst_buf_len = (size_t)cnt;
    m->dst_buf_pos = 1u;
    *out_sample = m->dst_buf[0];
    return 1;
  }
}

static int mixer_process_capture_float_in_place(
    void* context,
    float* const* channels,
    size_t frames_per_channel,
    int32_t sample_rate_hz,
    int32_t num_channels) {
  NitroScreenAudioMixer* m = (NitroScreenAudioMixer*)context;
  if (m == NULL ||
      channels == NULL ||
      frames_per_channel == 0u ||
      sample_rate_hz < NITRO_SCREEN_AUDIO_MIN_RATE_HZ ||
      sample_rate_hz > NITRO_SCREEN_AUDIO_MAX_RATE_HZ ||
      num_channels <= 0 ||
      num_channels > NITRO_SCREEN_AUDIO_MAX_CHANNELS) {
    return 0;
  }

  for (int32_t c = 0; c < num_channels; ++c) {
    if (channels[c] == NULL) {
      return 0;
    }
  }

  if (atomic_load_explicit(&m->dead, memory_order_acquire) != 0) {
    return 0;
  }

  consumer_sync_reset(m);

  const int muted = atomic_load_explicit(&m->muted, memory_order_acquire);
  const float gain = bits_to_float(atomic_load_explicit(&m->gain_bits, memory_order_acquire));
  if (muted != 0 || !(gain > 0.0f)) {
    consumer_drain_all(m);
    return 0;
  }

  if (m->priming != 0) {
    if (consumer_buffered_samples_48k(m) < NITRO_MIXER_PRIMING_SAMPLES) {
      return 0;
    }
    m->priming = 0;
  }

  const float scale = NITRO_CHROMIUM_PCM_SCALE * gain;

  if (sample_rate_hz == NITRO_SCREEN_AUDIO_INTERNAL_RATE_HZ) {
    if (m->dst_last_rate != NITRO_SCREEN_AUDIO_INTERNAL_RATE_HZ) {
      m->dst_last_rate = NITRO_SCREEN_AUDIO_INTERNAL_RATE_HZ;
      m->dst_has_prev = 0;
      m->dst_phase = 0.0;
    }
    for (size_t f = 0u; f < frames_per_channel; ++f) {
      float screen_sample = 0.0f;
      if (!consumer_pop_48k_sample(m, &screen_sample)) {
        consumer_handle_underrun(m, channels, f, frames_per_channel, num_channels, scale);
        break;
      }
      m->last_out_sample = screen_sample;
      const float add = screen_sample * scale;
      for (int32_t c = 0; c < num_channels; ++c) {
        channels[c][f] = soft_clip_chromium_pcm(channels[c][f] + add);
      }
    }
    return 0;
  }

  /* Dynamic output resampling from canonical 48 kHz to Chromium's active capture rate
   * (e.g., 16 kHz / 32 kHz Bluetooth HFP). */
  if (m->dst_last_rate != sample_rate_hz) {
    m->dst_last_rate = sample_rate_hz;
    m->dst_has_prev = 0;
    m->dst_phase = 0.0;
  }

  const double step = (double)NITRO_SCREEN_AUDIO_INTERNAL_RATE_HZ / (double)sample_rate_hz;

  if (m->dst_has_prev == 0) {
    float s0 = 0.0f;
    if (!consumer_pop_48k_sample(m, &s0)) {
      consumer_handle_underrun(m, channels, 0u, frames_per_channel, num_channels, scale);
      return 0;
    }
    m->dst_prev_sample = s0;
    m->dst_has_prev = 1;
    m->dst_phase = 0.0;
  }

  if (m->dst_has_prev == 1) {
    float s1 = 0.0f;
    if (consumer_pop_48k_sample(m, &s1)) {
      m->dst_cur_sample = s1;
      m->dst_has_prev = 2;
    }
  }

  for (size_t f = 0u; f < frames_per_channel; ++f) {
    while (m->dst_phase >= 1.0) {
      float next = 0.0f;
      if (!consumer_pop_48k_sample(m, &next)) {
        consumer_handle_underrun(m, channels, f, frames_per_channel, num_channels, scale);
        return 0;
      }
      if (m->dst_has_prev == 1) {
        m->dst_cur_sample = next;
        m->dst_has_prev = 2;
      } else {
        m->dst_prev_sample = m->dst_cur_sample;
        m->dst_cur_sample = next;
      }
      m->dst_phase -= 1.0;
    }

    if (m->dst_has_prev == 1 && m->dst_phase > 0.0) {
      float next = 0.0f;
      if (!consumer_pop_48k_sample(m, &next)) {
        consumer_handle_underrun(m, channels, f, frames_per_channel, num_channels, scale);
        return 0;
      }
      m->dst_cur_sample = next;
      m->dst_has_prev = 2;
    }

    const float screen_sample =
        (m->dst_has_prev == 2)
            ? (m->dst_prev_sample +
               (float)m->dst_phase * (m->dst_cur_sample - m->dst_prev_sample))
            : m->dst_prev_sample;
    m->last_out_sample = screen_sample;
    const float add = screen_sample * scale;
    for (int32_t c = 0; c < num_channels; ++c) {
      channels[c][f] = soft_clip_chromium_pcm(channels[c][f] + add);
    }
    m->dst_phase += step;
  }

  return 0;
}

/* --- Public C API --- */

NitroScreenAudioMixer* nitro_screen_audio_mixer_create(float initial_gain) {
  NitroScreenAudioMixer* m = (NitroScreenAudioMixer*)calloc(1u, sizeof(NitroScreenAudioMixer));
  if (m == NULL) {
    return NULL;
  }

  if (pthread_mutex_init(&m->producer_mutex, NULL) != 0) {
    free(m);
    return NULL;
  }

  atomic_init(&m->ref_count, 1);
  atomic_init(&m->dead, 0);
  atomic_init(&m->bridge_token, 0);
  atomic_init(&m->gain_bits, float_to_bits(clamp_gain(initial_gain)));
  atomic_init(&m->muted, 0);
  atomic_init(&m->write_seq, 0u);
  atomic_init(&m->read_seq, 0u);
  atomic_init(&m->consumer_pin, UINT64_MAX);
  atomic_init(&m->reset_gen, 0u);
  atomic_init(&m->published_total_samples, 0u);
  m->priming = 1;
  m->last_out_sample = 0.0f;

  m->bridge.magic = NITRO_AUDIO_BRIDGE_MAGIC;
  m->bridge.struct_size = (uint32_t)sizeof(NitroAudioBridge);
  m->bridge.version = NITRO_AUDIO_BRIDGE_VERSION;
  m->bridge.reserved = 0u;
  m->bridge.context = m;
  m->bridge.retain = mixer_bridge_retain;
  m->bridge.release = mixer_bridge_release;
  m->bridge.try_retain = mixer_bridge_try_retain;
  m->bridge.process_capture_float_in_place = mixer_process_capture_float_in_place;
  m->bridge.process_capture_in_place = NULL;
  m->bridge.on_capture_tap = NULL;
  m->bridge.on_playout_tap = NULL;

  return m;
}

int64_t nitro_screen_audio_mixer_register_bridge(NitroScreenAudioMixer* mixer) {
  if (mixer == NULL || atomic_load_explicit(&mixer->dead, memory_order_acquire) != 0) {
    return 0;
  }

  pthread_mutex_lock(&mixer->producer_mutex);
  if (atomic_load_explicit(&mixer->dead, memory_order_acquire) != 0) {
    pthread_mutex_unlock(&mixer->producer_mutex);
    return 0;
  }
  int64_t token = atomic_load_explicit(&mixer->bridge_token, memory_order_acquire);
  if (token == 0) {
    token = nitro_webrtc_register_audio_bridge((int64_t)(uintptr_t)&mixer->bridge);
    atomic_store_explicit(&mixer->bridge_token, token, memory_order_release);
  }
  pthread_mutex_unlock(&mixer->producer_mutex);
  return token;
}

static int validate_push_args(
    const NitroScreenAudioMixer* mixer,
    size_t frames_per_channel,
    int32_t sample_rate_hz,
    int32_t num_channels) {
  if (mixer == NULL ||
      frames_per_channel == 0u ||
      sample_rate_hz < NITRO_SCREEN_AUDIO_MIN_RATE_HZ ||
      sample_rate_hz > NITRO_SCREEN_AUDIO_MAX_RATE_HZ ||
      num_channels <= 0 ||
      num_channels > NITRO_SCREEN_AUDIO_MAX_CHANNELS) {
    return 0;
  }
  if (atomic_load_explicit(&mixer->dead, memory_order_acquire) != 0) {
    return 0;
  }
  return 1;
}

void nitro_screen_audio_mixer_push_pcm_f32(
    NitroScreenAudioMixer* mixer,
    const float* samples,
    size_t frames_per_channel,
    int32_t sample_rate_hz,
    int32_t num_channels,
    int is_non_interleaved) {
  if (samples == NULL ||
      !validate_push_args(mixer, frames_per_channel, sample_rate_hz, num_channels)) {
    return;
  }

  const size_t ch_count = (size_t)num_channels;
  const float inv_ch = 1.0f / (float)num_channels;

  pthread_mutex_lock(&mixer->producer_mutex);
  if (atomic_load_explicit(&mixer->dead, memory_order_acquire) != 0) {
    pthread_mutex_unlock(&mixer->producer_mutex);
    return;
  }

  ProducerResampleAccum acc;
  acc.out_len = 0u;
  float mono_batch[NITRO_MIXER_SLOT_CAPACITY];

  size_t offset = 0u;
  while (offset < frames_per_channel) {
    size_t batch = frames_per_channel - offset;
    if (batch > NITRO_MIXER_SLOT_CAPACITY) {
      batch = NITRO_MIXER_SLOT_CAPACITY;
    }

    if (ch_count == 1u) {
      for (size_t i = 0u; i < batch; ++i) {
        mono_batch[i] = sanitize_normalized_float(samples[offset + i]);
      }
    } else if (is_non_interleaved == 0) {
      for (size_t i = 0u; i < batch; ++i) {
        const size_t base = (offset + i) * ch_count;
        float sum = 0.0f;
        for (size_t c = 0u; c < ch_count; ++c) {
          sum += sanitize_normalized_float(samples[base + c]);
        }
        mono_batch[i] = sum * inv_ch;
      }
    } else {
      for (size_t i = 0u; i < batch; ++i) {
        float sum = 0.0f;
        for (size_t c = 0u; c < ch_count; ++c) {
          sum += sanitize_normalized_float(samples[c * frames_per_channel + offset + i]);
        }
        mono_batch[i] = sum * inv_ch;
      }
    }

    producer_resample_mono_batch_locked(mixer, &acc, mono_batch, batch, sample_rate_hz);
    offset += batch;
  }

  accum_flush_locked(mixer, &acc);
  pthread_mutex_unlock(&mixer->producer_mutex);
}

void nitro_screen_audio_mixer_push_pcm_f32_planar(
    NitroScreenAudioMixer* mixer,
    const float* const* channels,
    size_t frames_per_channel,
    int32_t sample_rate_hz,
    int32_t num_channels) {
  if (channels == NULL ||
      !validate_push_args(mixer, frames_per_channel, sample_rate_hz, num_channels)) {
    return;
  }
  const size_t ch_count = (size_t)num_channels;
  for (size_t c = 0u; c < ch_count; ++c) {
    if (channels[c] == NULL) {
      return;
    }
  }
  const float inv_ch = 1.0f / (float)num_channels;

  pthread_mutex_lock(&mixer->producer_mutex);
  if (atomic_load_explicit(&mixer->dead, memory_order_acquire) != 0) {
    pthread_mutex_unlock(&mixer->producer_mutex);
    return;
  }

  ProducerResampleAccum acc;
  acc.out_len = 0u;
  float mono_batch[NITRO_MIXER_SLOT_CAPACITY];

  size_t offset = 0u;
  while (offset < frames_per_channel) {
    size_t batch = frames_per_channel - offset;
    if (batch > NITRO_MIXER_SLOT_CAPACITY) {
      batch = NITRO_MIXER_SLOT_CAPACITY;
    }

    if (ch_count == 1u) {
      const float* ch0 = channels[0];
      for (size_t i = 0u; i < batch; ++i) {
        mono_batch[i] = sanitize_normalized_float(ch0[offset + i]);
      }
    } else {
      for (size_t i = 0u; i < batch; ++i) {
        float sum = 0.0f;
        for (size_t c = 0u; c < ch_count; ++c) {
          sum += sanitize_normalized_float(channels[c][offset + i]);
        }
        mono_batch[i] = sum * inv_ch;
      }
    }

    producer_resample_mono_batch_locked(mixer, &acc, mono_batch, batch, sample_rate_hz);
    offset += batch;
  }

  accum_flush_locked(mixer, &acc);
  pthread_mutex_unlock(&mixer->producer_mutex);
}

void nitro_screen_audio_mixer_push_pcm_i16(
    NitroScreenAudioMixer* mixer,
    const int16_t* samples,
    size_t frames_per_channel,
    int32_t sample_rate_hz,
    int32_t num_channels,
    int is_non_interleaved,
    int is_big_endian) {
  if (samples == NULL ||
      !validate_push_args(mixer, frames_per_channel, sample_rate_hz, num_channels)) {
    return;
  }

  const size_t ch_count = (size_t)num_channels;
  const float inv_ch_scale = NITRO_INV_INT16_SCALE / (float)num_channels;

  pthread_mutex_lock(&mixer->producer_mutex);
  if (atomic_load_explicit(&mixer->dead, memory_order_acquire) != 0) {
    pthread_mutex_unlock(&mixer->producer_mutex);
    return;
  }

  ProducerResampleAccum acc;
  acc.out_len = 0u;
  float mono_batch[NITRO_MIXER_SLOT_CAPACITY];

  size_t offset = 0u;
  while (offset < frames_per_channel) {
    size_t batch = frames_per_channel - offset;
    if (batch > NITRO_MIXER_SLOT_CAPACITY) {
      batch = NITRO_MIXER_SLOT_CAPACITY;
    }

    if (ch_count == 1u) {
      for (size_t i = 0u; i < batch; ++i) {
        const int16_t s = decode_i16_sample(&samples[offset + i], is_big_endian);
        mono_batch[i] = (float)s * NITRO_INV_INT16_SCALE;
      }
    } else if (is_non_interleaved == 0) {
      for (size_t i = 0u; i < batch; ++i) {
        const size_t base = (offset + i) * ch_count;
        float sum = 0.0f;
        for (size_t c = 0u; c < ch_count; ++c) {
          sum += (float)decode_i16_sample(&samples[base + c], is_big_endian);
        }
        mono_batch[i] = sum * inv_ch_scale;
      }
    } else {
      for (size_t i = 0u; i < batch; ++i) {
        float sum = 0.0f;
        for (size_t c = 0u; c < ch_count; ++c) {
          sum += (float)decode_i16_sample(&samples[c * frames_per_channel + offset + i], is_big_endian);
        }
        mono_batch[i] = sum * inv_ch_scale;
      }
    }

    producer_resample_mono_batch_locked(mixer, &acc, mono_batch, batch, sample_rate_hz);
    offset += batch;
  }

  accum_flush_locked(mixer, &acc);
  pthread_mutex_unlock(&mixer->producer_mutex);
}

void nitro_screen_audio_mixer_push_pcm_i16_planar(
    NitroScreenAudioMixer* mixer,
    const int16_t* const* channels,
    size_t frames_per_channel,
    int32_t sample_rate_hz,
    int32_t num_channels,
    int is_big_endian) {
  if (channels == NULL ||
      !validate_push_args(mixer, frames_per_channel, sample_rate_hz, num_channels)) {
    return;
  }
  const size_t ch_count = (size_t)num_channels;
  for (size_t c = 0u; c < ch_count; ++c) {
    if (channels[c] == NULL) {
      return;
    }
  }
  const float inv_ch_scale = NITRO_INV_INT16_SCALE / (float)num_channels;

  pthread_mutex_lock(&mixer->producer_mutex);
  if (atomic_load_explicit(&mixer->dead, memory_order_acquire) != 0) {
    pthread_mutex_unlock(&mixer->producer_mutex);
    return;
  }

  ProducerResampleAccum acc;
  acc.out_len = 0u;
  float mono_batch[NITRO_MIXER_SLOT_CAPACITY];

  size_t offset = 0u;
  while (offset < frames_per_channel) {
    size_t batch = frames_per_channel - offset;
    if (batch > NITRO_MIXER_SLOT_CAPACITY) {
      batch = NITRO_MIXER_SLOT_CAPACITY;
    }

    if (ch_count == 1u) {
      const int16_t* ch0 = channels[0];
      for (size_t i = 0u; i < batch; ++i) {
        mono_batch[i] = (float)decode_i16_sample(&ch0[offset + i], is_big_endian) * NITRO_INV_INT16_SCALE;
      }
    } else {
      for (size_t i = 0u; i < batch; ++i) {
        float sum = 0.0f;
        for (size_t c = 0u; c < ch_count; ++c) {
          sum += (float)decode_i16_sample(&channels[c][offset + i], is_big_endian);
        }
        mono_batch[i] = sum * inv_ch_scale;
      }
    }

    producer_resample_mono_batch_locked(mixer, &acc, mono_batch, batch, sample_rate_hz);
    offset += batch;
  }

  accum_flush_locked(mixer, &acc);
  pthread_mutex_unlock(&mixer->producer_mutex);
}

void nitro_screen_audio_mixer_set_gain(NitroScreenAudioMixer* mixer, float gain) {
  if (mixer == NULL) {
    return;
  }
  atomic_store_explicit(&mixer->gain_bits, float_to_bits(clamp_gain(gain)), memory_order_release);
}

float nitro_screen_audio_mixer_get_gain(const NitroScreenAudioMixer* mixer) {
  if (mixer == NULL) {
    return 0.0f;
  }
  return bits_to_float(atomic_load_explicit(&mixer->gain_bits, memory_order_acquire));
}

void nitro_screen_audio_mixer_set_muted(NitroScreenAudioMixer* mixer, int muted) {
  if (mixer == NULL) {
    return;
  }
  atomic_store_explicit(&mixer->muted, (muted != 0) ? 1 : 0, memory_order_release);
}

int nitro_screen_audio_mixer_is_muted(const NitroScreenAudioMixer* mixer) {
  if (mixer == NULL) {
    return 0;
  }
  return atomic_load_explicit(&mixer->muted, memory_order_acquire);
}

void nitro_screen_audio_mixer_reset(NitroScreenAudioMixer* mixer) {
  if (mixer == NULL) {
    return;
  }
  pthread_mutex_lock(&mixer->producer_mutex);
  mixer->src_phase = 0.0;
  mixer->src_prev_sample = 0.0f;
  mixer->src_has_prev = 0;
  mixer->src_last_rate = 0;

  const uint64_t w = atomic_load_explicit(&mixer->write_seq, memory_order_relaxed);
  uint64_t r = atomic_load_explicit(&mixer->read_seq, memory_order_seq_cst);
  while (r < w) {
    if (atomic_compare_exchange_weak_explicit(
            &mixer->read_seq,
            &r,
            w,
            memory_order_seq_cst,
            memory_order_seq_cst)) {
      break;
    }
  }
  atomic_fetch_add_explicit(&mixer->reset_gen, 1u, memory_order_release);
  pthread_mutex_unlock(&mixer->producer_mutex);
}

size_t nitro_screen_audio_mixer_queued_samples(NitroScreenAudioMixer* mixer) {
  if (mixer == NULL) {
    return 0u;
  }
  pthread_mutex_lock(&mixer->producer_mutex);
  const uint64_t w = atomic_load_explicit(&mixer->write_seq, memory_order_relaxed);
  const uint64_t r = atomic_load_explicit(&mixer->read_seq, memory_order_seq_cst);
  size_t queued = 0u;
  if (w > r) {
    if ((w - r) > NITRO_MIXER_NUM_SLOTS) {
      queued = (size_t)NITRO_MIXER_NUM_SLOTS * (size_t)NITRO_MIXER_SLOT_CAPACITY;
    } else {
      queued = (size_t)(mixer->total_pushed_samples -
                        mixer->slot_start_sample[r & NITRO_MIXER_SLOT_MASK]);
    }
  }
  pthread_mutex_unlock(&mixer->producer_mutex);
  return queued;
}

void nitro_screen_audio_mixer_destroy(NitroScreenAudioMixer* mixer) {
  if (mixer == NULL) {
    return;
  }
  if (atomic_exchange_explicit(&mixer->dead, 1, memory_order_acq_rel) != 0) {
    return;
  }

  /* Synchronize with any concurrent register_bridge() call before unregistering. */
  pthread_mutex_lock(&mixer->producer_mutex);
  const int64_t token = atomic_exchange_explicit(&mixer->bridge_token, 0, memory_order_acq_rel);
  pthread_mutex_unlock(&mixer->producer_mutex);

  if (token != 0) {
    nitro_webrtc_unregister_audio_bridge(token);
  }
  mixer_bridge_release(mixer);
}
