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
  private val nativeLock = Any()
  private val lock = Any()
  @Volatile private var isClosed = false
  private val nativeDisposed = AtomicBoolean(false)

  @Volatile private var lastKnownId: Int = nativeChannel.id()
  private val cachedLabel: String = nativeChannel.label()
  private val cachedSubprotocol: String = subprotocol
  private val cachedOrdered: Boolean = ordered

  @Volatile private var _readyState: DataChannelState = WebRTCConverters.toDataChannelState(nativeChannel.state())
  @Volatile private var _bufferedAmount: Long = nativeChannel.bufferedAmount()

  private class PendingTextItem(val text: String, val byteCount: Long)
  private class PendingBinaryItem(val data: ArrayBuffer, val byteCount: Long)

  private var _bufferedAmountLowThreshold: Long = 0L
  private var _sendGeneration: Long = 0L
  private var _lastLowFiredGeneration: Long = 0L
  private var _hasEverAttachedTextListener = false
  private var _hasEverAttachedBinaryListener = false
  private var _isDrainingTextMessages = false
  private var _isDrainingBinaryMessages = false
  private val _pendingTextMessages = ArrayDeque<PendingTextItem>()
  private val _pendingBinaryMessages = ArrayDeque<PendingBinaryItem>()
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
    get() {
      if (isClosed || nativeDisposed.get()) {
        return lastKnownId.toDouble()
      }
      return synchronized(nativeLock) {
        if (isClosed || nativeDisposed.get()) {
          return@synchronized lastKnownId.toDouble()
        }
        try {
          val current = nativeChannel.id()
          if (current >= 0) {
            lastKnownId = current
          }
          current.toDouble()
        } catch (_: Throwable) {
          lastKnownId.toDouble()
        }
      }
    }

  override val label: String
    get() = cachedLabel

  override val subprotocol: String
    get() = cachedSubprotocol

  override val ordered: Boolean
    get() = cachedOrdered

  override val readyState: DataChannelState
    get() = _readyState

  override val bufferedAmount: Double
    get() {
      if (isClosed || nativeDisposed.get()) {
        return _bufferedAmount.toDouble()
      }
      return synchronized(nativeLock) {
        if (isClosed || nativeDisposed.get()) {
          return@synchronized _bufferedAmount.toDouble()
        }
        try {
          val current = nativeChannel.bufferedAmount()
          _bufferedAmount = current
          current.toDouble()
        } catch (_: Throwable) {
          _bufferedAmount.toDouble()
        }
      }
    }

  override var bufferedAmountLowThreshold: Double
    get() = synchronized(lock) { _bufferedAmountLowThreshold.toDouble() }
    set(value) {
      synchronized(lock) {
        _bufferedAmountLowThreshold = value.toLong().coerceAtLeast(0L)
        if (_bufferedAmount > _bufferedAmountLowThreshold) {
          _lastLowFiredGeneration = 0L
        }
      }
    }

  override fun sendText(text: String): Boolean {
    if (isClosed || nativeDisposed.get()) return false
    val bytes = text.toByteArray(StandardCharsets.UTF_8)
    val buffer = NativeDataChannel.Buffer(ByteBuffer.wrap(bytes), false)
    return synchronized(nativeLock) {
      if (isClosed || nativeDisposed.get()) return@synchronized false
      synchronized(lock) {
        _sendGeneration += 1L
        if (_sendGeneration == 0L) _sendGeneration = 1L
      }
      val sent = try {
        nativeChannel.send(buffer)
      } catch (_: Throwable) {
        false
      }
      if (sent && !nativeDisposed.get()) {
        try {
          _bufferedAmount = nativeChannel.bufferedAmount()
        } catch (_: Throwable) {
        }
      }
      sent
    }
  }

  override fun sendBinary(data: ArrayBuffer): Boolean {
    if (isClosed || nativeDisposed.get()) return false
    // Zero-copy direct ByteBuffer handoff — Chromium copies synchronously into webrtc::DataBuffer.
    val byteBuffer = data.getBuffer(false)
    val buffer = NativeDataChannel.Buffer(byteBuffer, true)
    return synchronized(nativeLock) {
      if (isClosed || nativeDisposed.get()) return@synchronized false
      synchronized(lock) {
        _sendGeneration += 1L
        if (_sendGeneration == 0L) _sendGeneration = 1L
      }
      val sent = try {
        nativeChannel.send(buffer)
      } catch (_: Throwable) {
        false
      }
      if (sent && !nativeDisposed.get()) {
        try {
          _bufferedAmount = nativeChannel.bufferedAmount()
        } catch (_: Throwable) {
        }
      }
      sent
    }
  }

  override fun addOnTextMessageListener(listener: Callback<(String) -> Unit>): ListenerSubscription {
    val shouldDrain: Boolean
    val listenerId: Long
    synchronized(lock) {
      if (isClosed) {
        return ListenerSubscription(Callback.native {})
      }
      listenerId = nextListenerId++
      textListeners[listenerId] = listener
      _hasEverAttachedTextListener = true
      if (!_isDrainingTextMessages && _pendingTextMessages.isNotEmpty()) {
        _isDrainingTextMessages = true
        shouldDrain = true
      } else {
        shouldDrain = false
      }
    }
    if (shouldDrain) {
      drainTextMessages()
    }
    return ListenerSubscription(Callback.native {
      synchronized(lock) { textListeners.remove(listenerId) }
    })
  }

  override fun addOnBinaryMessageListener(listener: Callback<(ArrayBuffer) -> Unit>): ListenerSubscription {
    val shouldDrain: Boolean
    val listenerId: Long
    synchronized(lock) {
      if (isClosed) {
        return ListenerSubscription(Callback.native {})
      }
      listenerId = nextListenerId++
      binaryListeners[listenerId] = listener
      _hasEverAttachedBinaryListener = true
      if (!_isDrainingBinaryMessages && _pendingBinaryMessages.isNotEmpty()) {
        _isDrainingBinaryMessages = true
        shouldDrain = true
      } else {
        shouldDrain = false
      }
    }
    if (shouldDrain) {
      drainBinaryMessages()
    }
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
    synchronized(nativeLock) {
      if (!nativeDisposed.get()) {
        try {
          val currentId = nativeChannel.id()
          if (currentId >= 0) {
            lastKnownId = currentId
          }
        } catch (_: Throwable) {
        }
      }
    }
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
      synchronized(nativeLock) {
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
  }

  internal fun handleBufferedAmountChange(previousAmount: Long) {
    if (isClosed || nativeDisposed.get()) return
    val current = synchronized(nativeLock) {
      if (isClosed || nativeDisposed.get()) return
      try {
        nativeChannel.bufferedAmount()
      } catch (_: Throwable) {
        return
      }
    }
    _bufferedAmount = current
    val listeners = synchronized(lock) {
      if (isClosed) return
      if (current > _bufferedAmountLowThreshold) {
        _lastLowFiredGeneration = 0L
        emptyList()
      } else if (previousAmount > _bufferedAmountLowThreshold &&
        (_lastLowFiredGeneration == 0L || _lastLowFiredGeneration != _sendGeneration)
      ) {
        _lastLowFiredGeneration = if (_sendGeneration == 0L) 1L else _sendGeneration
        bufferedLowListeners.values.toList()
      } else {
        emptyList()
      }
    }
    listeners.forEach { it.callAndForget() }
  }

  internal fun handleStateChange() {
    if (isClosed || nativeDisposed.get()) return
    val mapped = synchronized(nativeLock) {
      if (isClosed || nativeDisposed.get()) return
      try {
        val currentId = nativeChannel.id()
        if (currentId >= 0) {
          lastKnownId = currentId
        }
        WebRTCConverters.toDataChannelState(nativeChannel.state())
      } catch (_: Throwable) {
        return
      }
    }
    val listeners = synchronized(lock) {
      if (isClosed) return
      _readyState = mapped
      stateListeners.values.toList()
    }
    listeners.forEach { it.callAndForget(mapped) }
  }

  private fun drainTextMessages() {
    var completedCleanly = false
    try {
      while (true) {
        val nextText: String
        val listeners: List<Callback<(String) -> Unit>>
        synchronized(lock) {
          if (isClosed || _pendingTextMessages.isEmpty()) {
            _pendingTextMessages.clear()
            _pendingTextBytes = 0L
            _pendingBytes.set(_pendingBinaryBytes)
            _isDrainingTextMessages = false
            completedCleanly = true
            return
          }
          listeners = textListeners.values.toList()
          if (listeners.isEmpty()) {
            _pendingTextMessages.clear()
            _pendingTextBytes = 0L
            _pendingBytes.set(_pendingBinaryBytes)
            _isDrainingTextMessages = false
            completedCleanly = true
            return
          }
          val item = _pendingTextMessages.removeFirst()
          _pendingTextBytes = (_pendingTextBytes - item.byteCount).coerceAtLeast(0L)
          _pendingBytes.set(_pendingTextBytes + _pendingBinaryBytes)
          nextText = item.text
        }
        listeners.forEach {
          try { it.callAndForget(nextText) } catch (_: Throwable) {}
        }
      }
    } finally {
      if (!completedCleanly) {
        synchronized(lock) { _isDrainingTextMessages = false }
      }
    }
  }

  private fun drainBinaryMessages() {
    var completedCleanly = false
    try {
      while (true) {
        val nextData: ArrayBuffer
        val listeners: List<Callback<(ArrayBuffer) -> Unit>>
        synchronized(lock) {
          if (isClosed || _pendingBinaryMessages.isEmpty()) {
            _pendingBinaryMessages.clear()
            _pendingBinaryBytes = 0L
            _pendingBytes.set(_pendingTextBytes)
            _isDrainingBinaryMessages = false
            completedCleanly = true
            return
          }
          listeners = binaryListeners.values.toList()
          if (listeners.isEmpty()) {
            _pendingBinaryMessages.clear()
            _pendingBinaryBytes = 0L
            _pendingBytes.set(_pendingTextBytes)
            _isDrainingBinaryMessages = false
            completedCleanly = true
            return
          }
          val item = _pendingBinaryMessages.removeFirst()
          _pendingBinaryBytes = (_pendingBinaryBytes - item.byteCount).coerceAtLeast(0L)
          _pendingBytes.set(_pendingTextBytes + _pendingBinaryBytes)
          nextData = item.data
        }
        listeners.forEach {
          try { it.callAndForget(nextData) } catch (_: Throwable) {}
        }
      }
    } finally {
      if (!completedCleanly) {
        synchronized(lock) { _isDrainingBinaryMessages = false }
      }
    }
  }

  internal fun handleMessage(buffer: NativeDataChannel.Buffer) {
    val dup = buffer.data.duplicate()
    val remaining = dup.remaining()
    val byteCount = remaining.toLong()
    if (buffer.binary) {
      synchronized(lock) {
        if (isClosed) return
        if (binaryListeners.isEmpty()) {
          if (_hasEverAttachedBinaryListener) return
          if (_pendingBinaryMessages.size >= MAX_BUFFERED_MESSAGES ||
            (_pendingTextBytes + _pendingBinaryBytes + byteCount) > MAX_BUFFERED_BYTES
          ) {
            return
          }
        }
      }

      val direct = ByteBuffer.allocateDirect(remaining)
      direct.put(dup)
      direct.flip()
      val arrayBuffer = ArrayBuffer.wrap(direct)

      val directListeners: List<Callback<(ArrayBuffer) -> Unit>>?
      var shouldStartDrain = false
      synchronized(lock) {
        if (isClosed) return
        if (binaryListeners.isEmpty()) {
          if (!_hasEverAttachedBinaryListener &&
            _pendingBinaryMessages.size < MAX_BUFFERED_MESSAGES &&
            (_pendingTextBytes + _pendingBinaryBytes + byteCount) <= MAX_BUFFERED_BYTES
          ) {
            _pendingBinaryMessages.addLast(PendingBinaryItem(arrayBuffer, byteCount))
            _pendingBinaryBytes += byteCount
            _pendingBytes.set(_pendingTextBytes + _pendingBinaryBytes)
          }
          return
        }
        if (_isDrainingBinaryMessages || _pendingBinaryMessages.isNotEmpty()) {
          _pendingBinaryMessages.addLast(PendingBinaryItem(arrayBuffer, byteCount))
          _pendingBinaryBytes += byteCount
          _pendingBytes.set(_pendingTextBytes + _pendingBinaryBytes)
          if (!_isDrainingBinaryMessages) {
            _isDrainingBinaryMessages = true
            shouldStartDrain = true
          }
          directListeners = null
        } else {
          _isDrainingBinaryMessages = true
          directListeners = binaryListeners.values.toList()
        }
      }
      if (shouldStartDrain) {
        drainBinaryMessages()
        return
      }
      if (directListeners != null) {
        try {
          directListeners.forEach {
            try { it.callAndForget(arrayBuffer) } catch (_: Throwable) {}
          }
        } finally {
          drainBinaryMessages()
        }
      }
    } else {
      synchronized(lock) {
        if (isClosed) return
        if (textListeners.isEmpty()) {
          if (_hasEverAttachedTextListener) return
          if (_pendingTextMessages.size >= MAX_BUFFERED_MESSAGES ||
            (_pendingTextBytes + _pendingBinaryBytes + byteCount) > MAX_BUFFERED_BYTES
          ) {
            return
          }
        }
      }

      val bytes = ByteArray(remaining)
      dup.get(bytes)
      val text = String(bytes, StandardCharsets.UTF_8)

      val directListeners: List<Callback<(String) -> Unit>>?
      var shouldStartDrain = false
      synchronized(lock) {
        if (isClosed) return
        if (textListeners.isEmpty()) {
          if (!_hasEverAttachedTextListener &&
            _pendingTextMessages.size < MAX_BUFFERED_MESSAGES &&
            (_pendingTextBytes + _pendingBinaryBytes + byteCount) <= MAX_BUFFERED_BYTES
          ) {
            _pendingTextMessages.addLast(PendingTextItem(text, byteCount))
            _pendingTextBytes += byteCount
            _pendingBytes.set(_pendingTextBytes + _pendingBinaryBytes)
          }
          return
        }
        if (_isDrainingTextMessages || _pendingTextMessages.isNotEmpty()) {
          _pendingTextMessages.addLast(PendingTextItem(text, byteCount))
          _pendingTextBytes += byteCount
          _pendingBytes.set(_pendingTextBytes + _pendingBinaryBytes)
          if (!_isDrainingTextMessages) {
            _isDrainingTextMessages = true
            shouldStartDrain = true
          }
          directListeners = null
        } else {
          _isDrainingTextMessages = true
          directListeners = textListeners.values.toList()
        }
      }
      if (shouldStartDrain) {
        drainTextMessages()
        return
      }
      if (directListeners != null) {
        try {
          directListeners.forEach {
            try { it.callAndForget(text) } catch (_: Throwable) {}
          }
        } finally {
          drainTextMessages()
        }
      }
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
