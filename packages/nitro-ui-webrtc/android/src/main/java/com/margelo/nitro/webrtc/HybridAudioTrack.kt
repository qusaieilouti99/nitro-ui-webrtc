package com.margelo.nitro.webrtc

import android.os.SystemClock
import com.margelo.nitro.core.Callback
import com.margelo.nitro.core.callAndForget
import com.margelo.nitro.webrtc.spi.NitroMediaKind
import com.margelo.nitro.webrtc.spi.NitroTrackInfo
import com.margelo.nitro.webrtc.spi.NitroTrackState
import org.webrtc.AudioSource
import org.webrtc.AudioTrack as NativeAudioTrack
import java.lang.ref.WeakReference
import java.util.concurrent.Executors
import java.util.concurrent.ScheduledFuture
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicLong
import java.util.concurrent.atomic.AtomicReference

class HybridAudioTrack(
  nativeAudioTrack: NativeAudioTrack,
  private var audioSource: AudioSource? = null,
  internal val isLocal: Boolean = false,
  internal val ownerPcId: Long? = null,
) : HybridAudioTrackSpec() {
  internal val instanceId: Long = WebRTCEngine.nextTrackInstanceId()

  @Volatile
  internal var nativeAudioTrack: NativeAudioTrack = nativeAudioTrack
    private set

  private val ownsNativeJavaHandle: Boolean = isLocal

  private val cachedId: String = nativeAudioTrack.id()
  @Volatile private var _enabled: Boolean = nativeAudioTrack.enabled()
  @Volatile private var _muted: Boolean = false
  @Volatile private var _readyState: TrackReadyState =
    WebRTCConverters.toTrackReadyState(nativeAudioTrack.state())

  private class LevelTaskEntry(
    val future: ScheduledFuture<*>,
    val releaseObserver: () -> Unit,
  )

  private val lock = Any()
  private var isStopped = false
  private var hasDecrementedCounter = false
  private var _volume = 1.0
  private var nextListenerId = 1L
  private val endedListeners = LinkedHashMap<Long, Callback<() -> Unit>>()
  private val muteListeners = LinkedHashMap<Long, Callback<(Boolean) -> Unit>>()
  private val levelTasks = LinkedHashMap<Long, LevelTaskEntry>()

  private val pushedAudioLevelBits = AtomicLong(0L)
  private val pushedAudioLevelTimestampMs = AtomicLong(0L)

  init {
    WebRTCEngine.adjustAudioTracks(1)
    WebRTCEngine.registerManagedAudioTrack(this)
  }

  override val memorySize: Long
    get() = 1024L

  override val id: String
    get() = cachedId

  override val kind: MediaKind
    get() = MediaKind.AUDIO

  override val label: String
    get() = if (isLocal) "Local Microphone" else "Remote Audio"

  override val muted: Boolean
    get() = _muted

  override val readyState: TrackReadyState
    get() = _readyState

  override var enabled: Boolean
    get() = _enabled
    set(value) {
      val changed = (_enabled != value)
      _enabled = value
      val track = synchronized(lock) { nativeAudioTrack }
      try {
        if (WebRTCConverters.isTrackAlive(track)) {
          track.setEnabled(value)
        }
      } catch (_: Throwable) {
      }
      if (changed) {
        WebRTCEngine.updateManagedAudioTrack(this)
      }
    }

  internal fun spiTrackInfo(): NitroTrackInfo {
    val state = if (_readyState == TrackReadyState.LIVE) NitroTrackState.LIVE else NitroTrackState.ENDED
    return NitroTrackInfo(
      id = cachedId,
      kind = NitroMediaKind.AUDIO,
      isLocal = isLocal,
      enabled = _enabled,
      muted = _muted,
      readyState = state
    )
  }

  /**
   * Atomically rebinds this wrapper's live Java `AudioTrack` handle when Android libwebrtc
   * disposes previously returned `RtpReceiver`/`RtpTransceiver` track handles during list refresh.
   */
  internal fun updateNativeTrack(freshTrack: NativeAudioTrack) {
    if (!WebRTCConverters.isTrackAlive(freshTrack)) return
    synchronized(lock) {
      if (isStopped) return
      val current = nativeAudioTrack
      if (current === freshTrack) return
      if (ownsNativeJavaHandle && WebRTCConverters.isTrackAlive(current)) {
        return
      }
      nativeAudioTrack = freshTrack
    }
  }

  /** Updates source-driven muted state independently of [enabled] and notifies listeners. */
  internal fun setSourceMuted(muted: Boolean) {
    val changed: Boolean
    synchronized(lock) {
      changed = (_muted != muted)
      _muted = muted
    }
    if (changed) {
      WebRTCEngine.updateManagedAudioTrack(this)
      emitMuteChange(muted)
    }
  }

  override var volume: Double
    get() = synchronized(lock) { _volume }
    set(value) {
      val clamped = value.coerceIn(0.0, 10.0)
      val track = synchronized(lock) {
        _volume = clamped
        nativeAudioTrack
      }
      try {
        if (WebRTCConverters.isTrackAlive(track)) {
          track.setVolume(clamped)
        }
      } catch (_: Throwable) {
      }
    }

  internal fun updateAudioLevel(level: Double) {
    pushedAudioLevelBits.set(java.lang.Double.doubleToRawLongBits(level.coerceIn(0.0, 1.0)))
    pushedAudioLevelTimestampMs.set(SystemClock.elapsedRealtime())
  }

  private fun sampleAudioLevel(): Double {
    val active = _enabled && _readyState == TrackReadyState.LIVE
    if (!active) return 0.0
    val currentVolume = synchronized(lock) { _volume }
    if (isLocal) {
      return (WebRTCEngine.currentLocalAudioLevel() * currentVolume).coerceIn(0.0, 1.0)
    }
    val pushedTs = pushedAudioLevelTimestampMs.get()
    if (pushedTs == 0L || (SystemClock.elapsedRealtime() - pushedTs) > REMOTE_AUDIO_STALE_MS) {
      return 0.0
    }
    val raw = java.lang.Double.longBitsToDouble(pushedAudioLevelBits.get())
    return (raw * currentVolume).coerceIn(0.0, 1.0)
  }

  override fun stop() {
    val listenersToNotify: List<Callback<() -> Unit>>
    val tasksToCancel: List<LevelTaskEntry>
    val sourceToDispose: AudioSource?
    val shouldDecrement: Boolean

    synchronized(lock) {
      if (isStopped) return
      isStopped = true
      _readyState = TrackReadyState.ENDED
      _enabled = false
      shouldDecrement = !hasDecrementedCounter
      hasDecrementedCounter = true
      sourceToDispose = audioSource
      audioSource = null
      listenersToNotify = endedListeners.values.toList()
      tasksToCancel = levelTasks.values.toList()
      endedListeners.clear()
      muteListeners.clear()
      levelTasks.clear()
    }

    tasksToCancel.forEach { entry ->
      entry.future.cancel(false)
      entry.releaseObserver()
    }
    val trackToDisable = synchronized(lock) { nativeAudioTrack }
    try {
      if (WebRTCConverters.isTrackAlive(trackToDisable)) {
        trackToDisable.setEnabled(false)
      }
    } catch (_: Throwable) {
    }
    if (shouldDecrement) {
      WebRTCEngine.unregisterManagedAudioTrack(this)
      WebRTCEngine.adjustAudioTracks(-1)
    }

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

  override fun dispose() {
    val tasksToCancel: List<LevelTaskEntry>
    val shouldDecrement: Boolean
    if (isLocal) {
      stop()
    } else {
      synchronized(lock) {
        tasksToCancel = levelTasks.values.toList()
        levelTasks.clear()
        endedListeners.clear()
        muteListeners.clear()
        shouldDecrement = !hasDecrementedCounter
        hasDecrementedCounter = true
      }
      tasksToCancel.forEach { entry ->
        entry.future.cancel(false)
        entry.releaseObserver()
      }
      if (shouldDecrement) {
        WebRTCEngine.unregisterManagedAudioTrack(this)
        WebRTCEngine.adjustAudioTracks(-1)
      }
    }
    super.dispose()
  }

  override fun addOnEndedListener(listener: Callback<() -> Unit>): ListenerSubscription {
    val alreadyStopped: Boolean
    var listenerId = 0L
    synchronized(lock) {
      alreadyStopped = isStopped
      if (!alreadyStopped) {
        listenerId = nextListenerId++
        endedListeners[listenerId] = listener
      }
    }
    if (alreadyStopped) {
      listener.callAndForget()
      return ListenerSubscription(Callback.native {})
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
    val listenerId = synchronized(lock) {
      if (isStopped) return ListenerSubscription(Callback.native {})
      nextListenerId++
    }
    val observerReleased = AtomicBoolean(false)
    val releaseObserver: () -> Unit = {
      if (observerReleased.compareAndSet(false, true)) {
        if (isLocal) {
          WebRTCEngine.adjustLocalAudioLevelListeners(-1)
        } else {
          WebRTCEngine.adjustRemoteAudioLevelListeners(-1)
        }
      }
    }
    if (isLocal) {
      WebRTCEngine.adjustLocalAudioLevelListeners(1)
    } else {
      WebRTCEngine.adjustRemoteAudioLevelListeners(1)
    }

    val trackRef = WeakReference(this)
    val futureRef = AtomicReference<ScheduledFuture<*>?>(null)
    val future = levelScheduler.scheduleAtFixedRate({
      val track = trackRef.get()
      if (track == null) {
        futureRef.get()?.cancel(false)
        releaseObserver()
        return@scheduleAtFixedRate
      }
      val level = track.sampleAudioLevel()
      listener.callAndForget(
        AudioLevelInfo(
          level = level,
          voiceDetected = level > 0.04,
          timestampMs = System.currentTimeMillis().toDouble()
        )
      )
    }, 0L, clampedMs, TimeUnit.MILLISECONDS)
    futureRef.set(future)

    val cancelImmediately = synchronized(lock) {
      if (isStopped) {
        true
      } else {
        levelTasks[listenerId] = LevelTaskEntry(future, releaseObserver)
        false
      }
    }
    if (cancelImmediately) {
      future.cancel(false)
      releaseObserver()
      return ListenerSubscription(Callback.native {})
    }

    return ListenerSubscription(Callback.native {
      val entry = synchronized(lock) { levelTasks.remove(listenerId) }
      if (entry != null) {
        entry.future.cancel(false)
        entry.releaseObserver()
      }
    })
  }

  private fun emitMuteChange(isMuted: Boolean) {
    val listeners = synchronized(lock) { muteListeners.values.toList() }
    listeners.forEach { it.callAndForget(isMuted) }
  }

  companion object : HybridAudioTrackSpec.Companion {
    private const val REMOTE_AUDIO_STALE_MS = 300L
    private val levelScheduler = Executors.newSingleThreadScheduledExecutor { r ->
      Thread(r, "NitroWebRTC-AudioLevel").apply { isDaemon = true }
    }
  }
}
