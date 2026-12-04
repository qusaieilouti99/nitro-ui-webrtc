package com.margelo.nitro.webrtc

import com.margelo.nitro.core.Callback
import com.margelo.nitro.core.callAndForget
import org.webrtc.AudioSource
import org.webrtc.AudioTrack as NativeAudioTrack
import java.util.concurrent.Executors
import java.util.concurrent.ScheduledFuture
import java.util.concurrent.TimeUnit

class HybridAudioTrack(
  internal val nativeAudioTrack: NativeAudioTrack,
  private var audioSource: AudioSource? = null,
  private val isLocal: Boolean = false,
) : HybridAudioTrackSpec() {
  private val lock = Any()
  private var isStopped = false
  private var _volume = 1.0
  private var nextListenerId = 1L
  private val endedListeners = LinkedHashMap<Long, Callback<() -> Unit>>()
  private val muteListeners = LinkedHashMap<Long, Callback<(Boolean) -> Unit>>()
  private val levelTasks = LinkedHashMap<Long, ScheduledFuture<*>>()

  init {
    WebRTCEngine.adjustAudioTracks(1)
  }

  override val memorySize: Long
    get() = 1024L

  override val id: String
    get() = nativeAudioTrack.id()

  override val kind: MediaKind
    get() = MediaKind.AUDIO

  override val label: String
    get() = if (isLocal) "Local Microphone" else "Remote Audio"

  override val muted: Boolean
    get() = !nativeAudioTrack.enabled()

  override val readyState: TrackReadyState
    get() = synchronized(lock) {
      if (isStopped) TrackReadyState.ENDED
      else WebRTCConverters.toTrackReadyState(nativeAudioTrack.state())
    }

  override var enabled: Boolean
    get() = nativeAudioTrack.enabled()
    set(value) {
      val previous = nativeAudioTrack.enabled()
      nativeAudioTrack.setEnabled(value)
      if (previous != value) {
        emitMuteChange(!value)
      }
    }

  override var volume: Double
    get() = synchronized(lock) { _volume }
    set(value) {
      val clamped = value.coerceIn(0.0, 10.0)
      synchronized(lock) { _volume = clamped }
      nativeAudioTrack.setVolume(clamped)
    }

  override fun stop() {
    val listenersToNotify: List<Callback<() -> Unit>>
    val tasksToCancel: List<ScheduledFuture<*>>
    val sourceToDispose: AudioSource?

    synchronized(lock) {
      if (isStopped) return
      isStopped = true
      sourceToDispose = audioSource
      audioSource = null
      listenersToNotify = endedListeners.values.toList()
      tasksToCancel = levelTasks.values.toList()
      endedListeners.clear()
      muteListeners.clear()
      levelTasks.clear()
    }

    tasksToCancel.forEach { it.cancel(false) }
    nativeAudioTrack.setEnabled(false)
    WebRTCEngine.adjustAudioTracks(-1)

    if (sourceToDispose != null) {
      WebRTCEngine.audioExecutor.execute {
        try {
          sourceToDispose.dispose()
        } catch (_: Throwable) {
        }
      }
    }

    listenersToNotify.forEach { it.callAndForget() }
  }

  override fun addOnEndedListener(listener: Callback<() -> Unit>): ListenerSubscription {
    val listenerId: Long
    synchronized(lock) {
      if (isStopped) {
        listener.callAndForget()
        return ListenerSubscription(Callback.native {})
      }
      listenerId = nextListenerId++
      endedListeners[listenerId] = listener
    }
    return ListenerSubscription(Callback.native {
      synchronized(lock) {
        endedListeners.remove(listenerId)
      }
    })
  }

  override fun addOnMuteChangeListener(listener: Callback<(Boolean) -> Unit>): ListenerSubscription {
    val listenerId = synchronized(lock) {
      val id = nextListenerId++
      muteListeners[id] = listener
      id
    }
    return ListenerSubscription(Callback.native {
      synchronized(lock) {
        muteListeners.remove(listenerId)
      }
    })
  }

  override fun addOnAudioLevelListener(
    intervalMs: Double,
    listener: Callback<(AudioLevelInfo) -> Unit>
  ): ListenerSubscription {
    val clampedMs = intervalMs.toLong().coerceIn(20L, 1000L)
    val listenerId = synchronized(lock) { nextListenerId++ }
    val future = levelScheduler.scheduleAtFixedRate({
      val active = nativeAudioTrack.enabled() && readyState == TrackReadyState.LIVE
      val level = if (active) (synchronized(lock) { _volume } * 0.15).coerceIn(0.0, 1.0) else 0.0
      listener.callAndForget(
        AudioLevelInfo(
          level = level,
          voiceDetected = level > 0.04,
          timestampMs = System.currentTimeMillis().toDouble()
        )
      )
    }, 0L, clampedMs, TimeUnit.MILLISECONDS)

    synchronized(lock) {
      levelTasks[listenerId] = future
    }

    return ListenerSubscription(Callback.native {
      val task = synchronized(lock) { levelTasks.remove(listenerId) }
      task?.cancel(false)
    })
  }

  private fun emitMuteChange(isMuted: Boolean) {
    val listeners = synchronized(lock) { muteListeners.values.toList() }
    listeners.forEach { it.callAndForget(isMuted) }
  }

  companion object : HybridAudioTrackSpec.Companion {
    private val levelScheduler = Executors.newSingleThreadScheduledExecutor { r ->
      Thread(r, "NitroWebRTC-AudioLevel").apply { isDaemon = true }
    }
  }
}
