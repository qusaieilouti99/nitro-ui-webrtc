internal import CoreGraphics
internal import Foundation
internal import NitroWebRTCSPI
internal import NitroWebRTCSPIC
internal import os
internal import WebRTC

/// Process-wide ObjC-discoverable weak registry bridging live Chromium `RTCVideoTrack`
/// instances, shared `RTCPeerConnectionFactory`, composable staged GPU video frame processor
/// chains, auto-binding video sinks, opaque FrameCryptor handles, and track lifecycle hooks.
@objc(NitroWebRTCTrackRegistry)
final class NitroWebRTCTrackRegistry: NSObject {
  typealias FrameProcessorBlock = @convention(block) (RTCVideoFrame) -> RTCVideoFrame
  typealias AudioProcessorBlock = @convention(block) (
    UnsafeMutablePointer<Int16>, Int32, Int32, Int32
  ) -> Void
  typealias StopHandlerBlock = @convention(block) () -> Void

  struct ExternalTrackMetadata {
    let width: Int32
    let height: Int32
    let fps: Int32
  }

  private enum ProcessorPayload {
    case legacy(FrameProcessorBlock)
    case spi(NitroVideoFrameProcessor)
  }

  private struct ProcessorEntry {
    let registrationId: UUID
    let id: String
    let stage: NitroVideoProcessorStage
    let sequence: UInt64
    let payload: ProcessorPayload
  }

  private static let defaultProcessorId = "__default__"
  private static let lock = NSLock()
  private static let hasProcessorsFlag = OSAllocatedUnfairLock(initialState: false)
  private static let hasAudioProcessorsFlag = OSAllocatedUnfairLock(initialState: false)
  private static let tracks = NSMapTable<NSString, RTCVideoTrack>.strongToWeakObjects()
  private static var registrationCounts: [String: Int] = [:]
  private static var processorChains: [String: [ProcessorEntry]] = [:]
  private static var nextProcessorSequence: UInt64 = 1
  private static var sinkBindings: [String: [UUID: NitroVideoSinkBinding]] = [:]
  private static var audioProcessors: [String: AudioProcessorBlock] = [:]
  private static var stopHandlers: [String: StopHandlerBlock] = [:]
  private static var externalMetadata: [String: ExternalTrackMetadata] = [:]
  private static var nextCryptorToken: Int64 = 1
  private static var cryptorBridges: [Int64: Int64] = [:]
  private static var activeCryptorRetains: [Int64: Int] = [:]

  static var hasProcessors: Bool {
    return hasProcessorsFlag.withLock { $0 }
  }

  static func register(_ track: RTCVideoTrack) {
    let id = track.trackId
    let bindingsToAttach: [NitroVideoSinkBinding]
    lock.lock()
    tracks.setObject(track, forKey: id as NSString)
    registrationCounts[id, default: 0] += 1
    bindingsToAttach = sinkBindings[id].map { Array($0.values) } ?? []
    lock.unlock()

    for binding in bindingsToAttach {
      binding.attach(to: track)
    }
  }

  static func unregister(trackId: String) {
    var detachedProcessors: [NitroVideoFrameProcessor] = []
    var bindingsToDetach: [NitroVideoSinkBinding] = []
    var evictedTrack: RTCVideoTrack?

    lock.lock()
    let remaining = (registrationCounts[trackId] ?? 1) - 1
    if remaining <= 0 {
      registrationCounts.removeValue(forKey: trackId)
      evictedTrack = tracks.object(forKey: trackId as NSString)
      tracks.removeObject(forKey: trackId as NSString)
      if let removedChain = processorChains.removeValue(forKey: trackId) {
        for entry in removedChain {
          if case .spi(let proc) = entry.payload {
            detachedProcessors.append(proc)
          }
        }
      }
      stopHandlers.removeValue(forKey: trackId)
      externalMetadata.removeValue(forKey: trackId)
      bindingsToDetach = sinkBindings[trackId].map { Array($0.values) } ?? []
      let nonEmpty = !processorChains.isEmpty
      hasProcessorsFlag.withLock { $0 = nonEmpty }
    } else {
      registrationCounts[trackId] = remaining
    }
    lock.unlock()

    for binding in bindingsToDetach {
      binding.detach(from: evictedTrack)
    }
    for proc in detachedProcessors {
      proc.onDetach(trackId: trackId)
    }
  }

  static func setExternalTrackMetadata(trackId: String, width: Int32, height: Int32, fps: Int32) {
    lock.lock()
    externalMetadata[trackId] = ExternalTrackMetadata(width: width, height: height, fps: fps)
    lock.unlock()
  }

  static func externalTrackMetadata(trackId: String) -> ExternalTrackMetadata? {
    lock.lock()
    defer { lock.unlock() }
    return externalMetadata[trackId]
  }

  static func clearExternalTrackMetadata(trackId: String) {
    lock.lock()
    externalMetadata.removeValue(forKey: trackId)
    lock.unlock()
  }

  // MARK: - Auto-binding Video Sinks (SPI)

