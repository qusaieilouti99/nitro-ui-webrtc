internal import Foundation
internal import NitroModules
internal import WebRTC

final class HybridDataChannel: HybridDataChannelSpec {
  private static let maxBufferedMessages = 64
  private static let maxBufferedBytes = 1024 * 1024

  let nativeChannel: RTCDataChannel
  private var delegateProxy: DataChannelDelegateProxy?

  private let lock = NSLock()
  private var isClosed = false
  private var _readyState: DataChannelState
  private var _bufferedAmountLowThreshold: UInt64 = 0
  private var _previousBufferedAmount: UInt64 = 0
  private var _hasEverAttachedTextListener = false
  private var _hasEverAttachedBinaryListener = false
  private var _pendingTextMessages: [String] = []
  private var _pendingBinaryMessages: [ArrayBuffer] = []
  private var _pendingBytes = 0

  private var nextListenerId: UInt64 = 1
  private var textListeners: [UInt64: any Callback<(String), Void>] = [:]
  private var binaryListeners: [UInt64: any Callback<(ArrayBuffer), Void>] = [:]
  private var stateListeners: [UInt64: any Callback<(DataChannelState), Void>] = [:]
  private var bufferedLowListeners: [UInt64: any Callback<(), Void>] = [:]

  init(nativeChannel: RTCDataChannel) throws {
    self.nativeChannel = nativeChannel
    self._readyState = WebRTCConverters.toDataChannelState(nativeChannel.readyState)
    try super.init()
    let proxy = DataChannelDelegateProxy(owner: self)
    self.delegateProxy = proxy
    self.nativeChannel.delegate = proxy
    WebRTCEngine.shared.adjustDataChannels(1)
  }

  deinit {
    let shouldDecrement: Bool
    lock.lock()
    shouldDecrement = !isClosed
    isClosed = true
    lock.unlock()
    nativeChannel.delegate = nil
    if shouldDecrement {
      WebRTCEngine.shared.adjustDataChannels(-1)
    }
  }

  var memorySize: Int {
    return 1024 + _pendingBytes
  }

  var id: Double {
    return Double(nativeChannel.channelId)
  }

  var label: String {
    return nativeChannel.label
  }

  var subprotocol: String {
    return nativeChannel.`protocol`
  }

  var ordered: Bool {
    return nativeChannel.isOrdered
  }

  var readyState: DataChannelState {
    lock.lock()
    defer { lock.unlock() }
    return _readyState
  }

  var bufferedAmount: Double {
    return Double(nativeChannel.bufferedAmount)
  }

  var bufferedAmountLowThreshold: Double {
    get {
      lock.lock()
      defer { lock.unlock() }
      return Double(_bufferedAmountLowThreshold)
    }
    set {
      lock.lock()
      _bufferedAmountLowThreshold = UInt64(max(0, newValue))
      lock.unlock()
    }
  }

  func sendText(text: String) throws -> Bool {
    guard let data = text.data(using: .utf8) else {
      throw RuntimeError("Failed to encode DataChannel text as UTF-8.")
    }
    let buffer = RTCDataBuffer(data: data, isBinary: false)
    return nativeChannel.sendData(buffer)
  }

  func sendBinary(data: ArrayBuffer) throws -> Bool {
    // Zero-Base64 direct binary handoff from Nitro ArrayBuffer -> Chromium SCTP buffer.
    let rawData = data.toData(copyIfNeeded: true)
    let buffer = RTCDataBuffer(data: rawData, isBinary: true)
    return nativeChannel.sendData(buffer)
  }

  func addOnTextMessageListener(listener: any Callback<(String), Void>) throws -> ListenerSubscription {
    let buffered: [String]
    lock.lock()
    let id = nextListenerId
    nextListenerId += 1
    textListeners[id] = listener
    _hasEverAttachedTextListener = true
    buffered = _pendingTextMessages
    _pendingTextMessages.removeAll()
    lock.unlock()

    for text in buffered {
      listener.callAndForget(text)
    }

    return ListenerSubscription(remove: Callback_void.native { [weak self] in
      guard let self else { return }
      self.lock.lock()
      self.textListeners.removeValue(forKey: id)
      self.lock.unlock()
    })
  }

