# Consumer ProGuard / R8 rules for nitro-ui-webrtc-screen
# Automatically merged into host apps via :runtime consumerProguardFiles.

-keep class com.margelo.nitro.webrtcscreen.** { *; }
-keep interface com.margelo.nitro.webrtcscreen.** { *; }
-keepclassmembers class com.margelo.nitro.webrtcscreen.ScreenAudioMixerNative {
  public static native long nativeCreate(float);
  public static native long nativeRegisterBridge(long);
  public static native void nativePushPcmI16(long, short[], int, int, int);
  public static native void nativeSetGain(long, float);
  public static native void nativeSetMuted(long, boolean);
  public static native void nativeReset(long);
  public static native void nativeDestroy(long);
}
