target_include_directories(NitroWebRTCE2EE PRIVATE "${CMAKE_CURRENT_LIST_DIR}/../cpp/include")
if(DEFINED MBEDTLS_INCLUDE_DIRS)
  target_include_directories(NitroWebRTCE2EE PRIVATE "${MBEDTLS_INCLUDE_DIRS}")
endif()

# Link NitroWebRTC (defined alphabetically before NitroWebRTCE2EE in NitroUI's modules.cmake)
# so NitroWebRTCE2EE inherits NitroWebRTC's PUBLIC spi/c/include search path and links directly
# against nitro_webrtc_register_frame_cryptor_bridge / nitro_webrtc_unregister_frame_cryptor_bridge.
# Also link mbedcrypto (provided by nitro-networking's in-tree mbedTLS 3.6.5 build) for audited
# AES-GCM, SHA-256/512, HMAC, and HKDF primitives on Android NDK.
# Uses the plain signature to match NitroWebRTCE2EE+autolinking.cmake and modules.cmake
# (CMake forbids mixing plain and keyword target_link_libraries signatures on a single target).
target_link_libraries(NitroWebRTCE2EE NitroWebRTC)
if(TARGET mbedcrypto)
  target_link_libraries(NitroWebRTCE2EE mbedcrypto)
else()
  message(FATAL_ERROR
    "nitro-ui-webrtc-e2ee on Android requires the `mbedcrypto` CMake target (mbedTLS 3.6.5) "
    "provided by `nitro-networking` (>=0.3.0). Install `nitro-networking` in your NitroUI app "
    "and re-run `nitro-ui prepare`."
  )
endif()
