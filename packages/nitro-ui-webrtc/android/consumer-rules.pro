# Consumer ProGuard / R8 rules for nitro-ui-webrtc
# Automatically merged into host apps via :runtime consumerProguardFiles.

# Keep upstream Chromium WebRTC Java/JNI classes, jni_zero stubs, J.N native dispatchers, and @CalledByNative entrypoints.
-keep class J.N { *; }
-keep class org.webrtc.** { *; }
-keep interface org.webrtc.** { *; }
-keep class org.jni_zero.** { *; }
-keep interface org.jni_zero.** { *; }
-keep @org.webrtc.CalledByNative class * { *; }
-keep @org.jni_zero.CalledByNative class * { *; }
-keepclassmembers class * {
  @org.webrtc.CalledByNative <methods>;
  @org.webrtc.CalledByNative <fields>;
  @org.webrtc.CalledByNativeUnchecked <methods>;
  @org.jni_zero.CalledByNative <methods>;
  @org.jni_zero.CalledByNative <fields>;
  @org.jni_zero.CalledByNativeUnchecked <methods>;
}

# Explicitly preserve ABI-stable FrameCryptor & FrameTransformer JNI hooks and reflection targets.
-keepclassmembers class org.webrtc.RtpSender {
  public void setNitroFrameEncryptorBridge(long);
  public void setNativeFrameTransformerPointer(long);
}
-keepclassmembers class org.webrtc.RtpReceiver {
  public void setNitroFrameDecryptorBridge(long);
  public void setNativeFrameTransformerPointer(long);
}
-keepclassmembers class org.webrtc.PeerConnectionFactory {
  public void setNitroAudioBridgePointer(long);
}
-keepclassmembers class org.webrtc.RtpParameters$Encoding {
  public java.lang.String scalabilityMode;
}

# Keep Nitro WebRTC HybridObjects, JNI bridges, and activity initializer entrypoints.
-keep class com.margelo.nitro.webrtc.** { *; }
-keep interface com.margelo.nitro.webrtc.** { *; }
-keepclassmembers class com.margelo.nitro.webrtc.WebRTCEngine {
  private static native long nativeResolveCryptorBridge(long);
  private static native long nativeRetainCryptorBridge(long, boolean[]);
  private static native void nativeReleaseCryptorBridge(long, boolean);
  private static native long nativeResolveTransformerBridge(long);
  private static native long nativeRetainTransformerBridge(long, boolean[]);
  private static native void nativeReleaseTransformerBridge(long, boolean);
  private static native long nativeRegisterAudioBridge(long);
  private static native void nativeUnregisterAudioBridge(long);
  private static native long nativeResolveAudioBridge(long);
  private static native long nativeRetainAudioBridge(long, boolean[]);
  private static native void nativeReleaseAudioBridge(long, boolean);
  private static native boolean nativeAttachAudioStage(java.lang.String, int, long);
  private static native void nativeDetachAudioStage(java.lang.String);
  private static native long nativeGetCompositeAudioBridgePtr();
}
