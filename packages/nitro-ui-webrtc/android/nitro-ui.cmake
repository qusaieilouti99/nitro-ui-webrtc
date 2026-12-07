# Expose canonical pure-C SPI headers to NitroWebRTC and any dependent C/C++ packages.
target_include_directories(NitroWebRTC PUBLIC
  "${CMAKE_CURRENT_LIST_DIR}/../spi/c/include"
)

# Compile canonical pure-C11 SPI runtime & opaque handle registries into NitroWebRTC.
target_sources(NitroWebRTC PRIVATE
  "${CMAKE_CURRENT_LIST_DIR}/../spi/c/NitroWebRTCSPIC.c"
)

# Prevent the linker from dead-stripping the SPI version, opaque FrameCryptor/FrameTransformer
# handle registry C symbols, and JNI bridge entrypoints from the static NitroWebRTC archive
# when linking NitroUIRuntime.
target_link_options(NitroUIRuntime PRIVATE
  "-Wl,-u,nitro_webrtc_spi_version"
  "-Wl,-u,nitro_webrtc_register_frame_cryptor_bridge"
  "-Wl,-u,nitro_webrtc_unregister_frame_cryptor_bridge"
  "-Wl,-u,nitro_webrtc_resolve_frame_cryptor_bridge"
  "-Wl,-u,nitro_webrtc_retain_frame_cryptor_bridge"
  "-Wl,-u,nitro_webrtc_release_frame_cryptor_bridge"
  "-Wl,-u,nitro_webrtc_register_frame_transformer_bridge"
  "-Wl,-u,nitro_webrtc_unregister_frame_transformer_bridge"
  "-Wl,-u,nitro_webrtc_resolve_frame_transformer_bridge"
  "-Wl,-u,nitro_webrtc_retain_frame_transformer_bridge"
  "-Wl,-u,nitro_webrtc_release_frame_transformer_bridge"
  "-Wl,-u,nitro_webrtc_register_audio_bridge"
  "-Wl,-u,nitro_webrtc_unregister_audio_bridge"
  "-Wl,-u,nitro_webrtc_resolve_audio_bridge"
  "-Wl,-u,nitro_webrtc_retain_audio_bridge"
  "-Wl,-u,nitro_webrtc_release_audio_bridge"
  "-Wl,-u,nitro_webrtc_attach_audio_stage"
  "-Wl,-u,nitro_webrtc_detach_audio_stage"
  "-Wl,-u,nitro_webrtc_audio_stage_count"
  "-Wl,-u,nitro_webrtc_get_composite_audio_bridge_ptr"
  "-Wl,-u,Java_com_margelo_nitro_webrtc_WebRTCEngine_nativeResolveCryptorBridge"
  "-Wl,-u,Java_com_margelo_nitro_webrtc_WebRTCEngine_nativeRetainCryptorBridge"
  "-Wl,-u,Java_com_margelo_nitro_webrtc_WebRTCEngine_nativeReleaseCryptorBridge"
  "-Wl,-u,Java_com_margelo_nitro_webrtc_WebRTCEngine_nativeResolveTransformerBridge"
  "-Wl,-u,Java_com_margelo_nitro_webrtc_WebRTCEngine_nativeRetainTransformerBridge"
  "-Wl,-u,Java_com_margelo_nitro_webrtc_WebRTCEngine_nativeReleaseTransformerBridge"
  "-Wl,-u,Java_com_margelo_nitro_webrtc_WebRTCEngine_nativeRegisterAudioBridge"
  "-Wl,-u,Java_com_margelo_nitro_webrtc_WebRTCEngine_nativeUnregisterAudioBridge"
  "-Wl,-u,Java_com_margelo_nitro_webrtc_WebRTCEngine_nativeResolveAudioBridge"
  "-Wl,-u,Java_com_margelo_nitro_webrtc_WebRTCEngine_nativeRetainAudioBridge"
  "-Wl,-u,Java_com_margelo_nitro_webrtc_WebRTCEngine_nativeReleaseAudioBridge"
  "-Wl,-u,Java_com_margelo_nitro_webrtc_WebRTCEngine_nativeAttachAudioStage"
  "-Wl,-u,Java_com_margelo_nitro_webrtc_WebRTCEngine_nativeDetachAudioStage"
  "-Wl,-u,Java_com_margelo_nitro_webrtc_WebRTCEngine_nativeGetCompositeAudioBridgePtr"
)
