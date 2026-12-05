internal import Foundation
internal import NitroModules
internal import WebRTC

final class HybridDataChannel: HybridDataChannelSpec {
  private static let maxBufferedMessages = 64
  private static let maxBufferedBytes = 1024 * 1024

  let nativeChannel: RTCDataChannel
  private var delegateProxy: DataChannelDelegateProxy?

  private var lastKnownId: Int32
  private let cachedLabel: String
  private let cachedSubprotocol: String
  private let cachedOrdered: Bool

  private struct PendingTextItem {
    let text: String
    let byteCount: Int
  }

  private struct PendingBinaryItem {
    let data: ArrayBuffer
    let byteCount: Int
  }

  private let lock = NSLock()
  private var isClosed = false
  private var hasClosedNative = false
  private var _readyState: DataChannelState
  private var _bufferedAmount: UInt64
  private var _bufferedAmountLowThreshold: UInt64 = 0
  private var _sendGeneration: UInt64 = 0
  private var _lastLowFiredGeneration: UInt64 = 0
  private var _bufferedSyncGeneration: UInt64 = 0
  private var _isSyncingBufferedAmount = false
  private var _hasEverAttachedTextListener = false
  private var _hasEverAttachedBinaryListener = false
  private var _isDrainingTextMessages = false
  private var _isDrainingBinaryMessages = false
  private var _pendingTextMessages: [PendingTextItem] = []
  private var _pendingTextHead = 0
  private var _pendingBinaryMessages: [PendingBinaryItem] = []
  private var _pendingBinaryHead = 0
  private var _pendingTextBytes = 0
  private var _pendingBinaryBytes = 0

  private var nextListenerId: UInt64 = 1
  private var textListeners: [UInt64: any Callback<(String), Void>] = [:]
  private var binaryListeners: [UInt64: any Callback<(ArrayBuffer), Void>] = [:]
  private var stateListeners: [UInt64: any Callback<(DataChannelState), Void>] = [:]
  private var bufferedLowListeners: [UInt64: any Callback<(), Void>] = [:]

