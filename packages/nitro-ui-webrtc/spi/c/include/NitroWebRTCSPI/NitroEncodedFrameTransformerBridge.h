#pragma once

#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

/**
 * ABI-stable pure-C v1 Encoded Frame Transformer bridge for plugging custom native
 * encoded media transforms (watermarking, SFrame/MLS, custom FEC, metadata injection)
 * into Chromium's `webrtc::FrameTransformerInterface` without coupling to Chromium C++ ABI.
 */
#define NITRO_ENCODED_FRAME_TRANSFORMER_BRIDGE_MAGIC 0x4E575431u /* 'NWT1' */
#define NITRO_ENCODED_FRAME_TRANSFORMER_BRIDGE_VERSION 1u

typedef enum NitroEncodedMediaType {
  NITRO_ENCODED_MEDIA_AUDIO = 0,
  NITRO_ENCODED_MEDIA_VIDEO = 1,
  NITRO_ENCODED_MEDIA_DATA = 2,
} NitroEncodedMediaType;

typedef enum NitroEncodedVideoCodec {
  NITRO_VIDEO_CODEC_UNKNOWN = 0,
  NITRO_VIDEO_CODEC_VP8 = 1,
  NITRO_VIDEO_CODEC_VP9 = 2,
  NITRO_VIDEO_CODEC_AV1 = 3,
  NITRO_VIDEO_CODEC_H264 = 4,
  NITRO_VIDEO_CODEC_H265 = 5,
  NITRO_VIDEO_CODEC_OPUS = 6,
} NitroEncodedVideoCodec;

typedef enum NitroEncodedTransformAction {
  /** Transformed bytes were written to `out_data` (`*out_written` bytes). */
  NITRO_ENCODED_TRANSFORM_MODIFIED = 0,
  /** Pass the input frame through unmodified (no copy required). */
  NITRO_ENCODED_TRANSFORM_PASSTHROUGH = 1,
  /** Drop the frame completely. */
  NITRO_ENCODED_TRANSFORM_DROP = 2,
} NitroEncodedTransformAction;

typedef struct NitroEncodedFrameMetadata {
  /** `NitroEncodedMediaType` (0 = AUDIO, 1 = VIDEO, 2 = DATA). */
  int32_t media_type;
  /** `NitroEncodedVideoCodec` (UNKNOWN/VP8/VP9/AV1/H264/H265/OPUS). */
  int32_t video_codec;
  /** Non-zero for video keyframes (IDR / intra); 0 otherwise. */
  uint8_t is_keyframe;
  /** RTP payload type (0..127). */
  uint8_t payload_type;
  uint16_t reserved;
  /** RTP synchronization source identifier. */
  uint32_t ssrc;
  /** RTP 90kHz / clock-rate media timestamp. */
  uint32_t timestamp;
  uint32_t reserved2;
  /** Optional contributing source (CSRC) list (may be NULL when `csrc_count == 0`). */
  const uint32_t* csrcs;
  size_t csrc_count;
} NitroEncodedFrameMetadata;

typedef struct NitroEncodedFrameTransformerBridge {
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
   * Transforms an encoded audio/video frame.
   *
   * Returns:
   *  - `NITRO_ENCODED_TRANSFORM_MODIFIED` (0): wrote `*out_written` bytes into `out_data`.
   *  - `NITRO_ENCODED_TRANSFORM_PASSTHROUGH` (1): forward original `in_data` unmodified.
   *  - `NITRO_ENCODED_TRANSFORM_DROP` (2): drop frame.
   *  - `< 0`: error (caller drops or handles per policy).
   */
  int (*transform)(
      void* context,
      const NitroEncodedFrameMetadata* metadata,
      const uint8_t* in_data,
      size_t in_size,
      uint8_t* out_data,
      size_t out_capacity,
      size_t* out_written);

  /**
   * Optional upper bound on output buffer bytes needed for `input_size`.
   * If NULL, the caller allocates at least `input_size` bytes.
   */
  size_t (*max_output_byte_size)(void* context, size_t input_size);

  /**
   * Optional fallible atomic retain (e.g. `weak_from_this().lock()`).
   * Returns non-zero if a strong reference was acquired, or 0 if tearing down.
   * Checked only when `struct_size` includes this field and `try_retain != NULL`;
   * falls back to `retain` otherwise.
   */
  int (*try_retain)(void* context);
} NitroEncodedFrameTransformerBridge;

#ifdef __cplusplus
}
#endif
