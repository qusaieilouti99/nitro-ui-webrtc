internal import AVFoundation
internal import CoreFoundation
internal import Foundation
internal import NitroModules
internal import WebRTC

final class HybridAudioTrack: HybridAudioTrackSpec {
  private static let staleAudioLevelSeconds: CFTimeInterval = 0.3

  let nativeAudioTrack: RTCAudioTrack
  let isLocal: Bool

  private let cachedId: String
  private let lock = NSLock()
  private var isStopped = false
  private var hasDecrementedCounter = false
  private var pushedAudioLevel: Double = 0.0
  private var pushedAudioLevelTimestamp: CFTimeInterval = 0.0
  private var nextListenerId: UInt64 = 1
  private var endedListeners: [UInt64: any Callback<(), Void>] = [:]
  private var muteListeners: [UInt64: any Callback<(Bool), Void>] = [:]
  private var levelListeners: [UInt64: (timer: DispatchSourceTimer, listener: any Callback<(AudioLevelInfo), Void>)] = [:]

  init(nativeTrack: RTCAudioTrack, isLocal: Bool = false) throws {
    self.nativeAudioTrack = nativeTrack
    self.cachedId = nativeTrack.trackId
    self.isLocal = isLocal
    try super.init()
    WebRTCEngine.shared.adjustAudioTracks(1)
  }

  deinit {
    let shouldDecrement: Bool
    lock.lock()
    shouldDecrement = !hasDecrementedCounter
    hasDecrementedCounter = true
    let timers = levelListeners.values.map { $0.timer }
    levelListeners.removeAll()
    lock.unlock()

    for timer in timers {
      timer.cancel()
    }
    if shouldDecrement {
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
    return !nativeAudioTrack.isEnabled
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
      let previous = nativeAudioTrack.isEnabled
      nativeAudioTrack.isEnabled = newValue
      if previous != newValue {
        emitMuteChange(muted: !newValue)
      }
    }
  }

  var volume: Double {
    get { return nativeAudioTrack.source.volume }
    set {
      nativeAudioTrack.source.volume = max(0.0, min(10.0, newValue))
    }
  }

  /// Internal hook allowing PeerConnection stats or an audio processing tap to push real
  /// normalized RMS audio levels in `[0.0, 1.0]`.
  func updateAudioLevel(_ level: Double) {
    let clamped = max(0.0, min(1.0, level))
    let now = CFAbsoluteTimeGetCurrent()
    lock.lock()
    pushedAudioLevel = clamped
    pushedAudioLevelTimestamp = now
    lock.unlock()
  }

  private func currentAudioLevel() -> Double {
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
    let timers: [DispatchSourceTimer]
    let shouldDecrement: Bool

    lock.lock()
    if isStopped {
      lock.unlock()
      return
    }
    isStopped = true
    shouldDecrement = !hasDecrementedCounter
    hasDecrementedCounter = true
    listenersToNotify = Array(endedListeners.values)
    endedListeners.removeAll()
    muteListeners.removeAll()
    timers = levelListeners.values.map { $0.timer }
    levelListeners.removeAll()
    lock.unlock()

    for timer in timers {
      timer.cancel()
    }
    nativeAudioTrack.isEnabled = false
    if shouldDecrement {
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
    let clampedMs = max(20, min(1000, Int(intervalMs)))
    let timer = DispatchSource.makeTimerSource(queue: WebRTCEngine.shared.audioQueue)
    timer.schedule(deadline: .now(), repeating: .milliseconds(clampedMs))

    lock.lock()
    if isStopped {
      lock.unlock()
      return ListenerSubscription(remove: Callback_void.native {})
    }
    let id = nextListenerId
    nextListenerId += 1
    levelListeners[id] = (timer: timer, listener: listener)
    lock.unlock()

    timer.setEventHandler { [weak self] in
      guard let self else { return }
      let rawLevel = self.currentAudioLevel()
      let info = AudioLevelInfo(
        level: rawLevel,
        voiceDetected: rawLevel > 0.04,
        timestampMs: Date().timeIntervalSince1970 * 1000.0
      )
      listener.callAndForget(info)
    }
    timer.resume()

    return ListenerSubscription(remove: Callback_void.native { [weak self] in
      guard let self else { return }
      self.lock.lock()
      let entry = self.levelListeners.removeValue(forKey: id)
      self.lock.unlock()
      entry?.timer.cancel()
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
