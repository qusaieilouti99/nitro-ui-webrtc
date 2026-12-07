# Keep Nitro VideoProcessor JNI bindings under R8 (ML Kit bundles its own consumer rules).
-keep class com.margelo.nitro.webrtcprocessors.** { *; }
