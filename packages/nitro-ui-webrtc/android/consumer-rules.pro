# Consumer ProGuard / R8 rules for nitro-ui-webrtc
# Automatically merged into host apps via :runtime consumerProguardFiles.

# Keep upstream Chromium WebRTC Java/JNI classes and @CalledByNative entrypoints.
-keep class org.webrtc.** { *; }
-keep interface org.webrtc.** { *; }
-keep @org.webrtc.CalledByNative class * { *; }
-keepclassmembers class * {
  @org.webrtc.CalledByNative <methods>;
  @org.webrtc.CalledByNative <fields>;
}

# Explicitly preserve ABI-stable NitroFrameCryptorBridge E2EE JNI hooks and reflection targets.
-keepclassmembers class org.webrtc.RtpSender {
  public void setNitroFrameEncryptorBridge(long);
}
-keepclassmembers class org.webrtc.RtpReceiver {
  public void setNitroFrameDecryptorBridge(long);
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
}
