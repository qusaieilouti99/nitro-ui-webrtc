package com.margelo.nitro.webrtc

import com.margelo.nitro.core.ArrayBuffer
import com.margelo.nitro.core.Callback
import com.margelo.nitro.core.callAndForget
import org.webrtc.DataChannel as NativeDataChannel
import java.nio.ByteBuffer
import java.nio.charset.StandardCharsets

class HybridDataChannel(
  internal val nativeChannel: NativeDataChannel,
) : HybridDataChannelSpec() {
  private val lock = Any()
  private var isClosed = false
  private var _readyState: DataChannelState = WebRTCConverters.toDataChannelState(nativeChannel.state())
  private var _bufferedAmountLowThreshold: Long = 0L
  private var _previousBufferedAmount: Long = 0L
  private var _hasEverAttachedTextListener = false
  private var _hasEverAttachedBinaryListener = false
  private val _pendingTextMessages = ArrayList<String>()
  private val _pendingBinaryMessages = ArrayList<ArrayBuffer>()
  private var _pendingBytes = 0

  private var nextListenerId = 1L
  private val textListeners = LinkedHashMap<Long, Callback<(String) -> Unit>>()
  private val binaryListeners = LinkedHashMap<Long, Callback<(ArrayBuffer) -> Unit>>()
  private val stateListeners = LinkedHashMap<Long, Callback<(DataChannelState) -> Unit>>()
  private val bufferedLowListeners = LinkedHashMap<Long, Callback<() -> Unit>>()

  init {
    WebRTCEngine.adjustDataChannels(1)
    nativeChannel.registerObserver(object : NativeDataChannel.Observer {
      override fun onBufferedAmountChange(previousAmount: Long) {
        val current = nativeChannel.bufferedAmount()
        val listeners = synchronized(lock) {
          val crossedDown = _previousBufferedAmount > _bufferedAmountLowThreshold &&
            current <= _bufferedAmountLowThreshold
          _previousBufferedAmount = current
          if (crossedDown) bufferedLowListeners.values.toList() else emptyList()
        }
        listeners.forEach { it.callAndForget() }
      }

      override fun onStateChange() {
        val mapped = WebRTCConverters.toDataChannelState(nativeChannel.state())
        val listeners = synchronized(lock) {
          _readyState = mapped
          stateListeners.values.toList()
        }
        listeners.forEach { it.callAndForget(mapped) }
      }

      override fun onMessage(buffer: NativeDataChannel.Buffer) {
        val dup = buffer.data.duplicate()
        val remaining = dup.remaining()
        if (buffer.binary) {
          val direct = ByteBuffer.allocateDirect(remaining)
          direct.put(dup)
          direct.flip()
          val arrayBuffer = ArrayBuffer.wrap(direct)
          val listeners = synchronized(lock) {
            if (binaryListeners.isEmpty() && !_hasEverAttachedBinaryListener) {
              if (_pendingBinaryMessages.size < MAX_BUFFERED_MESSAGES &&
                (_pendingBytes + remaining) <= MAX_BUFFERED_BYTES
              ) {
                _pendingBinaryMessages.add(arrayBuffer)
                _pendingBytes += remaining
              }
              return
            }
            binaryListeners.values.toList()
          }
          listeners.forEach { it.callAndForget(arrayBuffer) }
        } else {
          val bytes = ByteArray(remaining)
          dup.get(bytes)
          val text = String(bytes, StandardCharsets.UTF_8)
          val listeners = synchronized(lock) {
            if (textListeners.isEmpty() && !_hasEverAttachedTextListener) {
              if (_pendingTextMessages.size < MAX_BUFFERED_MESSAGES) {
                _pendingTextMessages.add(text)
              }
              return
            }
            textListeners.values.toList()
          }
          listeners.forEach { it.callAndForget(text) }
        }
      }
    })
  }

  override val memorySize: Long
    get() = 1024L + _pendingBytes.toLong()

  override val id: Double
    get() = nativeChannel.id().toDouble()

  override val label: String
    get() = nativeChannel.label()

  override val subprotocol: String
    get() = ""

  override val ordered: Boolean
    get() = true

  override val readyState: DataChannelState
    get() = synchronized(lock) { _readyState }

  override val bufferedAmount: Double
    get() = nativeChannel.bufferedAmount().toDouble()

  override var bufferedAmountLowThreshold: Double
    get() = synchronized(lock) { _bufferedAmountLowThreshold.toDouble() }
    set(value) {
      synchronized(lock) { _bufferedAmountLowThreshold = value.toLong().coerceAtLeast(0L) }
    }

  override fun sendText(text: String): Boolean {
    val bytes = text.toByteArray(StandardCharsets.UTF_8)
    val buffer = NativeDataChannel.Buffer(ByteBuffer.wrap(bytes), false)
    return nativeChannel.send(buffer)
  }

  override fun sendBinary(data: ArrayBuffer): Boolean {
    // Zero-Base64 direct ByteBuffer handoff to Chromium SCTP.
    val byteBuffer = data.getBuffer(true)
    val buffer = NativeDataChannel.Buffer(byteBuffer, true)
    return nativeChannel.send(buffer)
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
      _pendingBytes = 0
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
      _pendingTextMessages.clear()
      _pendingBinaryMessages.clear()
      _pendingBytes = 0
      textListeners.clear()
      binaryListeners.clear()
      stateListeners.clear()
      bufferedLowListeners.clear()
    }
    nativeChannel.unregisterObserver()
    nativeChannel.close()
    if (shouldDecrement) {
      WebRTCEngine.adjustDataChannels(-1)
    }
  }

  companion object : HybridDataChannelSpec.Companion {
    private const val MAX_BUFFERED_MESSAGES = 64
    private const val MAX_BUFFERED_BYTES = 1024 * 1024
  }
}
