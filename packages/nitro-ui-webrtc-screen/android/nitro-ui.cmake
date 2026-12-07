target_include_directories(NitroWebRTCScreen PRIVATE
  "${CMAKE_CURRENT_LIST_DIR}/../c/include"
)

# Compile the shared pure-C11 real-time screen audio mixer into NitroWebRTCScreen.
target_sources(NitroWebRTCScreen PRIVATE
  "${CMAKE_CURRENT_LIST_DIR}/../c/ScreenAudioMixer.c"
)

# Guard against duplicate compilation if NitroUI's modules.cmake already globbed android/src/main/cpp/*.cpp.
set(_NITRO_SCREEN_AUDIO_JNI "${CMAKE_CURRENT_LIST_DIR}/src/main/cpp/ScreenAudioMixerJNI.cpp")
get_target_property(_NITRO_SCREEN_EXISTING_SOURCES NitroWebRTCScreen SOURCES)
if(NOT _NITRO_SCREEN_EXISTING_SOURCES OR NOT "${_NITRO_SCREEN_AUDIO_JNI}" IN_LIST _NITRO_SCREEN_EXISTING_SOURCES)
  target_sources(NitroWebRTCScreen PRIVATE "${_NITRO_SCREEN_AUDIO_JNI}")
endif()

# Link NitroWebRTC (defined alphabetically before NitroWebRTCScreen in NitroUI's modules.cmake)
# so we inherit NitroWebRTC's PUBLIC spi/c/include headers and link against
# nitro_webrtc_register_audio_bridge / nitro_webrtc_unregister_audio_bridge.
# Uses the plain signature to match NitroWebRTCScreen+autolinking.cmake.
target_link_libraries(NitroWebRTCScreen NitroWebRTC)

# Prevent the linker from dead-stripping ScreenAudioMixer JNI entrypoints from the static
# NitroWebRTCScreen archive when linking NitroUIRuntime.
if(TARGET NitroUIRuntime)
  target_link_options(NitroUIRuntime PRIVATE
    "-Wl,-u,Java_com_margelo_nitro_webrtcscreen_ScreenAudioMixerNative_nativeCreate"
    "-Wl,-u,Java_com_margelo_nitro_webrtcscreen_ScreenAudioMixerNative_nativeRegisterBridge"
    "-Wl,-u,Java_com_margelo_nitro_webrtcscreen_ScreenAudioMixerNative_nativePushPcmI16"
    "-Wl,-u,Java_com_margelo_nitro_webrtcscreen_ScreenAudioMixerNative_nativeSetGain"
    "-Wl,-u,Java_com_margelo_nitro_webrtcscreen_ScreenAudioMixerNative_nativeSetMuted"
    "-Wl,-u,Java_com_margelo_nitro_webrtcscreen_ScreenAudioMixerNative_nativeReset"
    "-Wl,-u,Java_com_margelo_nitro_webrtcscreen_ScreenAudioMixerNative_nativeDestroy"
  )
endif()
