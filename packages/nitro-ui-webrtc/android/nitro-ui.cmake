# Expose canonical pure-C SPI headers to NitroWebRTC and any dependent C/C++ packages.
target_include_directories(NitroWebRTC PUBLIC
  "${CMAKE_CURRENT_LIST_DIR}/../spi/c/include"
)

# Compile SPI C runtime entrypoints (nitro_webrtc_spi_version) into NitroWebRTC.
target_sources(NitroWebRTC PRIVATE
  "${CMAKE_CURRENT_LIST_DIR}/../spi/c/NitroWebRTCSPIC.c"
)

# Prevent the linker from dead-stripping the SPI version and opaque FrameCryptor handle
# registry's C (dlsym) and JNI symbols from the static NitroWebRTC archive when linking
# NitroUIRuntime.
target_link_options(NitroUIRuntime PRIVATE
  "-Wl,-u,nitro_webrtc_spi_version"
  "-Wl,-u,nitro_webrtc_register_frame_cryptor_bridge"
  "-Wl,-u,nitro_webrtc_unregister_frame_cryptor_bridge"
  "-Wl,-u,Java_com_margelo_nitro_webrtc_WebRTCEngine_nativeResolveCryptorBridge"
  "-Wl,-u,Java_com_margelo_nitro_webrtc_WebRTCEngine_nativeRetainCryptorBridge"
  "-Wl,-u,Java_com_margelo_nitro_webrtc_WebRTCEngine_nativeReleaseCryptorBridge"
)
