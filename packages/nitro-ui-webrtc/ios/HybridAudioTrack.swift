internal import AVFoundation
internal import Foundation
internal import NitroModules
internal import WebRTC

final class HybridAudioTrack: HybridAudioTrackSpec {
  let nativeAudioTrack: RTCAudioTrack
  let isLocal: Bool

  private let lock = NSLock()
  private var isStopped = false
  private var nextListenerId: UInt64 = 1
  private var endedListeners: [UInt64: any Callback<(), Void>] = [:]
  private var muteListeners: [UInt64: any Callback<(Bool), Void>] = [:]
  private var levelListeners: [UInt64: (timer: DispatchSourceTimer, listener: any Callback<(AudioLevelInfo), Void>)] = [:]

  init(nativeTrack: RTCAudioTrack, isLocal: Bool = false) throws {
    self.nativeAudioTrack = nativeTrack
    self.isLocal = isLocal
    try super.init()
    WebRTCEngine.shared.adjustAudioTracks(1)
  }

  deinit {
    cancelAllLevelTimers()
    WebRTCEngine.shared.adjustAudioTracks(-1)
  }

  var memorySize: Int {
    return 1024
  }

  var id: String {
    return nativeAudioTrack.trackId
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

  func stop() throws {
    let listenersToNotify: [any Callback<(), Void>]

    lock.lock()
    if isStopped {
      lock.unlock()
      return
    }
    isStopped = true
    listenersToNotify = Array(endedListeners.values)
    endedListeners.removeAll()
    muteListeners.removeAll()
    let timers = levelListeners.values.map { $0.timer }
    levelListeners.removeAll()
    lock.unlock()

    for timer in timers {
      timer.cancel()
    }
    nativeAudioTrack.isEnabled = false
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
    let id = nextListenerId
    nextListenerId += 1
    levelListeners[id] = (timer: timer, listener: listener)
    lock.unlock()

    timer.setEventHandler { [weak self] in
      guard let self else { return }
      let isActive = self.nativeAudioTrack.isEnabled && self.readyState == .live
      let rawLevel: Double
      if !isActive {
        rawLevel = 0.0
      } else {
        // Sample normalized output volume & audio input gain proxy for responsive metering.
        let session = AVAudioSession.sharedInstance()
        let gain = Double(session.inputGain)
        rawLevel = max(0.0, min(1.0, gain * Double(self.nativeAudioTrack.source.volume) * 0.25))
      }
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

  private func cancelAllLevelTimers() {
    lock.lock()
    let timers = levelListeners.values.map { $0.timer }
    levelListeners.removeAll()
    lock.unlock()
    for timer in timers {
      timer.cancel()
    }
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