  init(nativeChannel: RTCDataChannel) throws {
    self.nativeChannel = nativeChannel
    self.lastKnownId = nativeChannel.channelId
    self.cachedLabel = nativeChannel.label
    self.cachedSubprotocol = nativeChannel.`protocol`
    self.cachedOrdered = nativeChannel.isOrdered
    let initialBuffered = nativeChannel.bufferedAmount
    self._bufferedAmount = initialBuffered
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
    lock.lock()
    let closed = isClosed || hasClosedNative
    let fallback = lastKnownId
    lock.unlock()
    if closed {
      return Double(fallback)
    }
    let current = nativeChannel.channelId
    if current >= 0 {
      lock.lock()
      lastKnownId = current
      lock.unlock()
    }
    return Double(current)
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
      if _bufferedAmount > _bufferedAmountLowThreshold {
        _lastLowFiredGeneration = 0
      }
      lock.unlock()
    }
  }

  func sendText(text: String) throws -> Bool {
    guard let data = text.data(using: .utf8) else {
      throw RuntimeError("Failed to encode DataChannel text as UTF-8.")
    }
    lock.lock()
    if isClosed {
      lock.unlock()
      return false
    }
    _sendGeneration &+= 1
    if _sendGeneration == 0 { _sendGeneration = 1 }
    lock.unlock()

    let byteCount = UInt64(data.count)
    let buffer = RTCDataBuffer(data: data, isBinary: false)
    let sent = nativeChannel.sendData(buffer)
    if sent {
      noteSentBytesAndScheduleBufferedSync(byteCount)
    }
    return sent
  }

  func sendBinary(data: ArrayBuffer) throws -> Bool {
    lock.lock()
    if isClosed {
      lock.unlock()
      return false
    }
    _sendGeneration &+= 1
    if _sendGeneration == 0 { _sendGeneration = 1 }
    lock.unlock()

    // Zero-copy view handoff — RTCDataBuffer synchronously copies into Chromium SCTP storage.
    let rawData = data.toData(copyIfNeeded: false)
    let byteCount = UInt64(rawData.count)
    let buffer = RTCDataBuffer(data: rawData, isBinary: true)
    let sent = nativeChannel.sendData(buffer)
    if sent {
      noteSentBytesAndScheduleBufferedSync(byteCount)
    }
    return sent
  }

  private func noteSentBytesAndScheduleBufferedSync(_ byteCount: UInt64) {
    let shouldSchedule: Bool
    lock.lock()
    if isClosed {
      lock.unlock()
      return
    }
    _bufferedAmount &+= byteCount
    _bufferedSyncGeneration &+= 1
    if !_isSyncingBufferedAmount {
      _isSyncingBufferedAmount = true
      shouldSchedule = true
    } else {
      shouldSchedule = false
    }
    lock.unlock()

    if shouldSchedule {
      WebRTCEngine.shared.signalingQueue.async { [weak self] in
        self?.syncBufferedAmountOnSignalingQueue()
      }
    }
  }

  /// Refreshes the cached `_bufferedAmount` property from Chromium without emitting
  /// `bufferedamountlow` — Chromium's `handleBufferedAmountChange` delegate is the single
  /// source of truth for low-threshold crossings so listeners never fire twice.
  private func syncBufferedAmountOnSignalingQueue() {
    while true {
      lock.lock()
      if isClosed {
        _isSyncingBufferedAmount = false
        lock.unlock()
        return
      }
      let gen = _bufferedSyncGeneration
      lock.unlock()

      let actual = nativeChannel.bufferedAmount

      lock.lock()
      if isClosed {
        _isSyncingBufferedAmount = false
        lock.unlock()
        return
      }
      if _bufferedSyncGeneration != gen {
        // Another send happened while we queried Chromium; re-read once more so cached amount stays fresh.
        lock.unlock()
        continue
      }
      _bufferedAmount = actual
      _isSyncingBufferedAmount = false
      lock.unlock()
      return
    }
  }

  func addOnTextMessageListener(listener: any Callback<(String), Void>) throws -> ListenerSubscription {
    let shouldDrain: Bool
    let id: UInt64
    lock.lock()
    if isClosed {
      lock.unlock()
      return ListenerSubscription(remove: Callback_void.native {})
    }
    id = nextListenerId
    nextListenerId += 1
    textListeners[id] = listener
    _hasEverAttachedTextListener = true
    if !_isDrainingTextMessages && _pendingTextHead < _pendingTextMessages.count {
      _isDrainingTextMessages = true
      shouldDrain = true
    } else {
      shouldDrain = false
    }
    lock.unlock()

    if shouldDrain {
      drainTextMessages()
    }

    return ListenerSubscription(remove: Callback_void.native { [weak self] in
      guard let self else { return }
      self.lock.lock()
      self.textListeners.removeValue(forKey: id)
      self.lock.unlock()
    })
  }

  func addOnBinaryMessageListener(listener: any Callback<(ArrayBuffer), Void>) throws -> ListenerSubscription {
    let shouldDrain: Bool
    let id: UInt64
    lock.lock()
    if isClosed {
      lock.unlock()
      return ListenerSubscription(remove: Callback_void.native {})
    }
    id = nextListenerId
    nextListenerId += 1
    binaryListeners[id] = listener
    _hasEverAttachedBinaryListener = true
    if !_isDrainingBinaryMessages && _pendingBinaryHead < _pendingBinaryMessages.count {
      _isDrainingBinaryMessages = true
      shouldDrain = true
    } else {
      shouldDrain = false
    }
    lock.unlock()

    if shouldDrain {
      drainBinaryMessages()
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
    let snapshotId = nativeChannel.channelId
    let shouldDecrement: Bool
    let shouldCloseNative: Bool
    lock.lock()
    if snapshotId >= 0 {
      lastKnownId = snapshotId
    }
    shouldDecrement = !isClosed
    isClosed = true
    shouldCloseNative = !hasClosedNative
    hasClosedNative = true
    _readyState = .closed
    _bufferedAmount = 0
    _pendingTextMessages.removeAll()
    _pendingTextHead = 0
    _pendingBinaryMessages.removeAll()
    _pendingBinaryHead = 0
    _pendingTextBytes = 0
    _pendingBinaryBytes = 0
    textListeners.removeAll()
    binaryListeners.removeAll()
    stateListeners.removeAll()
    bufferedLowListeners.removeAll()
    lock.unlock()

    nativeChannel.delegate = nil
    if shouldCloseNative {
      let ch = nativeChannel
      WebRTCEngine.shared.signalingQueue.async {
        ch.close()
      }
    }
    if shouldDecrement {
      WebRTCEngine.shared.adjustDataChannels(-1)
    }
  }

  func handleStateChange(_ state: RTCDataChannelState) {
    let mapped = WebRTCConverters.toDataChannelState(state)
    let liveId = nativeChannel.channelId
    lock.lock()
    if isClosed {
      lock.unlock()
      return
    }
    if liveId >= 0 {
      lastKnownId = liveId
    }
    _readyState = mapped
    let listeners = Array(stateListeners.values)
    lock.unlock()

    for listener in listeners {
      listener.callAndForget(mapped)
    }
  }

  private func drainTextMessages() {
    while true {
      let nextText: String
      let listeners: [any Callback<(String), Void>]
      lock.lock()
      if isClosed || _pendingTextHead >= _pendingTextMessages.count {
        _pendingTextMessages.removeAll()
        _pendingTextHead = 0
        _pendingTextBytes = 0
        _isDrainingTextMessages = false
        lock.unlock()
        return
      }
      listeners = Array(textListeners.values)
      if listeners.isEmpty {
        _pendingTextMessages.removeAll()
        _pendingTextHead = 0
        _pendingTextBytes = 0
        _isDrainingTextMessages = false
        lock.unlock()
        return
      }
      let item = _pendingTextMessages[_pendingTextHead]
      _pendingTextHead += 1
      _pendingTextBytes = max(0, _pendingTextBytes - item.byteCount)
      if _pendingTextHead >= _pendingTextMessages.count {
        _pendingTextMessages.removeAll()
        _pendingTextHead = 0
        _pendingTextBytes = 0
      }
      nextText = item.text
      lock.unlock()

      for listener in listeners {
        listener.callAndForget(nextText)
      }
    }
  }

  private func drainBinaryMessages() {
    while true {
      let nextData: ArrayBuffer
      let listeners: [any Callback<(ArrayBuffer), Void>]
      lock.lock()
      if isClosed || _pendingBinaryHead >= _pendingBinaryMessages.count {
        _pendingBinaryMessages.removeAll()
        _pendingBinaryHead = 0
        _pendingBinaryBytes = 0
        _isDrainingBinaryMessages = false
        lock.unlock()
        return
      }
      listeners = Array(binaryListeners.values)
      if listeners.isEmpty {
        _pendingBinaryMessages.removeAll()
        _pendingBinaryHead = 0
        _pendingBinaryBytes = 0
        _isDrainingBinaryMessages = false
        lock.unlock()
        return
      }
      let item = _pendingBinaryMessages[_pendingBinaryHead]
      _pendingBinaryHead += 1
      _pendingBinaryBytes = max(0, _pendingBinaryBytes - item.byteCount)
      if _pendingBinaryHead >= _pendingBinaryMessages.count {
        _pendingBinaryMessages.removeAll()
        _pendingBinaryHead = 0
        _pendingBinaryBytes = 0
      }
      nextData = item.data
      lock.unlock()

      for listener in listeners {
        listener.callAndForget(nextData)
      }
    }
  }

  func handleMessage(_ buffer: RTCDataBuffer) {
    let byteCount = buffer.data.count
    if buffer.isBinary {
      lock.lock()
      if isClosed {
        lock.unlock()
        return
      }
      if binaryListeners.isEmpty {
        let pendingCount = _pendingBinaryMessages.count - _pendingBinaryHead
        if _hasEverAttachedBinaryListener ||
          pendingCount >= Self.maxBufferedMessages ||
          (_pendingTextBytes + _pendingBinaryBytes + byteCount) > Self.maxBufferedBytes {
          lock.unlock()
          return
        }
      }
      lock.unlock()

      guard let arrayBuffer = try? ArrayBuffer.copy(data: buffer.data) else {
        return
      }

      let directListeners: [any Callback<(ArrayBuffer), Void>]?
      lock.lock()
      if isClosed {
        lock.unlock()
        return
      }
      if binaryListeners.isEmpty {
        if !_hasEverAttachedBinaryListener {
          let pendingCount = _pendingBinaryMessages.count - _pendingBinaryHead
          if pendingCount < Self.maxBufferedMessages &&
            (_pendingTextBytes + _pendingBinaryBytes + byteCount) <= Self.maxBufferedBytes {
            _pendingBinaryMessages.append(PendingBinaryItem(data: arrayBuffer, byteCount: byteCount))
            _pendingBinaryBytes += byteCount
          }
        }
        lock.unlock()
        return
      }
      if _isDrainingBinaryMessages || _pendingBinaryHead < _pendingBinaryMessages.count {
        _pendingBinaryMessages.append(PendingBinaryItem(data: arrayBuffer, byteCount: byteCount))
        _pendingBinaryBytes += byteCount
        let shouldStartDrain = !_isDrainingBinaryMessages
        if shouldStartDrain {
          _isDrainingBinaryMessages = true
        }
        lock.unlock()
        if shouldStartDrain {
          drainBinaryMessages()
        }
        return
      }
      _isDrainingBinaryMessages = true
      directListeners = Array(binaryListeners.values)
      lock.unlock()

      if let directListeners {
        for listener in directListeners {
          listener.callAndForget(arrayBuffer)
        }
      }
      drainBinaryMessages()
    } else {
      lock.lock()
      if isClosed {
        lock.unlock()
        return
      }
      if textListeners.isEmpty {
        let pendingCount = _pendingTextMessages.count - _pendingTextHead
        if _hasEverAttachedTextListener ||
          pendingCount >= Self.maxBufferedMessages ||
          (_pendingTextBytes + _pendingBinaryBytes + byteCount) > Self.maxBufferedBytes {
          lock.unlock()
          return
        }
      }
      lock.unlock()

      let text = String(data: buffer.data, encoding: .utf8) ?? ""

      let directListeners: [any Callback<(String), Void>]?
      lock.lock()
      if isClosed {
        lock.unlock()
        return
      }
      if textListeners.isEmpty {
        if !_hasEverAttachedTextListener {
          let pendingCount = _pendingTextMessages.count - _pendingTextHead
          if pendingCount < Self.maxBufferedMessages &&
            (_pendingTextBytes + _pendingBinaryBytes + byteCount) <= Self.maxBufferedBytes {
            _pendingTextMessages.append(PendingTextItem(text: text, byteCount: byteCount))
            _pendingTextBytes += byteCount
          }
        }
        lock.unlock()
        return
      }
      if _isDrainingTextMessages || _pendingTextHead < _pendingTextMessages.count {
        _pendingTextMessages.append(PendingTextItem(text: text, byteCount: byteCount))
        _pendingTextBytes += byteCount
        let shouldStartDrain = !_isDrainingTextMessages
        if shouldStartDrain {
          _isDrainingTextMessages = true
        }
        lock.unlock()
        if shouldStartDrain {
          drainTextMessages()
        }
        return
      }
      _isDrainingTextMessages = true
      directListeners = Array(textListeners.values)
      lock.unlock()

      if let directListeners {
        for listener in directListeners {
          listener.callAndForget(text)
        }
      }
      drainTextMessages()
    }
  }

  func handleBufferedAmountChange(_ previousAmount: UInt64) {
    let current = nativeChannel.bufferedAmount
    let listeners: [any Callback<(), Void>]
    lock.lock()
    if isClosed {
      lock.unlock()
      return
    }
    _bufferedAmount = current
    if current > _bufferedAmountLowThreshold {
      _lastLowFiredGeneration = 0
      listeners = []
    } else if previousAmount > _bufferedAmountLowThreshold &&
              (_lastLowFiredGeneration == 0 || _lastLowFiredGeneration != _sendGeneration) {
      _lastLowFiredGeneration = _sendGeneration == 0 ? 1 : _sendGeneration
      listeners = Array(bufferedLowListeners.values)
    } else {
      listeners = []
    }
    lock.unlock()

    for listener in listeners {
      listener.callAndForget(())
    }
  }
}
