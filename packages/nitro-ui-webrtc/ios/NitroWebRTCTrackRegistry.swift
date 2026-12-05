internal import Foundation
internal import os
internal import WebRTC

/// Process-wide ObjC-discoverable weak registry bridging live Chromium `RTCVideoTrack`
/// instances, shared `RTCPeerConnectionFactory`, composable GPU video frame processor chains,
/// and track lifecycle hooks across NitroUI WebRTC packages without coupling Swift-C++ headers.
@objc(NitroWebRTCTrackRegistry)
final class NitroWebRTCTrackRegistry: NSObject {
  typealias FrameProcessorBlock = @convention(block) (RTCVideoFrame) -> RTCVideoFrame
  typealias AudioProcessorBlock = @convention(block) (
    UnsafeMutablePointer<Int16>, Int32, Int32, Int32
  ) -> Void
  typealias StopHandlerBlock = @convention(block) () -> Void

  private struct ProcessorEntry {
    let id: String
    let block: FrameProcessorBlock
  }

  private static let defaultProcessorId = "__default__"
  private static let lock = NSLock()
  private static let hasProcessorsFlag = OSAllocatedUnfairLock(initialState: false)
  private static let hasAudioProcessorsFlag = OSAllocatedUnfairLock(initialState: false)
  private static let tracks = NSMapTable<NSString, RTCVideoTrack>.strongToWeakObjects()
  private static var registrationCounts: [String: Int] = [:]
  private static var processorChains: [String: [ProcessorEntry]] = [:]
  private static var audioProcessors: [String: AudioProcessorBlock] = [:]
  private static var stopHandlers: [String: StopHandlerBlock] = [:]
  private static var nextCryptorToken: Int64 = 1
  private static var cryptorBridges: [Int64: Int64] = [:]

  static var hasProcessors: Bool {
    return hasProcessorsFlag.withLock { $0 }
  }

  static func register(_ track: RTCVideoTrack) {
    lock.lock()
    let id = track.trackId
    tracks.setObject(track, forKey: id as NSString)
    registrationCounts[id, default: 0] += 1
    lock.unlock()
  }

  static func unregister(trackId: String) {
    lock.lock()
    let remaining = (registrationCounts[trackId] ?? 1) - 1
    if remaining <= 0 {
      registrationCounts.removeValue(forKey: trackId)
      tracks.removeObject(forKey: trackId as NSString)
      processorChains.removeValue(forKey: trackId)
      stopHandlers.removeValue(forKey: trackId)
      let nonEmpty = !processorChains.isEmpty
      hasProcessorsFlag.withLock { $0 = nonEmpty }
    } else {
      registrationCounts[trackId] = remaining
    }
    lock.unlock()
  }

  @objc(warmUp)
  static func warmUpObjC() {
    WebRTCEngine.warmUp()
  }

  @objc(sharedFactory)
  static func sharedFactory() -> AnyObject {
    return WebRTCEngine.shared.factory
  }

  @objc(registerTrack:)
  static func registerTrackObjC(_ track: AnyObject) {
    if let videoTrack = track as? RTCVideoTrack {
      register(videoTrack)
    }
  }

  @objc(unregisterTrackId:)
  static func unregisterTrackIdObjC(_ trackId: String) {
    unregister(trackId: trackId)
  }

  @objc(trackForId:)
  static func track(forId trackId: String) -> AnyObject? {
    lock.lock()
    defer { lock.unlock() }
    return tracks.object(forKey: trackId as NSString)
  }

  @objc(registerStopHandlerForTrackId:block:)
  static func registerStopHandler(forTrackId trackId: String, block: StopHandlerBlock?) {
    lock.lock()
    if let block {
      stopHandlers[trackId] = block
    } else {
      stopHandlers.removeValue(forKey: trackId)
    }
    lock.unlock()
  }

  static func hasStopHandler(trackId: String) -> Bool {
    lock.lock()
    defer { lock.unlock() }
    return stopHandlers[trackId] != nil
  }

  static func invokeStopHandler(trackId: String) {
    lock.lock()
    let handler = stopHandlers.removeValue(forKey: trackId)
    lock.unlock()
    handler?()
  }

  @objc(setFrameProcessorForTrackId:block:)
  static func setFrameProcessor(forTrackId trackId: String, block: FrameProcessorBlock?) {
    if let block {
      addFrameProcessor(trackId: trackId, processorId: defaultProcessorId, block: block)
    } else {
      removeFrameProcessor(trackId: trackId, processorId: defaultProcessorId)
    }
  }

  @objc(addFrameProcessorForTrackId:processorId:block:)
  static func addFrameProcessorObjC(
    forTrackId trackId: String,
    processorId: String,
    block: @escaping FrameProcessorBlock
  ) {
    addFrameProcessor(trackId: trackId, processorId: processorId, block: block)
  }

  @objc(removeFrameProcessorForTrackId:processorId:)
  static func removeFrameProcessor(trackId: String, processorId: String) {
    lock.lock()
    if var chain = processorChains[trackId] {
      chain.removeAll { $0.id == processorId }
      if chain.isEmpty {
        processorChains.removeValue(forKey: trackId)
      } else {
        processorChains[trackId] = chain
      }
      let nonEmpty = !processorChains.isEmpty
      hasProcessorsFlag.withLock { $0 = nonEmpty }
    }
    lock.unlock()
  }

