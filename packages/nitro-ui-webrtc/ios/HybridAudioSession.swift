internal import AVFoundation
internal import Foundation
internal import NitroModules
internal import WebRTC

final class HybridAudioSession: HybridAudioSessionSpec {
  private static let lock = NSLock()
  private static var nextListenerId: UInt64 = 1
  private static var routeListeners: [UInt64: any Callback<([AudioRoute]), Void>] = [:]
  private static var notificationObserver: NSObjectProtocol?

  static func configure(config: AudioSessionConfig) throws -> any Promise<Void> {
    return Promise_void.parallel(WebRTCEngine.shared.audioQueue) {
      let rtcSession = RTCAudioSession.sharedInstance()
      rtcSession.useManualAudio = config.manualAudioSession ?? false

      let avSession = AVAudioSession.sharedInstance()
      let category: AVAudioSession.Category
      let mode: AVAudioSession.Mode
      var options: AVAudioSession.CategoryOptions = []

      switch config.mode ?? .videoChat {
      case .voiceChat:
        category = .playAndRecord
        mode = .voiceChat
      case .videoChat:
        category = .playAndRecord
        mode = .videoChat
      case .media:
        category = .playback
        mode = .default
      case .ambient:
        category = .ambient
        mode = .default
      }

      if category == .playAndRecord {
        if config.allowBluetooth ?? true {
          options.insert(.allowBluetooth)
          options.insert(.allowBluetoothA2DP)
        }
        if config.defaultToSpeaker ?? (mode == .videoChat) {
          options.insert(.defaultToSpeaker)
        }
      }

      rtcSession.lockForConfiguration()
      defer { rtcSession.unlockForConfiguration() }
      try avSession.setCategory(category, mode: mode, options: options)
    }
  }

  static func setActive(active: Bool) throws -> any Promise<Void> {
    return Promise_void.parallel(WebRTCEngine.shared.audioQueue) {
      let avSession = AVAudioSession.sharedInstance()
      let rtcSession = RTCAudioSession.sharedInstance()
      rtcSession.lockForConfiguration()
      defer { rtcSession.unlockForConfiguration() }
      if rtcSession.useManualAudio {
        // CallKit owns AVAudioSession activation — hand off cleanly to Chromium's RTCAudioSession.
        if active {
          rtcSession.audioSessionDidActivate(avSession)
        } else {
          rtcSession.audioSessionDidDeactivate(avSession)
        }
        rtcSession.isAudioEnabled = active
      } else {
        try avSession.setActive(active)
      }
    }
  }

  static func getAvailableRoutes() throws -> [AudioRoute] {
    return computeRoutes()
  }

  static func selectRoute(kind: AudioRouteKind) throws -> any Promise<Void> {
    return Promise_void.parallel(WebRTCEngine.shared.audioQueue) {
      let avSession = AVAudioSession.sharedInstance()
      let rtcSession = RTCAudioSession.sharedInstance()
      rtcSession.lockForConfiguration()
      defer { rtcSession.unlockForConfiguration() }

      switch kind {
      case .speaker:
        try avSession.overrideOutputAudioPort(.speaker)
      case .earpiece:
        try avSession.overrideOutputAudioPort(.none)
        if let builtIn = avSession.availableInputs?.first(where: { $0.portType == .builtInMic }) {
          try avSession.setPreferredInput(builtIn)
        }
      case .bluetooth:
        try avSession.overrideOutputAudioPort(.none)
        if let bt = avSession.availableInputs?.first(where: {
          $0.portType == .bluetoothHFP || $0.portType == .bluetoothLE
        }) {
          try avSession.setPreferredInput(bt)
        }
      case .wired:
        try avSession.overrideOutputAudioPort(.none)
        if let wired = avSession.availableInputs?.first(where: { $0.portType == .headsetMic }) {
          try avSession.setPreferredInput(wired)
        }
      case .unknown:
        try avSession.overrideOutputAudioPort(.none)
      }
    }
  }

  static func addOnRouteChangeListener(
    listener: any Callback<([AudioRoute]), Void>
  ) throws -> ListenerSubscription {
    lock.lock()
    let id = nextListenerId
    nextListenerId += 1
    routeListeners[id] = listener
    ensureRouteObserverLocked()
    lock.unlock()

    return ListenerSubscription(remove: Callback_void.native {
      lock.lock()
      routeListeners.removeValue(forKey: id)
      if routeListeners.isEmpty, let obs = notificationObserver {
        NotificationCenter.default.removeObserver(obs)
        notificationObserver = nil
      }
      lock.unlock()
    })
  }

  private static func ensureRouteObserverLocked() {
    guard notificationObserver == nil else { return }
    notificationObserver = NotificationCenter.default.addObserver(
      forName: AVAudioSession.routeChangeNotification,
      object: nil,
      queue: nil
    ) { _ in
      let routes = computeRoutes()
      lock.lock()
      let listeners = Array(routeListeners.values)
      lock.unlock()
      for listener in listeners {
        listener.callAndForget(routes)
      }
    }
  }

  private static func computeRoutes() -> [AudioRoute] {
    let avSession = AVAudioSession.sharedInstance()
    let activeOutputs = avSession.currentRoute.outputs
    let activeTypes = Set(activeOutputs.map { $0.portType })

    var routes: [AudioRoute] = [
      AudioRoute(
        id: "speaker",
        name: "Speaker",
        kind: .speaker,
        isActive: activeTypes.contains(.builtInSpeaker)
      ),
      AudioRoute(
        id: "earpiece",
        name: "Earpiece",
        kind: .earpiece,
        isActive: activeTypes.contains(.builtInReceiver)
      ),
    ]

    for output in activeOutputs {
      switch output.portType {
      case .bluetoothHFP, .bluetoothA2DP, .bluetoothLE:
        routes.append(
          AudioRoute(id: output.uid, name: output.portName, kind: .bluetooth, isActive: true)
        )
      case .headphones, .headsetMic, .usbAudio:
        routes.append(
          AudioRoute(id: output.uid, name: output.portName, kind: .wired, isActive: true)
        )
      default:
        break
      }
    }

    if let inputs = avSession.availableInputs {
      for input in inputs {
        if (input.portType == .bluetoothHFP || input.portType == .bluetoothLE),
           !routes.contains(where: { $0.id == input.uid }) {
          routes.append(
            AudioRoute(id: input.uid, name: input.portName, kind: .bluetooth, isActive: false)
          )
        }
      }
    }

    return routes
  }
}
