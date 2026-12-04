package com.margelo.nitro.webrtc

import android.content.Context
import android.media.AudioDeviceCallback
import android.media.AudioDeviceInfo
import android.media.AudioManager
import android.os.Build
import com.margelo.nitro.core.Callback
import com.margelo.nitro.core.Promise
import com.margelo.nitro.core.callAndForget

class HybridAudioSession : HybridAudioSessionSpec() {
  companion object : HybridAudioSessionSpec.Companion {
    private val lock = Any()
    private var nextListenerId = 1L
    private val routeListeners = LinkedHashMap<Long, Callback<(Array<AudioRoute>) -> Unit>>()
    private var deviceCallback: AudioDeviceCallback? = null
    @Volatile private var manualAudioSession = false

    private fun audioManager(): AudioManager {
      return WebRTCEngine.requireContext().getSystemService(Context.AUDIO_SERVICE) as AudioManager
    }

    override fun configure(config: AudioSessionConfig): Promise<Unit> {
      return Promise.parallel(WebRTCEngine.audioExecutor) {
        manualAudioSession = config.manualAudioSession ?: false
        if (manualAudioSession) return@parallel

        val am = audioManager()
        val mode = config.mode ?: AudioSessionMode.VIDEO_CHAT
        am.mode = when (mode) {
          AudioSessionMode.VOICE_CHAT, AudioSessionMode.VIDEO_CHAT ->
            AudioManager.MODE_IN_COMMUNICATION
          AudioSessionMode.MEDIA, AudioSessionMode.AMBIENT ->
            AudioManager.MODE_NORMAL
        }

        val defaultSpeaker = config.defaultToSpeaker ?: (mode == AudioSessionMode.VIDEO_CHAT)
        if (defaultSpeaker) {
          applySpeakerRoute(am, true)
        }
      }
    }

    override fun setActive(active: Boolean): Promise<Unit> {
      return Promise.parallel(WebRTCEngine.audioExecutor) {
        if (manualAudioSession) return@parallel
        val am = audioManager()
        am.mode = if (active) AudioManager.MODE_IN_COMMUNICATION else AudioManager.MODE_NORMAL
      }
    }

    override fun getAvailableRoutes(): Array<AudioRoute> {
      return computeRoutes(audioManager())
    }

    override fun selectRoute(kind: AudioRouteKind): Promise<Unit> {
      return Promise.parallel(WebRTCEngine.audioExecutor) {
        val am = audioManager()
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
          val targetType = when (kind) {
            AudioRouteKind.SPEAKER -> AudioDeviceInfo.TYPE_BUILTIN_SPEAKER
            AudioRouteKind.EARPIECE -> AudioDeviceInfo.TYPE_BUILTIN_EARPIECE
            AudioRouteKind.BLUETOOTH -> AudioDeviceInfo.TYPE_BLUETOOTH_SCO
            AudioRouteKind.WIRED -> AudioDeviceInfo.TYPE_WIRED_HEADSET
            AudioRouteKind.UNKNOWN -> AudioDeviceInfo.TYPE_BUILTIN_SPEAKER
          }
          val target = am.availableCommunicationDevices.firstOrNull { it.type == targetType }
            ?: if (kind == AudioRouteKind.WIRED) {
              am.availableCommunicationDevices.firstOrNull {
                it.type == AudioDeviceInfo.TYPE_WIRED_HEADPHONES || it.type == AudioDeviceInfo.TYPE_USB_HEADSET
              }
            } else null

          if (target != null) {
            am.setCommunicationDevice(target)
          } else if (kind == AudioRouteKind.EARPIECE) {
            am.clearCommunicationDevice()
          }
        } else {
          when (kind) {
            AudioRouteKind.SPEAKER -> applySpeakerRoute(am, true)
            AudioRouteKind.EARPIECE, AudioRouteKind.WIRED, AudioRouteKind.UNKNOWN -> applySpeakerRoute(am, false)
            AudioRouteKind.BLUETOOTH -> {
              @Suppress("DEPRECATION")
              am.startBluetoothSco()
              @Suppress("DEPRECATION")
              am.isBluetoothScoOn = true
            }
          }
        }
      }
    }