  static func addFrameProcessor(
    trackId: String,
    processorId: String,
    block: @escaping FrameProcessorBlock
  ) {
    lock.lock()
    var chain = processorChains[trackId] ?? []
    if let existingIndex = chain.firstIndex(where: { $0.id == processorId }) {
      chain[existingIndex] = ProcessorEntry(id: processorId, block: block)
    } else {
      chain.append(ProcessorEntry(id: processorId, block: block))
    }
    processorChains[trackId] = chain
    hasProcessorsFlag.withLock { $0 = true }
    lock.unlock()
  }

  @objc(processFrame:trackId:)
  static func processFrameObjC(_ frame: AnyObject, trackId: String) -> AnyObject {
    guard let videoFrame = frame as? RTCVideoFrame else {
      return frame
    }
    return processFrame(videoFrame, trackId: trackId)
  }

  static func processFrame(_ frame: RTCVideoFrame, trackId: String) -> RTCVideoFrame {
    guard hasProcessorsFlag.withLock({ $0 }) else {
      return frame
    }
    lock.lock()
    if processorChains.isEmpty {
      lock.unlock()
      return frame
    }
    let specific = processorChains[trackId]
    let wildcard = (trackId != "*") ? processorChains["*"] : nil
    lock.unlock()

    if specific == nil && wildcard == nil {
      return frame
    }

    var current = frame
    if let specific {
      for entry in specific {
        current = entry.block(current)
      }
    }
    if let wildcard {
      for entry in wildcard {
        current = entry.block(current)
      }
    }
    return current
  }

  @objc(setAudioProcessorForTrackId:block:)
  static func setAudioProcessor(forTrackId trackId: String, block: AudioProcessorBlock?) {
    lock.lock()
    if let block {
      audioProcessors[trackId] = block
    } else {
      audioProcessors.removeValue(forKey: trackId)
    }
    let nonEmpty = !audioProcessors.isEmpty
    hasAudioProcessorsFlag.withLock { $0 = nonEmpty }
    lock.unlock()
  }

  static func processAudioSamples(
    _ samples: UnsafeMutablePointer<Int16>,
    frameCount: Int32,
    sampleRate: Int32,
    channels: Int32,
    trackId: String
  ) {
    guard hasAudioProcessorsFlag.withLock({ $0 }) else {
      return
    }
    lock.lock()
    if audioProcessors.isEmpty {
      lock.unlock()
      return
    }
    if trackId == "*" {
      let allProcs = Array(audioProcessors.values)
      lock.unlock()
      for proc in allProcs {
        proc(samples, frameCount, sampleRate, channels)
      }
      return
    }
    let specific = audioProcessors[trackId]
    let wildcard = audioProcessors["*"]
    lock.unlock()
    specific?(samples, frameCount, sampleRate, channels)
    wildcard?(samples, frameCount, sampleRate, channels)
  }

  /// Accepts `NSNumber` so dynamic ObjC `performSelector:withObject:` calls match the ABI cleanly.
  @objc(adjustVideoViews:)
  static func adjustVideoViews(_ delta: NSNumber) {
    WebRTCEngine.shared.adjustVideoViews(delta.intValue)
  }

  static func adjustVideoViewsInt(_ delta: Int) {
    WebRTCEngine.shared.adjustVideoViews(delta)
  }

  /// Registers a native `NitroFrameCryptorBridge*` pointer and returns a non-zero opaque token.
  /// JS passes only this token into `RtpSender.setNativeFrameEncryptor` / `RtpReceiver.setNativeFrameDecryptor`
  /// so arbitrary JS integers can never be dereferenced as raw pointers in Chromium.
  static func registerCryptorBridge(_ rawPtr: Int64) -> Int64 {
    guard rawPtr != 0 else { return 0 }
    lock.lock()
    defer { lock.unlock() }
    let token = nextCryptorToken
    nextCryptorToken &+= 1
    if nextCryptorToken <= 0 {
      nextCryptorToken = 1
    }
    cryptorBridges[token] = rawPtr
    return token
  }

  static func unregisterCryptorBridge(token: Int64) {
    guard token != 0 else { return }
    lock.lock()
    cryptorBridges.removeValue(forKey: token)
    lock.unlock()
  }

  static func resolveCryptorBridge(token: Int64) -> Int64? {
    guard token != 0 else { return nil }
    lock.lock()
    defer { lock.unlock() }
    return cryptorBridges[token]
  }
}

@_cdecl("nitro_webrtc_register_frame_cryptor_bridge")
public func nitroWebRTCRegisterFrameCryptorBridge(_ rawPtr: Int64) -> Int64 {
  return NitroWebRTCTrackRegistry.registerCryptorBridge(rawPtr)
}

@_cdecl("nitro_webrtc_unregister_frame_cryptor_bridge")
public func nitroWebRTCUnregisterFrameCryptorBridge(_ token: Int64) {
  NitroWebRTCTrackRegistry.unregisterCryptorBridge(token: token)
}

/// Zero-overhead capturer delegate proxy that invokes any registered native video
/// frame processor chain before handing frames to Chromium's `RTCVideoSource`.
final class ProcessingCapturerDelegate: NSObject, RTCVideoCapturerDelegate {
  private let target: RTCVideoSource
  private let trackId: String

  init(target: RTCVideoSource, trackId: String) {
    self.target = target
    self.trackId = trackId
    super.init()
  }

  func capturer(_ capturer: RTCVideoCapturer, didCapture frame: RTCVideoFrame) {
    let processed = NitroWebRTCTrackRegistry.processFrame(frame, trackId: trackId)
    target.capturer(capturer, didCapture: processed)
  }
}
