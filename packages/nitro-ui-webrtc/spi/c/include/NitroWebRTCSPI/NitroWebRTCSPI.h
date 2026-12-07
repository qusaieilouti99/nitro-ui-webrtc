#pragma once

#include <stdint.h>

#include <NitroWebRTCSPI/NitroAudioBridge.h>
#include <NitroWebRTCSPI/NitroEncodedFrameTransformerBridge.h>
#include <NitroWebRTCSPI/NitroFrameCryptorBridge.h>

#ifdef __cplusplus
extern "C" {
#endif

/** Semantic major version of the NitroWebRTC native C/Swift/Kotlin SPI. */
#define NITRO_WEBRTC_SPI_VERSION 1u

/** Returns the runtime SPI version compiled into NitroWebRTCSPIC. */
uint32_t nitro_webrtc_spi_version(void);

/* --- Opaque NitroFrameCryptorBridge Handle Registry --- */

/**
 * Registers a native `NitroFrameCryptorBridge*` pointer (cast to `int64_t`) and returns
 * a non-zero opaque handle token safe to pass through JS.
 */
int64_t nitro_webrtc_register_frame_cryptor_bridge(int64_t raw_ptr);

/**
 * Unregisters an opaque handle token previously returned by
 * `nitro_webrtc_register_frame_cryptor_bridge`.
 * Serialized against `nitro_webrtc_retain_frame_cryptor_bridge` via the registry mutex so
 * unregistering before tearing down the underlying object closes the TOCTOU UAF window.
 */
void nitro_webrtc_unregister_frame_cryptor_bridge(int64_t token);

/**
 * Resolves an opaque handle token back to its registered `NitroFrameCryptorBridge*` pointer
 * without acquiring a retain (returns `0` if invalid or unregistered).
 */
int64_t nitro_webrtc_resolve_frame_cryptor_bridge(int64_t token);

/**
 * Atomically resolves `token` and acquires a strong reference on v2+/v3+ bridges under the
 * registry mutex. Sets `*out_retained` to `1` if a retain was acquired (or `0` for v1 bridges
 * / failure). Returns `0` if the token is unknown, magic mismatches, or v3 `try_retain` fails.
 * Every non-zero return must be paired with `nitro_webrtc_release_frame_cryptor_bridge`.
 */
int64_t nitro_webrtc_retain_frame_cryptor_bridge(int64_t token, int* out_retained);

/**
 * Releases a strong reference previously acquired by `nitro_webrtc_retain_frame_cryptor_bridge`.
 * Invokes `bridge->release` strictly outside the registry mutex to prevent deadlock if dropping
 * the last reference unregisters the token.
 */
void nitro_webrtc_release_frame_cryptor_bridge(int64_t raw_ptr, int was_retained);

/* --- Opaque NitroEncodedFrameTransformerBridge Handle Registry --- */

/**
 * Registers a native `NitroEncodedFrameTransformerBridge*` pointer (cast to `int64_t`) and
 * returns a non-zero opaque handle token safe to pass through JS.
 */
int64_t nitro_webrtc_register_frame_transformer_bridge(int64_t raw_ptr);

/**
 * Unregisters an opaque handle token previously returned by
 * `nitro_webrtc_register_frame_transformer_bridge`.
 */
void nitro_webrtc_unregister_frame_transformer_bridge(int64_t token);

/**
 * Resolves an opaque handle token back to its registered `NitroEncodedFrameTransformerBridge*`
 * pointer without acquiring a retain (returns `0` if invalid or unregistered).
 */
int64_t nitro_webrtc_resolve_frame_transformer_bridge(int64_t token);

/**
 * Atomically resolves `token` and acquires a strong reference on the registered
 * `NitroEncodedFrameTransformerBridge` under the registry mutex (preferring `try_retain`
 * when present in `struct_size`, falling back to `retain`). Sets `*out_retained` to `1` if
 * retained, `0` otherwise. Returns `0` on failure.
 */
int64_t nitro_webrtc_retain_frame_transformer_bridge(int64_t token, int* out_retained);

/**
 * Releases a strong reference previously acquired by
 * `nitro_webrtc_retain_frame_transformer_bridge` strictly outside the registry mutex.
 */
void nitro_webrtc_release_frame_transformer_bridge(int64_t raw_ptr, int was_retained);

/* --- Opaque NitroAudioBridge Handle Registry --- */

/**
 * Registers a native `NitroAudioBridge*` pointer (cast to `int64_t`) and returns a non-zero
 * opaque handle token safe to pass through JS/Swift/Kotlin.
 */
int64_t nitro_webrtc_register_audio_bridge(int64_t raw_ptr);

/**
 * Unregisters an opaque handle token previously returned by
 * `nitro_webrtc_register_audio_bridge`. Serialized against `nitro_webrtc_retain_audio_bridge`.
 */
void nitro_webrtc_unregister_audio_bridge(int64_t token);

/**
 * Resolves an opaque handle token back to its registered `NitroAudioBridge*` pointer
 * without acquiring a retain (returns `0` if invalid or unregistered).
 */
int64_t nitro_webrtc_resolve_audio_bridge(int64_t token);

/**
 * Atomically resolves `token` and acquires a strong reference on the registered
 * `NitroAudioBridge` under the registry mutex (preferring `try_retain` when non-NULL,
 * falling back to `retain`). Sets `*out_retained` to `1` if retained, `0` otherwise.
 * Returns `0` if unknown, magic/version/struct_size mismatches, or `try_retain` returns `0`.
 */
int64_t nitro_webrtc_retain_audio_bridge(int64_t token, int* out_retained);

/**
 * Releases a strong reference previously acquired by
 * `nitro_webrtc_retain_audio_bridge` strictly outside the registry mutex.
 */
void nitro_webrtc_release_audio_bridge(int64_t raw_ptr, int was_retained);

#ifdef __cplusplus
}
#endif
