internal import AVFoundation
internal import CoreFoundation
internal import Foundation
internal import NitroModules
internal import NitroWebRTCSPI
internal import WebRTC

final class HybridAudioTrack: HybridAudioTrackSpec {
  private static let staleAudioLevelSeconds: CFTimeInterval = 0.3

  private struct LevelListenerEntry {
    let intervalSeconds: CFTimeInterval
    var lastEmittedAt: CFTimeInterval
    let listener: any Callback<(AudioLevelInfo), Void>
  }

  let nativeAudioTrack: RTCAudioTrack
  let isLocal: Bool

  private let cachedId: String
  private let lock = NSLock()
  private var _muted: Bool = false
  private var isStopped = false
  private var hasDecrementedCounter = false
  private var pushedAudioLevel: Double = 0.0
  private var pushedAudioLevelTimestamp: CFTimeInterval = 0.0
  private var nextListenerId: UInt64 = 1
  private var endedListeners: [UInt64: any Callback<(), Void>] = [:]
  private var muteListeners: [UInt64: any Callback<(Bool), Void>] = [:]
  private var levelListeners: [UInt64: LevelListenerEntry] = [:]

  init(nativeTrack: RTCAudioTrack, isLocal: Bool = false) throws {
    self.nativeAudioTrack = nativeTrack
    self.cachedId = nativeTrack.trackId
    self.isLocal = isLocal
    try super.init()
    WebRTCEngine.shared.adjustAudioTracks(1)
    WebRTCEngine.shared.registerAudioTrack(self)
  }

  deinit {
    let shouldDecrement: Bool
    let removedLevelListeners: Int
    lock.lock()
    shouldDecrement = !hasDecrementedCounter
    hasDecrementedCounter = true
    removedLevelListeners = levelListeners.count
    levelListeners.removeAll()
    endedListeners.removeAll()
    muteListeners.removeAll()
    lock.unlock()

    if removedLevelListeners > 0 {
      WebRTCEngine.shared.adjustAudioLevelListeners(-removedLevelListeners)
    }
    if shouldDecrement {
      WebRTCEngine.shared.unregisterAudioTrack(id: cachedId, identity: ObjectIdentifier(self))
      WebRTCEngine.shared.adjustAudioTracks(-1)
    }
  }

  var memorySize: Int {
    return 1024
  }

  var id: String {
    return cachedId
  }

  var kind: MediaKind {
    return .audio
  }

  var label: String {
    return isLocal ? "Local Microphone" : "Remote Audio"
  }

  var muted: Bool {
    lock.lock()
    defer { lock.unlock() }
    return _muted
  }

  var readyState: TrackReadyState {
    lock.lock()
    let stopped = isStopped
    lock.unlock()
    if stopped {
      return .ended
    }
    return WebRTCConverters.toTrackReadyState(nativeAudioTrack.readyState)
  }

  var enabled: Bool {
    get { return nativeAudioTrack.isEnabled }
    set {
      let changed = (nativeAudioTrack.isEnabled != newValue)
      nativeAudioTrack.isEnabled = newValue
      if changed {
        WebRTCEngine.shared.updateAudioTrack(self)
      }
    }
  }

  func spiTrackInfo() -> NitroTrackInfo {
    lock.lock()
    let currentMuted = _muted
    let stopped = isStopped
    lock.unlock()
    let state: NitroTrackState = (stopped || nativeAudioTrack.readyState != .live) ? .ended : .live
    return NitroTrackInfo(
      id: cachedId,
      kind: .audio,
      isLocal: isLocal,
      enabled: nativeAudioTrack.isEnabled,
      muted: currentMuted,
      readyState: state
    )
  }

  var volume: Double {
    get { return nativeAudioTrack.source.volume }
    set {
      nativeAudioTrack.source.volume = max(0.0, min(10.0, newValue))
    }
  }

  /// Updates source-driven `muted` state independently of `enabled` and notifies listeners.
  func setSourceMuted(_ muted: Bool) {
    lock.lock()
    let changed = (_muted != muted)
    _muted = muted
    lock.unlock()
    if changed {
      WebRTCEngine.shared.updateAudioTrack(self)
      emitMuteChange(muted: muted)
    }
  }