  static func attachVideoSink(trackId: String, sink: NitroVideoSink) -> NitroRegistrationToken {
    let bindingId = UUID()
    let binding = NitroVideoSinkBinding(trackId: trackId, sink: sink) {
      removeSinkBinding(trackId: trackId, bindingId: bindingId)
    }

    let existingTrack: RTCVideoTrack?
    lock.lock()
    var map = sinkBindings[trackId] ?? [:]
    map[bindingId] = binding
    sinkBindings[trackId] = map
    existingTrack = tracks.object(forKey: trackId as NSString)
    lock.unlock()

    if let existingTrack {
      binding.attach(to: existingTrack)
    }
    return binding
  }

  private static func removeSinkBinding(trackId: String, bindingId: UUID) {
    lock.lock()
    if var map = sinkBindings[trackId] {
      map.removeValue(forKey: bindingId)
      if map.isEmpty {
        sinkBindings.removeValue(forKey: trackId)
      } else {
        sinkBindings[trackId] = map
      }
    }
    lock.unlock()
  }

  // MARK: - ObjC Legacy Entrypoints (kept during companion migration)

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

  // MARK: - Composable Staged Video Processors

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
    var detached: [NitroVideoFrameProcessor] = []
    lock.lock()
    if var chain = processorChains[trackId] {
      chain.removeAll { entry in
        if entry.id == processorId {
          if case .spi(let proc) = entry.payload {
            detached.append(proc)
          }
          return true
        }
        return false
      }
      if chain.isEmpty {
        processorChains.removeValue(forKey: trackId)
      } else {
        processorChains[trackId] = chain
      }
      let nonEmpty = !processorChains.isEmpty
      hasProcessorsFlag.withLock { $0 = nonEmpty }
    }
    lock.unlock()

