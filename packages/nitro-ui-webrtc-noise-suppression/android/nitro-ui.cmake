target_include_directories(NitroWebRTCNoiseSuppression PRIVATE "${CMAKE_CURRENT_LIST_DIR}/../cpp/include")

# Link NitroWebRTC (defined alphabetically before NitroWebRTCNoiseSuppression in NitroUI's
# modules.cmake) so we inherit NitroWebRTC's PUBLIC spi/c/include headers and link directly
# against nitro_webrtc_register_audio_bridge / nitro_webrtc_unregister_audio_bridge.
# Uses the plain signature to match NitroWebRTCNoiseSuppression+autolinking.cmake.
target_link_libraries(NitroWebRTCNoiseSuppression NitroWebRTC)

# Optional DeepFilterNet3 (`libdf.a` staticlib preferred, or `libdf.so` / `libdeep_filter.so` fallback).
# Supply prebuilt ABI libraries at `android/libs/${ANDROID_ABI}/libdf.a` (or pass
# `-DNITRO_DEEPFILTERNET_LIB_DIR=/path/to/android-libs`) to enable DeepFilterNet3 on Android.
set(_NITRO_DF_STATIC "")
set(_NITRO_DF_SHARED "")

if(DEFINED NITRO_DEEPFILTERNET_LIB_DIR AND EXISTS "${NITRO_DEEPFILTERNET_LIB_DIR}/${ANDROID_ABI}/libdf.a")
  set(_NITRO_DF_STATIC "${NITRO_DEEPFILTERNET_LIB_DIR}/${ANDROID_ABI}/libdf.a")
elseif(EXISTS "${CMAKE_CURRENT_LIST_DIR}/libs/${ANDROID_ABI}/libdf.a")
  set(_NITRO_DF_STATIC "${CMAKE_CURRENT_LIST_DIR}/libs/${ANDROID_ABI}/libdf.a")
elseif(DEFINED NITRO_DEEPFILTERNET_LIB_DIR AND EXISTS "${NITRO_DEEPFILTERNET_LIB_DIR}/${ANDROID_ABI}/libdf.so")
  set(_NITRO_DF_SHARED "${NITRO_DEEPFILTERNET_LIB_DIR}/${ANDROID_ABI}/libdf.so")
elseif(DEFINED NITRO_DEEPFILTERNET_LIB_DIR AND EXISTS "${NITRO_DEEPFILTERNET_LIB_DIR}/${ANDROID_ABI}/libdeep_filter.so")
  set(_NITRO_DF_SHARED "${NITRO_DEEPFILTERNET_LIB_DIR}/${ANDROID_ABI}/libdeep_filter.so")
elseif(EXISTS "${CMAKE_CURRENT_LIST_DIR}/jniLibs/${ANDROID_ABI}/libdf.so")
  set(_NITRO_DF_SHARED "${CMAKE_CURRENT_LIST_DIR}/jniLibs/${ANDROID_ABI}/libdf.so")
elseif(EXISTS "${CMAKE_CURRENT_LIST_DIR}/jniLibs/${ANDROID_ABI}/libdeep_filter.so")
  set(_NITRO_DF_SHARED "${CMAKE_CURRENT_LIST_DIR}/jniLibs/${ANDROID_ABI}/libdeep_filter.so")
endif()

if(NOT _NITRO_DF_STATIC STREQUAL "")
  add_library(nitro_deep_filter STATIC IMPORTED)
  set_target_properties(nitro_deep_filter PROPERTIES IMPORTED_LOCATION "${_NITRO_DF_STATIC}")
  target_compile_definitions(NitroWebRTCNoiseSuppression PRIVATE NITRO_NS_USE_DEEPFILTERNET=1)
  target_link_libraries(NitroWebRTCNoiseSuppression nitro_deep_filter m dl log)
  # Keep Rust/tract internal symbols out of the shared library's dynamic symbol table
  # (prevents ~20 MB of .dynstr/.dynsym bloat and avoids symbol collisions with other Rust libs).
  target_link_options(NitroWebRTCNoiseSuppression INTERFACE "-Wl,--exclude-libs,libdf.a")
elseif(NOT _NITRO_DF_SHARED STREQUAL "")
  add_library(nitro_deep_filter SHARED IMPORTED)
  set_target_properties(nitro_deep_filter PROPERTIES IMPORTED_LOCATION "${_NITRO_DF_SHARED}")
  target_compile_definitions(NitroWebRTCNoiseSuppression PRIVATE NITRO_NS_USE_DEEPFILTERNET=1)
  target_link_libraries(NitroWebRTCNoiseSuppression nitro_deep_filter)
endif()
