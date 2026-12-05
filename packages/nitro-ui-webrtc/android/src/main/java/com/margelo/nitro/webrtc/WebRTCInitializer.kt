package com.margelo.nitro.webrtc

import com.margelo.nitroui.runtime.NitroActivity
import com.margelo.nitroui.runtime.NitroActivityInitializer
import java.lang.ref.WeakReference

/**
 * Automatically invoked by NitroUI's `NitroActivity` on startup (configured via
 * `nitroUI.android.activityInitializer` in `package.json`).
 */
object WebRTCInitializer : NitroActivityInitializer {
  @Volatile
  var currentActivity: WeakReference<NitroActivity>? = null
    private set

  override fun onCreate(activity: NitroActivity) {
    currentActivity = WeakReference(activity)
    WebRTCEngine.initialize(activity.applicationContext)
    WebRTCEngine.warmUpAsync()
  }
}
