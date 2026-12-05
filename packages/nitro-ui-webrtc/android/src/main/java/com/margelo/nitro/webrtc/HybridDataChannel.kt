package com.margelo.nitro.webrtc

import com.margelo.nitro.core.ArrayBuffer
import com.margelo.nitro.core.Callback
import com.margelo.nitro.core.callAndForget
import org.webrtc.DataChannel as NativeDataChannel
import java.lang.ref.WeakReference
import java.nio.ByteBuffer
import java.nio.charset.StandardCharsets
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicLong

class HybridDataChannel(
  internal val nativeChannel: NativeDataChannel,
  subprotocol: String = "",
  ordered: Boolean = true,
) : HybridDataChannelSpec() {
  private val lock = Any()
  private var isClosed = false
  private val nativeDisposed = AtomicBoolean(false)

  private val cachedId: Double = nativeChannel.id().toDouble()
  private val cachedLabel: String = nativeChannel.label()
  private val cachedSubprotocol: String = subprotocol
  private val cachedOrdered: Boolean = ordered

  @Volatile private var _readyState: DataChannelState = WebRTCConverters.toDataChannelState(nativeChannel.state())
  @Volatile private var _bufferedAmount: Long = nativeChannel.bufferedAmount()

  private var _bufferedAmountLowThreshold: Long = 0L
  private var _previousBufferedAmount: Long = _bufferedAmount
  private var _hasEverAttachedTextListener = false
  private var _hasEverAttachedBinaryListener = false
  private val _pendingTextMessages = ArrayList<String>()
  private val _pendingBinaryMessages = ArrayList<ArrayBuffer>()
  private var _pendingTextBytes = 0L
  private var _pendingBinaryBytes = 0L
  private val _pendingBytes = AtomicLong(0L)

  private var nextListenerId = 1L
  private val textListeners = LinkedHashMap<Long, Callback<(String) -> Unit>>()
  private val binaryListeners = LinkedHashMap<Long, Callback<(ArrayBuffer) -> Unit>>()
  private val stateListeners = LinkedHashMap<Long, Callback<(DataChannelState) -> Unit>>()
  private val bufferedLowListeners = LinkedHashMap<Long, Callback<() -> Unit>>()

  init {
    WebRTCEngine.adjustDataChannels(1)
    nativeChannel.registerObserver(DataChannelObserverProxy(this))
  }

  override val memorySize: Long
    get() = 1024L + _pendingBytes.get()

  override val id: Double
    get() = cachedId

  override val label: String
    get() = cachedLabel

  override val subprotocol: String
    get() = cachedSubprotocol

  override val ordered: Boolean
    get() = cachedOrdered

  override val readyState: DataChannelState
    get() = _readyState

  override val bufferedAmount: Double
    get() = _bufferedAmount.toDouble()

  override var bufferedAmountLowThreshold: Double
    get() = synchronized(lock) { _bufferedAmountLowThreshold.toDouble() }
    set(value) {
      synchronized(lock) { _bufferedAmountLowThreshold = value.toLong().coerceAtLeast(0L) }
    }

  override fun sendText(text: String): Boolean {
    if (nativeDisposed.get()) return false
    val bytes = text.toByteArray(StandardCharsets.UTF_8)
    val buffer = NativeDataChannel.Buffer(ByteBuffer.wrap(bytes), false)
    val sent = nativeChannel.send(buffer)
    if (sent && !nativeDisposed.get()) {
      try {
        val current = nativeChannel.bufferedAmount()
        _bufferedAmount = current
        synchronized(lock) { _previousBufferedAmount = current }
      } catch (_: Throwable) {
      }
    }
    return sent
  }

  override fun sendBinary(data: ArrayBuffer): Boolean {
    if (nativeDisposed.get()) return false
    // Zero-copy direct ByteBuffer handoff — Chromium copies synchronously into webrtc::DataBuffer.
    val byteBuffer = data.getBuffer(false)
    val buffer = NativeDataChannel.Buffer(byteBuffer, true)
    val sent = nativeChannel.send(buffer)
    if (sent && !nativeDisposed.get()) {
      try {
        val current = nativeChannel.bufferedAmount()
        _bufferedAmount = current
        synchronized(lock) { _previousBufferedAmount = current }
      } catch (_: Throwable) {
      }
    }
    return sent
  }

  override fun addOnTextMessageListener(listener: Callback<(String) -> Unit>): ListenerSubscription {
    val buffered: List<String>
    val listenerId: Long
    synchronized(lock) {
      listenerId = nextListenerId++
      textListeners[listenerId] = listener
      _hasEverAttachedTextListener = true
      buffered = _pendingTextMessages.toList()
      _pendingTextMessages.clear()
      _pendingTextBytes = 0L
      _pendingBytes.set(_pendingBinaryBytes)
    }
    buffered.forEach { listener.callAndForget(it) }
    return ListenerSubscription(Callback.native {
      synchronized(lock) { textListeners.remove(listenerId) }
    })
  }

  override fun addOnBinaryMessageListener(listener: Callback<(ArrayBuffer) -> Unit>): ListenerSubscription {
    val buffered: List<ArrayBuffer>
    val listenerId: Long
    synchronized(lock) {
      listenerId = nextListenerId++
      binaryListeners[listenerId] = listener
      _hasEverAttachedBinaryListener = true
      buffered = _pendingBinaryMessages.toList()
      _pendingBinaryMessages.clear()
      _pendingBinaryBytes = 0L
      _pendingBytes.set(_pendingTextBytes)
    }
    buffered.forEach { listener.callAndForget(it) }
    return ListenerSubscription(Callback.native {
      synchronized(lock) { binaryListeners.remove(listenerId) }
    })
  }

  override fun addOnStateChangeListener(listener: Callback<(DataChannelState) -> Unit>): ListenerSubscription {
    val listenerId = synchronized(lock) {
      val id = nextListenerId++
      stateListeners[id] = listener
      id
    }
    return ListenerSubscription(Callback.native {
      synchronized(lock) { stateListeners.remove(listenerId) }
    })
  }

  override fun addOnBufferedAmountLowListener(listener: Callback<() -> Unit>): ListenerSubscription {
    val listenerId = synchronized(lock) {
      val id = nextListenerId++
      bufferedLowListeners[id] = listener
      id
    }
    return ListenerSubscription(Callback.native {
      synchronized(lock) { bufferedLowListeners.remove(listenerId) }
    })
  }

  override fun close() {
    val shouldDecrement: Boolean
    synchronized(lock) {
      shouldDecrement = !isClosed
      isClosed = true
      _readyState = DataChannelState.CLOSED
      _bufferedAmount = 0L
      _pendingTextMessages.clear()
      _pendingBinaryMessages.clear()
      _pendingTextBytes = 0L
      _pendingBinaryBytes = 0L
      _pendingBytes.set(0L)
      textListeners.clear()
      binaryListeners.clear()
      stateListeners.clear()
      bufferedLowListeners.clear()
    }
    if (shouldDecrement) {
      WebRTCEngine.adjustDataChannels(-1)
    }
    disposeNativeOnce()
  }

  override fun dispose() {
    close()
    super.dispose()
  }

  private fun disposeNativeOnce() {
    if (!nativeDisposed.compareAndSet(false, true)) return
    val ch = nativeChannel
    WebRTCEngine.signalingExecutor.execute {
      try {
        ch.unregisterObserver()
      } catch (_: Throwable) {
      }
      try {
        ch.close()
      } catch (_: Throwable) {
      }
      try {
        ch.dispose()
      } catch (_: Throwable) {
      }
    }
  }

  internal fun handleBufferedAmountChange(previousAmount: Long) {
    if (nativeDisposed.get()) return
    val current = try {
      nativeChannel.bufferedAmount()
    } catch (_: Throwable) {
      return
    }
    _bufferedAmount = current
    val listeners = synchronized(lock) {
      if (isClosed) return
      val prev = maxOf(_previousBufferedAmount, previousAmount)
      val crossedDown = prev > _bufferedAmountLowThreshold &&
        current <= _bufferedAmountLowThreshold
      _previousBufferedAmount = current
      if (crossedDown) bufferedLowListeners.values.toList() else emptyList()
    }
    listeners.forEach { it.callAndForget() }
  }

  internal fun handleStateChange() {
    if (nativeDisposed.get()) return
    val mapped = try {
      WebRTCConverters.toDataChannelState(nativeChannel.state())
    } catch (_: Throwable) {
      return
    }
    val listeners = synchronized(lock) {
      if (isClosed) return
      _readyState = mapped
      stateListeners.values.toList()
    }
    listeners.forEach { it.callAndForget(mapped) }
  }

  internal fun handleMessage(buffer: NativeDataChannel.Buffer) {
    val dup = buffer.data.duplicate()
    val remaining = dup.remaining()
    if (buffer.binary) {
      val activeListeners: List<Callback<(ArrayBuffer) -> Unit>>
      val shouldBuffer: Boolean
      synchronized(lock) {
        if (isClosed) return
        if (binaryListeners.isEmpty()) {
          if (_hasEverAttachedBinaryListener) return
          if (_pendingBinaryMessages.size >= MAX_BUFFERED_MESSAGES ||
            (_pendingTextBytes + _pendingBinaryBytes + remaining.toLong()) > MAX_BUFFERED_BYTES
          ) {
            return
          }
          activeListeners = emptyList()
          shouldBuffer = true
        } else {
          activeListeners = binaryListeners.values.toList()
          shouldBuffer = false
        }
      }

      val direct = ByteBuffer.allocateDirect(remaining)
      direct.put(dup)
      direct.flip()
      val arrayBuffer = ArrayBuffer.wrap(direct)

      if (shouldBuffer) {
        val lateListeners = synchronized(lock) {
          if (isClosed) return
          if (binaryListeners.isEmpty() && !_hasEverAttachedBinaryListener) {
            if (_pendingBinaryMessages.size < MAX_BUFFERED_MESSAGES &&
              (_pendingTextBytes + _pendingBinaryBytes + remaining.toLong()) <= MAX_BUFFERED_BYTES
            ) {
              _pendingBinaryMessages.add(arrayBuffer)
              _pendingBinaryBytes += remaining.toLong()
              _pendingBytes.set(_pendingTextBytes + _pendingBinaryBytes)
            }
            return
          }
          binaryListeners.values.toList()
        }
        lateListeners.forEach { it.callAndForget(arrayBuffer) }
        return
      }
      activeListeners.forEach { it.callAndForget(arrayBuffer) }
    } else {
      val activeListeners: List<Callback<(String) -> Unit>>
      val shouldBuffer: Boolean
      synchronized(lock) {
        if (isClosed) return
        if (textListeners.isEmpty()) {
          if (_hasEverAttachedTextListener) return
          if (_pendingTextMessages.size >= MAX_BUFFERED_MESSAGES ||
            (_pendingTextBytes + _pendingBinaryBytes + remaining.toLong()) > MAX_BUFFERED_BYTES
          ) {
            return
          }
          activeListeners = emptyList()
          shouldBuffer = true
        } else {
          activeListeners = textListeners.values.toList()
          shouldBuffer = false
        }
      }

      val bytes = ByteArray(remaining)
      dup.get(bytes)
      val text = String(bytes, StandardCharsets.UTF_8)

      if (shouldBuffer) {
        val lateListeners = synchronized(lock) {
          if (isClosed) return
          if (textListeners.isEmpty() && !_hasEverAttachedTextListener) {
            if (_pendingTextMessages.size < MAX_BUFFERED_MESSAGES &&
              (_pendingTextBytes + _pendingBinaryBytes + remaining.toLong()) <= MAX_BUFFERED_BYTES
            ) {
              _pendingTextMessages.add(text)
              _pendingTextBytes += remaining.toLong()
              _pendingBytes.set(_pendingTextBytes + _pendingBinaryBytes)
            }
            return
          }
          textListeners.values.toList()
        }
        lateListeners.forEach { it.callAndForget(text) }
        return
      }
      activeListeners.forEach { it.callAndForget(text) }
    }
  }

  private class DataChannelObserverProxy(
    owner: HybridDataChannel,
  ) : NativeDataChannel.Observer {
    private val ownerRef = WeakReference(owner)

    override fun onBufferedAmountChange(previousAmount: Long) {
      ownerRef.get()?.handleBufferedAmountChange(previousAmount)
    }

    override fun onStateChange() {
      ownerRef.get()?.handleStateChange()
    }

    override fun onMessage(buffer: NativeDataChannel.Buffer) {
      ownerRef.get()?.handleMessage(buffer)
    }
  }

  companion object : HybridDataChannelSpec.Companion {
    private const val MAX_BUFFERED_MESSAGES = 64
    private const val MAX_BUFFERED_BYTES = 1024L * 1024L
  }
}