  /// Internal hook allowing PeerConnection stats or Phase 3 `NitroAudioBridge` PCM taps
  /// to push real normalized RMS audio levels in `[0.0, 1.0]` with per-listener throttling
  /// (no idle background timer emitting fake `0.0` levels).
  func updateAudioLevel(_ level: Double) {
    let isLive = nativeAudioTrack.isEnabled && readyState == .live
    let effective = isLive ? max(0.0, min(1.0, level)) : 0.0
    let now = CFAbsoluteTimeGetCurrent()

    var dueListeners: [any Callback<(AudioLevelInfo), Void>] = []
    lock.lock()
    if !isStopped {
      pushedAudioLevel = effective
      pushedAudioLevelTimestamp = now
      for (key, var entry) in levelListeners {
        if entry.lastEmittedAt == 0.0 || (now - entry.lastEmittedAt) >= entry.intervalSeconds {
          entry.lastEmittedAt = now
          levelListeners[key] = entry
          dueListeners.append(entry.listener)
        }
      }
    }
    lock.unlock()

    guard !dueListeners.isEmpty else { return }
    let info = AudioLevelInfo(
      level: effective,
      voiceDetected: effective > 0.04,
      timestampMs: Date().timeIntervalSince1970 * 1000.0
    )
    for listener in dueListeners {
      listener.callAndForget(info)
    }
  }

  func currentAudioLevel() -> Double {
    guard nativeAudioTrack.isEnabled, readyState == .live else {
      return 0.0
    }
    let now = CFAbsoluteTimeGetCurrent()
    lock.lock()
    let level = pushedAudioLevel
    let ts = pushedAudioLevelTimestamp
    lock.unlock()
    if ts == 0.0 || (now - ts) > Self.staleAudioLevelSeconds {
      return 0.0
    }
    return max(0.0, min(1.0, level))
  }

  func stop() throws {
    let listenersToNotify: [any Callback<(), Void>]
    let shouldDecrement: Bool
    let removedLevelListeners: Int

    lock.lock()
    if isStopped {
      lock.unlock()
      return
    }
    isStopped = true
    shouldDecrement = !hasDecrementedCounter
    hasDecrementedCounter = true
    removedLevelListeners = levelListeners.count
    listenersToNotify = Array(endedListeners.values)
    endedListeners.removeAll()
    muteListeners.removeAll()
    levelListeners.removeAll()
    lock.unlock()

    nativeAudioTrack.isEnabled = false
    if removedLevelListeners > 0 {
      WebRTCEngine.shared.adjustAudioLevelListeners(-removedLevelListeners)
    }
    if shouldDecrement {
      WebRTCEngine.shared.unregisterAudioTrack(id: cachedId, identity: ObjectIdentifier(self))
      WebRTCEngine.shared.adjustAudioTracks(-1)
    }
    for listener in listenersToNotify {
      listener.callAndForget(())
    }
  }

  func addOnEndedListener(listener: any Callback<(), Void>) throws -> ListenerSubscription {
    lock.lock()
    if isStopped {
      lock.unlock()
      listener.callAndForget(())
      return ListenerSubscription(remove: Callback_void.native {})
    }
    let id = nextListenerId
    nextListenerId += 1
    endedListeners[id] = listener
    lock.unlock()

    return ListenerSubscription(remove: Callback_void.native { [weak self] in
      guard let self else { return }
      self.lock.lock()
      self.endedListeners.removeValue(forKey: id)
      self.lock.unlock()
    })
  }

  func addOnMuteChangeListener(listener: any Callback<(Bool), Void>) throws -> ListenerSubscription {
    lock.lock()
    let id = nextListenerId
    nextListenerId += 1
    muteListeners[id] = listener
    lock.unlock()

    return ListenerSubscription(remove: Callback_void.native { [weak self] in
      guard let self else { return }
      self.lock.lock()
      self.muteListeners.removeValue(forKey: id)
      self.lock.unlock()
    })
  }

  func addOnAudioLevelListener(
    intervalMs: Double,
    listener: any Callback<(AudioLevelInfo), Void>
  ) throws -> ListenerSubscription {
    let clampedSeconds = CFTimeInterval(max(20, min(1000, Int(intervalMs)))) / 1000.0

    lock.lock()
    if isStopped {
      lock.unlock()
      return ListenerSubscription(remove: Callback_void.native {})
    }
    let id = nextListenerId
    nextListenerId += 1
    levelListeners[id] = LevelListenerEntry(
      intervalSeconds: clampedSeconds,
      lastEmittedAt: 0.0,
      listener: listener
    )
    lock.unlock()
    WebRTCEngine.shared.adjustAudioLevelListeners(1)

    return ListenerSubscription(remove: Callback_void.native { [weak self] in
      guard let self else { return }
      self.lock.lock()
      let removed = (self.levelListeners.removeValue(forKey: id) != nil)
      self.lock.unlock()
      if removed {
        WebRTCEngine.shared.adjustAudioLevelListeners(-1)
      }
    })
  }

  private func emitMuteChange(muted: Bool) {
    lock.lock()
    let listeners = Array(muteListeners.values)
    lock.unlock()
    for listener in listeners {
      listener.callAndForget(muted)
    }
  }
}