    for proc in detached {
      proc.onDetach(trackId: trackId)
    }
  }

  static func addFrameProcessor(
    trackId: String,
    processorId: String,
    block: @escaping FrameProcessorBlock
  ) {
    var replacedSpi: NitroVideoFrameProcessor?
    lock.lock()
    var chain = processorChains[trackId] ?? []
    if let existingIndex = chain.firstIndex(where: { $0.id == processorId }) {
      if case .spi(let oldProc) = chain[existingIndex].payload {
        replacedSpi = oldProc
      }
      chain.remove(at: existingIndex)
    }
    let seq = nextProcessorSequence
    nextProcessorSequence &+= 1
    let entry = ProcessorEntry(
      registrationId: UUID(),
      id: processorId,
      stage: .effects,
      sequence: seq,
      payload: .legacy(block)
    )
    chain.append(entry)
    chain.sort { lhs, rhs in
      if lhs.stage != rhs.stage {
        return lhs.stage < rhs.stage
      }
      return lhs.sequence < rhs.sequence
    }
    processorChains[trackId] = chain
    hasProcessorsFlag.withLock { $0 = true }
    lock.unlock()

    replacedSpi?.onDetach(trackId: trackId)
  }

  static func addVideoProcessor(
    trackId: String,
    id: String,
    stage: NitroVideoProcessorStage,
    processor: NitroVideoFrameProcessor
  ) -> NitroRegistrationToken {
    let registrationId = UUID()
    var replacedSpi: NitroVideoFrameProcessor?

    lock.lock()
    var chain = processorChains[trackId] ?? []
    if let existingIndex = chain.firstIndex(where: { $0.id == id }) {
      if case .spi(let oldProc) = chain[existingIndex].payload {
        replacedSpi = oldProc
      }
      chain.remove(at: existingIndex)
    }
    let seq = nextProcessorSequence
    nextProcessorSequence &+= 1
    let entry = ProcessorEntry(
      registrationId: registrationId,
      id: id,
      stage: stage,
      sequence: seq,
      payload: .spi(processor)
    )
    chain.append(entry)
    chain.sort { lhs, rhs in
      if lhs.stage != rhs.stage {
        return lhs.stage < rhs.stage
      }
      return lhs.sequence < rhs.sequence
    }
    processorChains[trackId] = chain
    hasProcessorsFlag.withLock { $0 = true }
    lock.unlock()

    if let replacedSpi, replacedSpi !== processor {
      replacedSpi.onDetach(trackId: trackId)
    }
    processor.onAttach(trackId: trackId)

    return ClosureRegistrationToken {
      removeVideoProcessorByRegistration(trackId: trackId, registrationId: registrationId)
    }
  }

  private static func removeVideoProcessorByRegistration(trackId: String, registrationId: UUID) {
    var detached: NitroVideoFrameProcessor?
    lock.lock()
    if var chain = processorChains[trackId],
       let idx = chain.firstIndex(where: { $0.registrationId == registrationId }) {
      let removed = chain.remove(at: idx)
      if case .spi(let proc) = removed.payload {
        detached = proc
      }
      if chain.isEmpty {
        processorChains.removeValue(forKey: trackId)
      } else {
        processorChains[trackId] = chain
      }
      let nonEmpty = !processorChains.isEmpty
      hasProcessorsFlag.withLock { $0 = nonEmpty }
    }
    lock.unlock()

    detached?.onDetach(trackId: trackId)
  }

  @objc(processFrame:trackId:)
  static func processFrameObjC(_ frame: AnyObject, trackId: String) -> AnyObject {
    guard let videoFrame = frame as? RTCVideoFrame else {
      return frame
    }
    return processFrame(videoFrame, trackId: trackId)
  }

  static func processFrame(_ frame: RTCVideoFrame, trackId: String) -> RTCVideoFrame {
    return processFrameOrDrop(frame, trackId: trackId) ?? frame
  }

  /// Executes all registered processors (track-specific then `"*"` wildcard) in stage order.
  /// Returns `nil` when a processor requests `.drop`.
  static func processFrameOrDrop(_ frame: RTCVideoFrame, trackId: String) -> RTCVideoFrame? {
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
      guard let next = runProcessorChain(specific, on: current) else {
        return nil
      }
      current = next
    }
    if let wildcard {
      guard let next = runProcessorChain(wildcard, on: current) else {
        return nil
      }
      current = next
    }
    return current
  }

  private static func runProcessorChain(
    _ chain: [ProcessorEntry],
    on initialFrame: RTCVideoFrame
  ) -> RTCVideoFrame? {
    var current = initialFrame
    for entry in chain {
      switch entry.payload {
      case .legacy(let block):
        current = block(current)
      case .spi(let processor):
        let spiFrame = NitroVideoFrameConverter.toSPIFrame(current)
        switch processor.process(frame: spiFrame) {
        case .passThrough:
          break
        case .transformed(let transformed):
          if let converted = NitroVideoFrameConverter.toRTCFrame(transformed) {
            current = converted
          }
        case .drop:
          return nil
        }
      }
    }
    return current
  }

  // MARK: - Audio Processors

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

  // MARK: - Video View Counter

  /// Accepts `NSNumber` so dynamic ObjC `performSelector:withObject:` calls match the ABI cleanly.
  @objc(adjustVideoViews:)
  static func adjustVideoViews(_ delta: NSNumber) {
    WebRTCEngine.shared.adjustVideoViews(delta.intValue)
  }

  static func adjustVideoViewsInt(_ delta: Int) {
    WebRTCEngine.shared.adjustVideoViews(delta)
  }

  // MARK: - Opaque FrameCryptor Handle Registry (TOCTOU-safe v2 retain/release)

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

  /// Resolves `token` and, for v2+ `NitroFrameCryptorBridge` instances, invokes `bridge->retain`
  /// under the registry lock to close the TOCTOU window between lookup and Chromium attachment.
  static func retainCryptorBridge(token: Int64) -> Int64? {
    guard token != 0 else { return nil }
    lock.lock()
    defer { lock.unlock() }
    guard let rawPtr = cryptorBridges[token], rawPtr != 0 else { return nil }
    let address = UInt(bitPattern: Int(truncatingIfNeeded: rawPtr))
    if let ptr = UnsafePointer<NitroFrameCryptorBridge>(bitPattern: address) {
      let bridge = ptr.pointee
      if bridge.magic == NITRO_FRAME_CRYPTOR_BRIDGE_MAGIC,
         bridge.version >= NITRO_FRAME_CRYPTOR_BRIDGE_VERSION,
         let retainFn = bridge.retain,
         bridge.release != nil {
        retainFn(bridge.context)
        activeCryptorRetains[rawPtr, default: 0] += 1
      }
    }
    return rawPtr
  }

  /// Releases a temporary v2 retain previously acquired by `retainCryptorBridge(token:)`.
  /// Invokes `bridge->release` strictly outside `lock` to prevent deadlock if dropping the last
  /// reference triggers `~CryptorCore()` -> `nitro_webrtc_unregister_frame_cryptor_bridge`.
  static func releaseCryptorBridge(rawPtr: Int64) {
    guard rawPtr != 0 else { return }
    var releaseFn: (@convention(c) (UnsafeMutableRawPointer?) -> Void)?
    var context: UnsafeMutableRawPointer?
    lock.lock()
    if let count = activeCryptorRetains[rawPtr], count > 0 {
      if count == 1 {
        activeCryptorRetains.removeValue(forKey: rawPtr)
      } else {
        activeCryptorRetains[rawPtr] = count - 1
      }
      let address = UInt(bitPattern: Int(truncatingIfNeeded: rawPtr))
      if let ptr = UnsafePointer<NitroFrameCryptorBridge>(bitPattern: address) {
        let bridge = ptr.pointee
        releaseFn = bridge.release
        context = bridge.context
      }
    }
    lock.unlock()
    releaseFn?(context)
  }

  /// Scoped helper ensuring every `retainCryptorBridge` is paired with `releaseCryptorBridge`.
  static func withRetainedCryptorBridge<T>(
    token: Int64,
    _ body: (Int64) throws -> T
  ) throws -> T? {
    guard let rawPtr = retainCryptorBridge(token: token) else {
      return nil
    }
    defer { releaseCryptorBridge(rawPtr: rawPtr) }
    return try body(rawPtr)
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
    guard let processed = NitroWebRTCTrackRegistry.processFrameOrDrop(frame, trackId: trackId) else {
      return
    }
    target.capturer(capturer, didCapture: processed)
  }
}
