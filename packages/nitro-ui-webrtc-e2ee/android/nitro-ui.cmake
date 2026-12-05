target_include_directories(NitroWebRTCE2EE PRIVATE "${CMAKE_CURRENT_LIST_DIR}/../cpp/include")

# Link NitroWebRTC (defined alphabetically before NitroWebRTCE2EE in NitroUI's modules.cmake)
# so NitroWebRTCE2EE inherits NitroWebRTC's PUBLIC spi/c/include search path and links directly
# against nitro_webrtc_register_frame_cryptor_bridge / nitro_webrtc_unregister_frame_cryptor_bridge.
# Uses the plain signature to match NitroWebRTCE2EE+autolinking.cmake and modules.cmake
# (CMake forbids mixing plain and keyword target_link_libraries signatures on a single target).
target_link_libraries(NitroWebRTCE2EE NitroWebRTC)
