target_include_directories(NitroWebRTCE2EE PRIVATE "${CMAKE_CURRENT_LIST_DIR}/../cpp/include")

# Exclude host-only C++ unit tests from Android production static library builds.
get_target_property(_nitro_e2ee_sources NitroWebRTCE2EE SOURCES)
if(_nitro_e2ee_sources)
  list(FILTER _nitro_e2ee_sources EXCLUDE REGEX "/cpp/test/")
  set_target_properties(NitroWebRTCE2EE PROPERTIES SOURCES "${_nitro_e2ee_sources}")
endif()
