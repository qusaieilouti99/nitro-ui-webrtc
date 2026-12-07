package com.margelo.nitro.webrtc

import android.content.Context
import android.media.AudioAttributes
import android.media.AudioDeviceCallback
import android.media.AudioDeviceInfo
import android.media.AudioFocusRequest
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
    private var commDeviceListener: Any? = null
    private var audioFocusRequest: AudioFocusRequest? = null
    private var legacyFocusListener: AudioManager.OnAudioFocusChangeListener? = null

    @Volatile private var manualAudioSession = false
    @Volatile private var allowBluetooth = true
    @Volatile private var configuredMode: AudioSessionMode = AudioSessionMode.VIDEO_CHAT
    @Volatile private var isSessionActive = false
    @Volatile private var hadTransientFocusLoss = false
    @Volatile private var savedPreLossSpeakerphone = false
    @Volatile private var savedPreLossBluetoothSco = false
    @Volatile private var savedPreLossCommDeviceId: Int? = null

    private fun audioManager(): AudioManager {
      return WebRTCEngine.requireContext().getSystemService(Context.AUDIO_SERVICE) as AudioManager
    }

    override fun configure(config: AudioSessionConfig): Promise<Unit> {
      return Promise.parallel(WebRTCEngine.audioExecutor) {
        val manual = config.manualAudioSession ?: false
        val btAllowed = config.allowBluetooth ?: true
        val mode = config.mode ?: AudioSessionMode.VIDEO_CHAT

        manualAudioSession = manual
        allowBluetooth = btAllowed
        configuredMode = mode

        if (manual) return@parallel

        val am = audioManager()
        am.mode = when (mode) {
          AudioSessionMode.VOICE_CHAT, AudioSessionMode.VIDEO_CHAT ->
            AudioManager.MODE_IN_COMMUNICATION
          AudioSessionMode.MEDIA, AudioSessionMode.AMBIENT ->
            AudioManager.MODE_NORMAL
        }

        if (!btAllowed) {
          clearBluetoothIfActive(am)
        }

        val defaultSpeaker = config.defaultToSpeaker ?: (mode == AudioSessionMode.VIDEO_CHAT)
        applySpeakerRoute(am, defaultSpeaker)
      }
    }

    @Suppress("DEPRECATION")
    override fun setActive(active: Boolean): Promise<Unit> {
      return Promise.parallel(WebRTCEngine.audioExecutor) {
        if (manualAudioSession) return@parallel
        val am = audioManager()
        if (active) {
          val mode = configuredMode
          val focusResult = requestFocus(am, mode)
          if (focusResult != AudioManager.AUDIOFOCUS_REQUEST_GRANTED) {
            isSessionActive = false
            hadTransientFocusLoss = false
            throw IllegalStateException(
              "Audio focus request was denied by Android AudioManager (result=$focusResult)."
            )
          }
          isSessionActive = true
          hadTransientFocusLoss = false
          am.mode = when (mode) {
            AudioSessionMode.VOICE_CHAT, AudioSessionMode.VIDEO_CHAT ->
              AudioManager.MODE_IN_COMMUNICATION
            AudioSessionMode.MEDIA, AudioSessionMode.AMBIENT ->
              AudioManager.MODE_NORMAL
          }
        } else {
          isSessionActive = false
          hadTransientFocusLoss = false
          savedPreLossCommDeviceId = null
          savedPreLossSpeakerphone = false
          savedPreLossBluetoothSco = false
          if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            am.clearCommunicationDevice()
          } else {
            stopBluetoothScoPreS(am)
            am.isSpeakerphoneOn = false
          }
          abandonFocus(am)
          am.mode = AudioManager.MODE_NORMAL
        }
      }
    }

    override fun getAvailableRoutes(): Array<AudioRoute> {
      return computeRoutes(audioManager())
    }

    @Suppress("DEPRECATION")
    override fun selectRoute(kind: AudioRouteKind): Promise<Unit> {
      return Promise.parallel(WebRTCEngine.audioExecutor) {
        // When Telecom / ConnectionService owns audio routing, do not override it.
        if (manualAudioSession) return@parallel

        val am = audioManager()
        if (kind == AudioRouteKind.BLUETOOTH && !allowBluetooth) {
          return@parallel
        }

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
          val commDevices = am.availableCommunicationDevices
          val target: AudioDeviceInfo? = when (kind) {
            AudioRouteKind.SPEAKER ->
              commDevices.firstOrNull { it.type == AudioDeviceInfo.TYPE_BUILTIN_SPEAKER }
            AudioRouteKind.EARPIECE ->
              commDevices.firstOrNull { it.type == AudioDeviceInfo.TYPE_BUILTIN_EARPIECE }
            AudioRouteKind.BLUETOOTH ->
              findPreferredBluetoothDevice(commDevices)
            AudioRouteKind.WIRED ->
              commDevices.firstOrNull {
                it.type == AudioDeviceInfo.TYPE_WIRED_HEADSET ||
                  it.type == AudioDeviceInfo.TYPE_WIRED_HEADPHONES ||
                  it.type == AudioDeviceInfo.TYPE_USB_HEADSET
              }
            AudioRouteKind.UNKNOWN ->
              null
          }

          if (target != null) {
            am.setCommunicationDevice(target)
          } else if (kind == AudioRouteKind.EARPIECE || kind == AudioRouteKind.UNKNOWN) {
            am.clearCommunicationDevice()
          }
        } else {
          when (kind) {
            AudioRouteKind.SPEAKER -> {
              stopBluetoothScoPreS(am)
              am.isSpeakerphoneOn = true
            }
            AudioRouteKind.EARPIECE, AudioRouteKind.WIRED, AudioRouteKind.UNKNOWN -> {
              stopBluetoothScoPreS(am)
              am.isSpeakerphoneOn = false
            }
            AudioRouteKind.BLUETOOTH -> {
              am.isSpeakerphoneOn = false
              am.startBluetoothSco()
              am.isBluetoothScoOn = true
            }
          }
        }
      }
    }

    @Suppress("DEPRECATION")
    override fun selectRouteById(routeId: String): Promise<Unit> {
      if (routeId == "speaker") {
        return selectRoute(AudioRouteKind.SPEAKER)
      }
      if (routeId == "earpiece") {
        return selectRoute(AudioRouteKind.EARPIECE)
      }

      return Promise.parallel(WebRTCEngine.audioExecutor) {
        if (manualAudioSession) return@parallel
        val am = audioManager()

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
          val target = am.availableCommunicationDevices.firstOrNull { device ->
            routeId == "bt-${device.id}" ||
              routeId == "wired-${device.id}" ||
              routeId == device.id.toString()
          } ?: throw IllegalArgumentException("Audio route '$routeId' is not currently available.")

          if (isCommunicationBluetoothType(target.type) && !allowBluetooth) {
            throw IllegalStateException(
              "Cannot select Bluetooth route '$routeId' while allowBluetooth is disabled."
            )
          }
          am.setCommunicationDevice(target)
        } else {
          val outputs = am.getDevices(AudioManager.GET_DEVICES_OUTPUTS)
          val matched = outputs.firstOrNull { device ->
            routeId == "bt-${device.id}" ||
              routeId == "wired-${device.id}" ||
              routeId == device.id.toString()
          } ?: throw IllegalArgumentException("Audio route '$routeId' is not currently available.")

          when {
            isCommunicationBluetoothType(matched.type) -> {
              if (!allowBluetooth) {
                throw IllegalStateException(
                  "Cannot select Bluetooth route '$routeId' while allowBluetooth is disabled."
                )
              }
              am.isSpeakerphoneOn = false
              am.startBluetoothSco()
              am.isBluetoothScoOn = true
            }
            matched.type == AudioDeviceInfo.TYPE_WIRED_HEADSET ||
              matched.type == AudioDeviceInfo.TYPE_WIRED_HEADPHONES ||
              matched.type == AudioDeviceInfo.TYPE_USB_HEADSET -> {
              stopBluetoothScoPreS(am)
              am.isSpeakerphoneOn = false
            }
            matched.type == AudioDeviceInfo.TYPE_BUILTIN_SPEAKER -> {
              stopBluetoothScoPreS(am)
              am.isSpeakerphoneOn = true
            }
            else -> {
              stopBluetoothScoPreS(am)
              am.isSpeakerphoneOn = false
            }
          }
        }
      }
    }

    override fun addOnRouteChangeListener(
      listener: Callback<(Array<AudioRoute>) -> Unit>
    ): ListenerSubscription {
      val id: Long
      val callbackToRegister: AudioDeviceCallback?
      val commListenerToRegister: Any?

      synchronized(lock) {
        id = nextListenerId++
        routeListeners[id] = listener
        if (deviceCallback == null) {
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
          callbackToRegister = cb
        } else {
          callbackToRegister = null
        }

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S && commDeviceListener == null) {
          val am = audioManager()
          val cl = AudioManager.OnCommunicationDeviceChangedListener {
            notifyRouteListeners(am)
          }
          commDeviceListener = cl
          commListenerToRegister = cl
        } else {
          commListenerToRegister = null
        }
      }

      if (callbackToRegister != null || commListenerToRegister != null) {
        val am = audioManager()
        callbackToRegister?.let { am.registerAudioDeviceCallback(it, null) }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S && commListenerToRegister != null) {
          am.addOnCommunicationDeviceChangedListener(
            WebRTCEngine.audioExecutor,
            commListenerToRegister as AudioManager.OnCommunicationDeviceChangedListener
          )
        }
      }

      return ListenerSubscription(Callback.native {
        val callbackToUnregister: AudioDeviceCallback?
        val commListenerToUnregister: Any?
        synchronized(lock) {
          routeListeners.remove(id)
          if (routeListeners.isEmpty()) {
            callbackToUnregister = deviceCallback
            deviceCallback = null
            commListenerToUnregister = commDeviceListener
            commDeviceListener = null
          } else {
            callbackToUnregister = null
            commListenerToUnregister = null
          }
        }
        if (callbackToUnregister != null || commListenerToUnregister != null) {
          val am = audioManager()
          callbackToUnregister?.let { am.unregisterAudioDeviceCallback(it) }
          if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S && commListenerToUnregister != null) {
            am.removeOnCommunicationDeviceChangedListener(
              commListenerToUnregister as AudioManager.OnCommunicationDeviceChangedListener
            )
          }
        }
      })
    }

    override fun isNativeAudioProcessingSupported(): Boolean {
      return WebRTCEngine.supportsNativeAudioProcessing
    }

    override fun setNativeAudioBridge(handle: Long) {
      // Attaches/detaches stage "default" at NitroAudioStage.DENOISE (200), preserving other stages.
      WebRTCEngine.setNativeAudioBridge(handle)
    }

    private fun notifyRouteListeners(am: AudioManager) {
      val routes = computeRoutes(am)
      val listeners = synchronized(lock) { routeListeners.values.toList() }
      listeners.forEach { it.callAndForget(routes) }
    }

    @Suppress("DEPRECATION")
    private fun requestFocus(am: AudioManager, mode: AudioSessionMode): Int {
      val focusListener = AudioManager.OnAudioFocusChangeListener { focusChange ->
        handleAudioFocusChange(focusChange)
      }
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
        val isComm = mode == AudioSessionMode.VOICE_CHAT || mode == AudioSessionMode.VIDEO_CHAT
        val attrs = AudioAttributes.Builder()
          .setUsage(
            if (isComm) AudioAttributes.USAGE_VOICE_COMMUNICATION else AudioAttributes.USAGE_MEDIA
          )
          .setContentType(
            if (isComm) AudioAttributes.CONTENT_TYPE_SPEECH else AudioAttributes.CONTENT_TYPE_MUSIC
          )
          .build()
        val request = AudioFocusRequest.Builder(
          if (isComm) AudioManager.AUDIOFOCUS_GAIN_TRANSIENT else AudioManager.AUDIOFOCUS_GAIN
        )
          .setAudioAttributes(attrs)
          .setAcceptsDelayedFocusGain(false)
          .setOnAudioFocusChangeListener(focusListener)
          .build()

        val previous = synchronized(lock) {
          val old = audioFocusRequest
          audioFocusRequest = request
          old
        }
        if (previous != null) {
          try {
            am.abandonAudioFocusRequest(previous)
          } catch (_: Throwable) {
          }
        }
        val result = am.requestAudioFocus(request)
        if (result != AudioManager.AUDIOFOCUS_REQUEST_GRANTED) {
          synchronized(lock) {
            if (audioFocusRequest === request) {
              audioFocusRequest = null
            }
          }
        }
        return result
      } else {
        val stream = if (mode == AudioSessionMode.VOICE_CHAT || mode == AudioSessionMode.VIDEO_CHAT) {
          AudioManager.STREAM_VOICE_CALL
        } else {
          AudioManager.STREAM_MUSIC
        }
        synchronized(lock) { legacyFocusListener = focusListener }
        val result = am.requestAudioFocus(focusListener, stream, AudioManager.AUDIOFOCUS_GAIN_TRANSIENT)
        if (result != AudioManager.AUDIOFOCUS_REQUEST_GRANTED) {
          synchronized(lock) {
            if (legacyFocusListener === focusListener) {
              legacyFocusListener = null
            }
          }
        }
        return result
      }
    }

    @Suppress("DEPRECATION")
    private fun handleAudioFocusChange(focusChange: Int) {
      WebRTCEngine.audioExecutor.execute {
        if (manualAudioSession) return@execute
        val am = try {
          audioManager()
        } catch (_: Throwable) {
          return@execute
        }

        when (focusChange) {
          AudioManager.AUDIOFOCUS_LOSS -> {
            isSessionActive = false
            hadTransientFocusLoss = false
            savedPreLossCommDeviceId = null
            savedPreLossSpeakerphone = false
            savedPreLossBluetoothSco = false
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
              try {
                am.clearCommunicationDevice()
              } catch (_: Throwable) {
              }
            } else {
              stopBluetoothScoPreS(am)
              am.isSpeakerphoneOn = false
            }
            abandonFocus(am)
            am.mode = AudioManager.MODE_NORMAL
            notifyRouteListeners(am)
          }
          AudioManager.AUDIOFOCUS_LOSS_TRANSIENT,
          AudioManager.AUDIOFOCUS_LOSS_TRANSIENT_CAN_DUCK -> {
            if (!isSessionActive) return@execute
            if (!hadTransientFocusLoss) {
              if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                savedPreLossCommDeviceId = am.communicationDevice?.id
              } else {
                savedPreLossSpeakerphone = am.isSpeakerphoneOn
                savedPreLossBluetoothSco = am.isBluetoothScoOn
              }
            }
            hadTransientFocusLoss = true
            if (focusChange == AudioManager.AUDIOFOCUS_LOSS_TRANSIENT) {
              if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                try {
                  am.clearCommunicationDevice()
                } catch (_: Throwable) {
                }
              } else {
                stopBluetoothScoPreS(am)
              }
              am.mode = AudioManager.MODE_NORMAL
            }
            notifyRouteListeners(am)
          }
          AudioManager.AUDIOFOCUS_GAIN -> {
            if (!isSessionActive || !hadTransientFocusLoss) return@execute
            hadTransientFocusLoss = false
            val mode = configuredMode
            am.mode = when (mode) {
              AudioSessionMode.VOICE_CHAT, AudioSessionMode.VIDEO_CHAT ->
                AudioManager.MODE_IN_COMMUNICATION
              AudioSessionMode.MEDIA, AudioSessionMode.AMBIENT ->
                AudioManager.MODE_NORMAL
            }
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
              val restoreId = savedPreLossCommDeviceId
              savedPreLossCommDeviceId = null
              if (restoreId != null) {
                am.availableCommunicationDevices
                  .firstOrNull { it.id == restoreId }
                  ?.let { dev ->
                    if (!isCommunicationBluetoothType(dev.type) || allowBluetooth) {
                      try {
                        am.setCommunicationDevice(dev)
                      } catch (_: Throwable) {
                      }
                    }
                  }
              }
            } else {
              val restoreBt = savedPreLossBluetoothSco
              val restoreSpeaker = savedPreLossSpeakerphone
              savedPreLossBluetoothSco = false
              savedPreLossSpeakerphone = false
              if (restoreBt && allowBluetooth) {
                am.isSpeakerphoneOn = false
                try {
                  am.startBluetoothSco()
                  am.isBluetoothScoOn = true
                } catch (_: Throwable) {
                }
              } else {
                am.isSpeakerphoneOn = restoreSpeaker
              }
            }
            notifyRouteListeners(am)
          }
        }
      }
    }

    @Suppress("DEPRECATION")
    private fun abandonFocus(am: AudioManager) {
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
        val req = synchronized(lock) {
          val current = audioFocusRequest
          audioFocusRequest = null
          current
        }
        if (req != null) {
          try {
            am.abandonAudioFocusRequest(req)
          } catch (_: Throwable) {
          }
        }
      } else {
        val listener = synchronized(lock) {
          val current = legacyFocusListener
          legacyFocusListener = null
          current
        }
        if (listener != null) {
          am.abandonAudioFocus(listener)
        }
      }
    }

    @Suppress("DEPRECATION")
    private fun stopBluetoothScoPreS(am: AudioManager) {
      if (am.isBluetoothScoOn) {
        am.isBluetoothScoOn = false
      }
      try {
        am.stopBluetoothSco()
      } catch (_: Throwable) {
      }
    }

    @Suppress("DEPRECATION")
    private fun clearBluetoothIfActive(am: AudioManager) {
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
        val activeType = am.communicationDevice?.type
        if (activeType != null && isCommunicationBluetoothType(activeType)) {
          am.clearCommunicationDevice()
        }
      } else {
        stopBluetoothScoPreS(am)
      }
    }

    @Suppress("DEPRECATION")
    private fun applySpeakerRoute(am: AudioManager, speaker: Boolean) {
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
        if (speaker) {
          am.availableCommunicationDevices
            .firstOrNull { it.type == AudioDeviceInfo.TYPE_BUILTIN_SPEAKER }
            ?.let { am.setCommunicationDevice(it) }
        } else {
          val activeType = am.communicationDevice?.type
          if (activeType == AudioDeviceInfo.TYPE_BUILTIN_SPEAKER) {
            am.clearCommunicationDevice()
          }
        }
      } else {
        if (speaker) {
          stopBluetoothScoPreS(am)
        }
        am.isSpeakerphoneOn = speaker
      }
    }

    private fun isCommunicationBluetoothType(type: Int): Boolean {
      if (type == AudioDeviceInfo.TYPE_BLUETOOTH_SCO) return true
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P && type == AudioDeviceInfo.TYPE_HEARING_AID) {
        return true
      }
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU && type == AudioDeviceInfo.TYPE_BLE_HEADSET) {
        return true
      }
      return false
    }

    private fun findPreferredBluetoothDevice(devices: List<AudioDeviceInfo>): AudioDeviceInfo? {
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
        devices.firstOrNull { it.type == AudioDeviceInfo.TYPE_BLE_HEADSET }?.let { return it }
      }
      devices.firstOrNull { it.type == AudioDeviceInfo.TYPE_BLUETOOTH_SCO }?.let { return it }
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
        devices.firstOrNull { it.type == AudioDeviceInfo.TYPE_HEARING_AID }?.let { return it }
      }
      return null
    }

    @Suppress("DEPRECATION")
    private fun computeRoutes(am: AudioManager): Array<AudioRoute> {
      val activeId: Int?
      val activeType: Int?
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
        val comm = am.communicationDevice
        activeId = comm?.id
        activeType = comm?.type
      } else if (am.isBluetoothScoOn) {
        activeId = null
        activeType = AudioDeviceInfo.TYPE_BLUETOOTH_SCO
      } else if (am.isSpeakerphoneOn) {
        activeId = null
        activeType = AudioDeviceInfo.TYPE_BUILTIN_SPEAKER
      } else {
        activeId = null
        activeType = AudioDeviceInfo.TYPE_BUILTIN_EARPIECE
      }

      val candidateDevices: List<AudioDeviceInfo> = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
        am.availableCommunicationDevices
      } else {
        am.getDevices(AudioManager.GET_DEVICES_OUTPUTS).toList()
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

      val hasEarpiece = candidateDevices.any { it.type == AudioDeviceInfo.TYPE_BUILTIN_EARPIECE }
      if (hasEarpiece) {
        routes.add(
          AudioRoute(
            id = "earpiece",
            name = "Earpiece",
            kind = AudioRouteKind.EARPIECE,
            isActive = activeType == AudioDeviceInfo.TYPE_BUILTIN_EARPIECE
          )
        )
      }

      val seenIds = HashSet<String>()
      for (device in candidateDevices) {
        when {
          isCommunicationBluetoothType(device.type) -> {
            if (!allowBluetooth) continue
            val routeId = "bt-${device.id}"
            if (seenIds.add(routeId)) {
              routes.add(
                AudioRoute(
                  id = routeId,
                  name = device.productName?.toString()?.takeIf { it.isNotBlank() } ?: "Bluetooth",
                  kind = AudioRouteKind.BLUETOOTH,
                  isActive = (activeId != null && activeId == device.id) ||
                    (activeId == null && activeType == device.type)
                )
              )
            }
          }
          device.type == AudioDeviceInfo.TYPE_WIRED_HEADSET ||
            device.type == AudioDeviceInfo.TYPE_WIRED_HEADPHONES ||
            device.type == AudioDeviceInfo.TYPE_USB_HEADSET -> {
            val routeId = "wired-${device.id}"
            if (seenIds.add(routeId)) {
              routes.add(
                AudioRoute(
                  id = routeId,
                  name = device.productName?.toString()?.takeIf { it.isNotBlank() } ?: "Wired Headset",
                  kind = AudioRouteKind.WIRED,
                  isActive = (activeId != null && activeId == device.id) ||
                    (activeId == null && activeType == device.type)
                )
              )
            }
          }
        }
      }

      return routes.toTypedArray()
    }
  }
}