    override fun addOnRouteChangeListener(
      listener: Callback<(Array<AudioRoute>) -> Unit>
    ): ListenerSubscription {
      val id: Long
      synchronized(lock) {
        id = nextListenerId++
        routeListeners[id] = listener
        ensureDeviceCallbackLocked()
      }
      return ListenerSubscription(Callback.native {
        synchronized(lock) {
          routeListeners.remove(id)
          if (routeListeners.isEmpty()) {
            deviceCallback?.let { cb ->
              audioManager().unregisterAudioDeviceCallback(cb)
            }
            deviceCallback = null
          }
        }
      })
    }

    private fun ensureDeviceCallbackLocked() {
      if (deviceCallback != null) return
      val am = audioManager()
      val cb = object : AudioDeviceCallback() {
        override fun onAudioDevicesAdded(addedDevices: Array<out AudioDeviceInfo>?) {
          notifyRouteListeners(am)
        }
        override fun onAudioDevicesRemoved(removedDevices: Array<out AudioDeviceInfo>?) {
          notifyRouteListeners(am)
        }
      }
      deviceCallback = cb
      am.registerAudioDeviceCallback(cb, null)
    }

    private fun notifyRouteListeners(am: AudioManager) {
      val routes = computeRoutes(am)
      val listeners = synchronized(lock) { routeListeners.values.toList() }
      listeners.forEach { it.callAndForget(routes) }
    }

    @Suppress("DEPRECATION")
    private fun applySpeakerRoute(am: AudioManager, speaker: Boolean) {
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
        if (speaker) {
          am.availableCommunicationDevices
            .firstOrNull { it.type == AudioDeviceInfo.TYPE_BUILTIN_SPEAKER }
            ?.let { am.setCommunicationDevice(it) }
        } else {
          am.clearCommunicationDevice()
        }
      } else {
        am.isSpeakerphoneOn = speaker
      }
    }

    @Suppress("DEPRECATION")
    private fun computeRoutes(am: AudioManager): Array<AudioRoute> {
      val activeType: Int? = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
        am.communicationDevice?.type
      } else if (am.isSpeakerphoneOn) {
        AudioDeviceInfo.TYPE_BUILTIN_SPEAKER
      } else {
        AudioDeviceInfo.TYPE_BUILTIN_EARPIECE
      }

      val routes = ArrayList<AudioRoute>()
      routes.add(
        AudioRoute(
          id = "speaker",
          name = "Speaker",
          kind = AudioRouteKind.SPEAKER,
          isActive = activeType == AudioDeviceInfo.TYPE_BUILTIN_SPEAKER
        )
      )
      routes.add(
        AudioRoute(
          id = "earpiece",
          name = "Earpiece",
          kind = AudioRouteKind.EARPIECE,
          isActive = activeType == AudioDeviceInfo.TYPE_BUILTIN_EARPIECE
        )
      )

      for (device in am.getDevices(AudioManager.GET_DEVICES_OUTPUTS)) {
        when (device.type) {
          AudioDeviceInfo.TYPE_BLUETOOTH_SCO, AudioDeviceInfo.TYPE_BLUETOOTH_A2DP -> {
            routes.add(
              AudioRoute(
                id = "bt-${device.id}",
                name = device.productName?.toString() ?: "Bluetooth",
                kind = AudioRouteKind.BLUETOOTH,
                isActive = activeType == device.type
              )
            )
          }
          AudioDeviceInfo.TYPE_WIRED_HEADSET, AudioDeviceInfo.TYPE_WIRED_HEADPHONES, AudioDeviceInfo.TYPE_USB_HEADSET -> {
            routes.add(
              AudioRoute(
                id = "wired-${device.id}",
                name = device.productName?.toString() ?: "Wired Headset",
                kind = AudioRouteKind.WIRED,
                isActive = activeType == device.type
              )
            )
          }
        }
      }

      return routes.toTypedArray()
    }
  }
}
