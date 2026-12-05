#include <NitroWebRTCSPI/NitroWebRTCSPI.h>

#if defined(__GNUC__) && __GNUC__ >= 4
__attribute__((visibility("default")))
#endif
uint32_t nitro_webrtc_spi_version(void) {
  return NITRO_WEBRTC_SPI_VERSION;
}
