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

/**
 * Registers a native `NitroFrameCryptorBridge*` pointer (cast to `int64_t`) and returns
 * a non-zero opaque handle token safe to pass through JS.
 */
int64_t nitro_webrtc_register_frame_cryptor_bridge(int64_t raw_ptr);

/**
 * Unregisters an opaque handle token previously returned by
 * `nitro_webrtc_register_frame_cryptor_bridge`.
 */
void nitro_webrtc_unregister_frame_cryptor_bridge(int64_t token);

#ifdef __cplusplus
}
#endif
