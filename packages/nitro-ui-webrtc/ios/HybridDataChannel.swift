internal import Foundation
internal import NitroModules
internal import WebRTC

final class HybridDataChannel: HybridDataChannelSpec {
  private static let maxBufferedMessages = 64
  private static let maxBufferedBytes = 1024 * 1024

  let nativeChannel: RTCDataChannel
  private var delegateProxy: DataChannelDelegateProxy?

  private let cachedId: Double
  private let cachedLabel: String
  private let cachedSubprotocol: String
  private let cachedOrdered: Bool

  private let lock = NSLock()
  private var isClosed = false
  private var _readyState: DataChannelState
  private var _bufferedAmount: UInt64
  private var _bufferedAmountLowThreshold: UInt64 = 0
  private var _previousBufferedAmount: UInt64
  private var _hasEverAttachedTextListener = false
  private var _hasEverAttachedBinaryListener = false
  private var _pendingTextMessages: [String] = []
  private var _pendingBinaryMessages: [ArrayBuffer] = []
  private var _pendingTextBytes = 0
  private var _pendingBinaryBytes = 0

  private var nextListenerId: UInt64 = 1
  private var textListeners: [UInt64: any Callback<(String), Void>] = [:]
  private var binaryListeners: [UInt64: any Callback<(ArrayBuffer), Void>] = [:]
  private var stateListeners: [UInt64: any Callback<(DataChannelState), Void>] = [:]
  private var bufferedLowListeners: [UInt64: any Callback<(), Void>] = [:]

  init(nativeChannel: RTCDataChannel) throws {
    self.nativeChannel = nativeChannel
    self.cachedId = Double(nativeChannel.channelId)
    self.cachedLabel = nativeChannel.label
    self.cachedSubprotocol = nativeChannel.`protocol`
    self.cachedOrdered = nativeChannel.isOrdered
    let initialBuffered = nativeChannel.bufferedAmount
    self._bufferedAmount = initialBuffered
    self._previousBufferedAmount = initialBuffered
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
    lock.lock()
    let pending = _pendingTextBytes + _pendingBinaryBytes
    lock.unlock()
    return 1024 + pending
  }

  var id: Double {
    return cachedId
  }

  var label: String {
    return cachedLabel
  }

  var subprotocol: String {
    return cachedSubprotocol
  }

  var ordered: Bool {
    return cachedOrdered
  }

  var readyState: DataChannelState {
    lock.lock()
    defer { lock.unlock() }
    return _readyState
  }

  var bufferedAmount: Double {
    lock.lock()
    defer { lock.unlock() }
    return Double(_bufferedAmount)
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
    let sent = nativeChannel.sendData(buffer)
    if sent {
      let current = nativeChannel.bufferedAmount
      lock.lock()
      _bufferedAmount = current
      _previousBufferedAmount = current
      lock.unlock()
    }
    return sent
  }

  func sendBinary(data: ArrayBuffer) throws -> Bool {
    // Zero-copy view handoff — RTCDataBuffer synchronously copies into Chromium SCTP storage.
    let rawData = data.toData(copyIfNeeded: false)
    let buffer = RTCDataBuffer(data: rawData, isBinary: true)
    let sent = nativeChannel.sendData(buffer)
    if sent {
      let current = nativeChannel.bufferedAmount
      lock.lock()
      _bufferedAmount = current
      _previousBufferedAmount = current
      lock.unlock()
    }
    return sent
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
    _pendingTextBytes = 0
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
    _pendingBinaryBytes = 0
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
    _bufferedAmount = 0
    _pendingTextMessages.removeAll()
    _pendingBinaryMessages.removeAll()
    _pendingTextBytes = 0
    _pendingBinaryBytes = 0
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
    if isClosed {
      lock.unlock()
      return
    }
    _readyState = mapped
    let listeners = Array(stateListeners.values)
    lock.unlock()

    for listener in listeners {
      listener.callAndForget(mapped)
    }
  }

  func handleMessage(_ buffer: RTCDataBuffer) {
    let byteCount = buffer.data.count
    if buffer.isBinary {
      let activeListeners: [any Callback<(ArrayBuffer), Void>]
      let shouldBuffer: Bool
      lock.lock()
      if isClosed {
        lock.unlock()
        return
      }
      if binaryListeners.isEmpty {
        if _hasEverAttachedBinaryListener {
          lock.unlock()
          return
        }
        if _pendingBinaryMessages.count >= Self.maxBufferedMessages ||
          (_pendingTextBytes + _pendingBinaryBytes + byteCount) > Self.maxBufferedBytes {
          lock.unlock()
          return
        }
        activeListeners = []
        shouldBuffer = true
      } else {
        activeListeners = Array(binaryListeners.values)
        shouldBuffer = false
      }
      lock.unlock()

      guard let arrayBuffer = try? ArrayBuffer.copy(data: buffer.data) else {
        return
      }

      if shouldBuffer {
        lock.lock()
        if isClosed {
          lock.unlock()
          return
        }
        if binaryListeners.isEmpty && !_hasEverAttachedBinaryListener {
          if _pendingBinaryMessages.count < Self.maxBufferedMessages &&
            (_pendingTextBytes + _pendingBinaryBytes + byteCount) <= Self.maxBufferedBytes {
            _pendingBinaryMessages.append(arrayBuffer)
            _pendingBinaryBytes += byteCount
          }
          lock.unlock()
          return
        }
        let lateListeners = Array(binaryListeners.values)
        lock.unlock()
        for listener in lateListeners {
          listener.callAndForget(arrayBuffer)
        }
        return
      }

      for listener in activeListeners {
        listener.callAndForget(arrayBuffer)
      }
    } else {
      let activeListeners: [any Callback<(String), Void>]
      let shouldBuffer: Bool
      lock.lock()
      if isClosed {
        lock.unlock()
        return
      }
      if textListeners.isEmpty {
        if _hasEverAttachedTextListener {
          lock.unlock()
          return
        }
        if _pendingTextMessages.count >= Self.maxBufferedMessages ||
          (_pendingTextBytes + _pendingBinaryBytes + byteCount) > Self.maxBufferedBytes {
          lock.unlock()
          return
        }
        activeListeners = []
        shouldBuffer = true
      } else {
        activeListeners = Array(textListeners.values)
        shouldBuffer = false
      }
      lock.unlock()

      let text = String(data: buffer.data, encoding: .utf8) ?? ""

      if shouldBuffer {
        lock.lock()
        if isClosed {
          lock.unlock()
          return
        }
        if textListeners.isEmpty && !_hasEverAttachedTextListener {
          if _pendingTextMessages.count < Self.maxBufferedMessages &&
            (_pendingTextBytes + _pendingBinaryBytes + byteCount) <= Self.maxBufferedBytes {
            _pendingTextMessages.append(text)
            _pendingTextBytes += byteCount
          }
          lock.unlock()
          return
        }
        let lateListeners = Array(textListeners.values)
        lock.unlock()
        for listener in lateListeners {
          listener.callAndForget(text)
        }
        return
      }

      for listener in activeListeners {
        listener.callAndForget(text)
      }
    }
  }

  func handleBufferedAmountChange(_ amount: UInt64) {
    let listeners: [any Callback<(), Void>]
    lock.lock()
    if isClosed {
      lock.unlock()
      return
    }
    _bufferedAmount = amount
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