  func addOnBinaryMessageListener(listener: any Callback<(ArrayBuffer), Void>) throws -> ListenerSubscription {
    let buffered: [ArrayBuffer]
    lock.lock()
    let id = nextListenerId
    nextListenerId += 1
    binaryListeners[id] = listener
    _hasEverAttachedBinaryListener = true
    buffered = _pendingBinaryMessages
    _pendingBinaryMessages.removeAll()
    _pendingBytes = 0
    lock.unlock()

    for data in buffered {
      listener.callAndForget(data)
    }

    return ListenerSubscription(remove: Callback_void.native { [weak self] in
      guard let self else { return }
      self.lock.lock()
      self.binaryListeners.removeValue(forKey: id)
      self.lock.unlock()
    })
  }

  func addOnStateChangeListener(listener: any Callback<(DataChannelState), Void>) throws -> ListenerSubscription {
    lock.lock()
    let id = nextListenerId
    nextListenerId += 1
    stateListeners[id] = listener
    lock.unlock()

    return ListenerSubscription(remove: Callback_void.native { [weak self] in
      guard let self else { return }
      self.lock.lock()
      self.stateListeners.removeValue(forKey: id)
      self.lock.unlock()
    })
  }

  func addOnBufferedAmountLowListener(listener: any Callback<(), Void>) throws -> ListenerSubscription {
    lock.lock()
    let id = nextListenerId
    nextListenerId += 1
    bufferedLowListeners[id] = listener
    lock.unlock()

    return ListenerSubscription(remove: Callback_void.native { [weak self] in
      guard let self else { return }
      self.lock.lock()
      self.bufferedLowListeners.removeValue(forKey: id)
      self.lock.unlock()
    })
  }

  func close() throws {
    let shouldDecrement: Bool
    lock.lock()
    shouldDecrement = !isClosed
    isClosed = true
    _readyState = .closed
    _pendingTextMessages.removeAll()
    _pendingBinaryMessages.removeAll()
    _pendingBytes = 0
    textListeners.removeAll()
    binaryListeners.removeAll()
    stateListeners.removeAll()
    bufferedLowListeners.removeAll()
    lock.unlock()

    nativeChannel.delegate = nil
    nativeChannel.close()
    if shouldDecrement {
      WebRTCEngine.shared.adjustDataChannels(-1)
    }
  }

  func handleStateChange(_ state: RTCDataChannelState) {
    let mapped = WebRTCConverters.toDataChannelState(state)
    lock.lock()
    _readyState = mapped
    let listeners = Array(stateListeners.values)
    lock.unlock()

    for listener in listeners {
      listener.callAndForget(mapped)
    }
  }

  func handleMessage(_ buffer: RTCDataBuffer) {
    if buffer.isBinary {
      guard let arrayBuffer = try? ArrayBuffer.copy(data: buffer.data) else {
        return
      }
      lock.lock()
      let listeners = Array(binaryListeners.values)
      if listeners.isEmpty && !_hasEverAttachedBinaryListener {
        let byteCount = buffer.data.count
        if _pendingBinaryMessages.count < Self.maxBufferedMessages &&
          (_pendingBytes + byteCount) <= Self.maxBufferedBytes {
          _pendingBinaryMessages.append(arrayBuffer)
          _pendingBytes += byteCount
        }
        lock.unlock()
        return
      }
      lock.unlock()
      for listener in listeners {
        listener.callAndForget(arrayBuffer)
      }
    } else {
      let text = String(data: buffer.data, encoding: .utf8) ?? ""
      lock.lock()
      let listeners = Array(textListeners.values)
      if listeners.isEmpty && !_hasEverAttachedTextListener {
        if _pendingTextMessages.count < Self.maxBufferedMessages {
          _pendingTextMessages.append(text)
        }
        lock.unlock()
        return
      }
      lock.unlock()
      for listener in listeners {
        listener.callAndForget(text)
      }
    }
  }

  func handleBufferedAmountChange(_ amount: UInt64) {
    let listeners: [any Callback<(), Void>]
    lock.lock()
    let crossedDown = _previousBufferedAmount > _bufferedAmountLowThreshold &&
      amount <= _bufferedAmountLowThreshold
    _previousBufferedAmount = amount
    listeners = crossedDown ? Array(bufferedLowListeners.values) : []
    lock.unlock()

    for listener in listeners {
      listener.callAndForget(())
    }
  }
}
