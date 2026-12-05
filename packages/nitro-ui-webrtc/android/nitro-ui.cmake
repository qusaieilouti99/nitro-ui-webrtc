# Prevent the linker from dead-stripping the opaque FrameCryptor handle registry's
# C (dlsym) and JNI symbols from the static NitroWebRTC archive when linking NitroUIRuntime.
target_link_options(NitroUIRuntime PRIVATE
  "-Wl,-u,nitro_webrtc_register_frame_cryptor_bridge"
  "-Wl,-u,nitro_webrtc_unregister_frame_cryptor_bridge"
  "-Wl,-u,Java_com_margelo_nitro_webrtc_WebRTCEngine_nativeResolveCryptorBridge"
)
