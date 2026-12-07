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

  private struct WeakTrackEntry {
    let identity: ObjectIdentifier
    weak var track: RTCVideoTrack?
  }

  private struct WeakSinkBinding {
    weak var binding: NitroVideoSinkBinding?
  }

  private static let defaultProcessorId = "__default__"
  private static let lock = NSLock()
  private static let hasProcessorsFlag = OSAllocatedUnfairLock(initialState: false)
  private static let hasAudioProcessorsFlag = OSAllocatedUnfairLock(initialState: false)
  private static var trackStacks: [String: [WeakTrackEntry]] = [:]
  private static var processorChains: [String: [ProcessorEntry]] = [:]
  private static var nextProcessorSequence: UInt64 = 1
  private static var sinkBindings: [String: [UUID: WeakSinkBinding]] = [:]
  private static var audioProcessors: [String: AudioProcessorBlock] = [:]
  private static var stopHandlers: [String: StopHandlerBlock] = [:]
  private static var externalMetadata: [String: ExternalTrackMetadata] = [:]

  static var hasProcessors: Bool {
    return hasProcessorsFlag.withLock { $0 }
  }

  private static func liveBindingsLocked(for trackId: String) -> [NitroVideoSinkBinding] {
    guard var map = sinkBindings[trackId] else { return [] }
    var live: [NitroVideoSinkBinding] = []
    var deadIds: [UUID] = []
    for (id, weakBox) in map {
      if let binding = weakBox.binding {
        live.append(binding)
      } else {
        deadIds.append(id)
      }
    }
    if !deadIds.isEmpty {
      for id in deadIds {
        map.removeValue(forKey: id)
      }
      if map.isEmpty {
        sinkBindings.removeValue(forKey: trackId)
      } else {
        sinkBindings[trackId] = map
      }
    }
    return live
  }

  private static func activeTrackLocked(for trackId: String) -> RTCVideoTrack? {
    guard var stack = trackStacks[trackId] else { return nil }
    let originalCount = stack.count
    stack.removeAll { $0.track == nil }
    if stack.isEmpty {
      trackStacks.removeValue(forKey: trackId)
      return nil
    }
    if stack.count != originalCount {
      trackStacks[trackId] = stack
    }
    return stack.last?.track
  }

  static func register(_ track: RTCVideoTrack) {
    let id = track.trackId
    let bindingsToAttach: [NitroVideoSinkBinding]
    lock.lock()
    var stack = trackStacks[id] ?? []
    stack.removeAll { $0.track == nil }
    stack.append(WeakTrackEntry(identity: ObjectIdentifier(track), track: track))
    trackStacks[id] = stack
    bindingsToAttach = liveBindingsLocked(for: id)
    lock.unlock()

    for binding in bindingsToAttach {
      binding.attach(to: track)
    }
  }

  static func unregister(_ track: RTCVideoTrack) {
    unregister(trackId: track.trackId, trackIdentity: ObjectIdentifier(track))
  }

  static func unregister(trackId: String) {
    unregister(trackId: trackId, trackIdentity: nil)
  }

  private static func unregister(trackId: String, trackIdentity: ObjectIdentifier?) {
    var detachedProcessors: [NitroVideoFrameProcessor] = []
    var bindingsToDetach: [NitroVideoSinkBinding] = []
    var bindingsToRebind: [NitroVideoSinkBinding] = []
    var evictedTrack: RTCVideoTrack?
    var survivingTrack: RTCVideoTrack?

    lock.lock()
    var stack = trackStacks[trackId] ?? []
    let previousActive = stack.last(where: { $0.track != nil })?.track
    if let targetId = trackIdentity {
      if let idx = stack.lastIndex(where: { $0.identity == targetId }) {
        stack.remove(at: idx)
      } else if !stack.isEmpty {
        stack.removeLast()
      }
    } else if !stack.isEmpty {
      stack.removeLast()
    }
    stack.removeAll { $0.track == nil }

    if stack.isEmpty {
      trackStacks.removeValue(forKey: trackId)
      evictedTrack = previousActive
      if let removedChain = processorChains.removeValue(forKey: trackId) {
        for entry in removedChain {
          if case .spi(let proc) = entry.payload {
            detachedProcessors.append(proc)
          }
        }
      }
      stopHandlers.removeValue(forKey: trackId)
      externalMetadata.removeValue(forKey: trackId)
      bindingsToDetach = liveBindingsLocked(for: trackId)
      let nonEmpty = !processorChains.isEmpty
      hasProcessorsFlag.withLock { $0 = nonEmpty }
    } else {
      trackStacks[trackId] = stack
      let nextActive = stack.last?.track
      survivingTrack = nextActive
      if let nextActive, nextActive !== previousActive {
        bindingsToRebind = liveBindingsLocked(for: trackId)
      }
    }
    lock.unlock()

    if let survivingTrack {
      for binding in bindingsToRebind {
        binding.attach(to: survivingTrack)
      }
    } else {
      for binding in bindingsToDetach {
        binding.detach(from: evictedTrack)
      }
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
    map[bindingId] = WeakSinkBinding(binding: binding)
    sinkBindings[trackId] = map
    existingTrack = activeTrackLocked(for: trackId)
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
    return activeTrackLocked(for: trackId)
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

  // MARK: - Opaque FrameCryptor Handle Registry (backed by canonical NitroWebRTCSPIC C registry)

  /// Registers a native `NitroFrameCryptorBridge*` pointer and returns a non-zero opaque token.
  /// JS passes only this token into `RtpSender.setNativeFrameEncryptor` / `RtpReceiver.setNativeFrameDecryptor`
  /// so arbitrary JS integers can never be dereferenced as raw pointers in Chromium.
  static func registerCryptorBridge(_ rawPtr: Int64) -> Int64 {
    return nitro_webrtc_register_frame_cryptor_bridge(rawPtr)
  }

  static func unregisterCryptorBridge(token: Int64) {
    nitro_webrtc_unregister_frame_cryptor_bridge(token)
  }

  static func resolveCryptorBridge(token: Int64) -> Int64? {
    let rawPtr = nitro_webrtc_resolve_frame_cryptor_bridge(token)
    return rawPtr == 0 ? nil : rawPtr
  }

  /// Scoped helper ensuring every `nitro_webrtc_retain_frame_cryptor_bridge` is paired
  /// with `nitro_webrtc_release_frame_cryptor_bridge`.
  static func withRetainedCryptorBridge<T>(
    token: Int64,
    _ body: (Int64) throws -> T
  ) throws -> T? {
    guard token != 0 else { return nil }
    var wasRetained: Int32 = 0
    let rawPtr = nitro_webrtc_retain_frame_cryptor_bridge(token, &wasRetained)
    guard rawPtr != 0 else { return nil }
    defer {
      nitro_webrtc_release_frame_cryptor_bridge(rawPtr, wasRetained)
    }
    return try body(rawPtr)
  }

  // MARK: - Opaque FrameTransformer Handle Registry (backed by canonical NitroWebRTCSPIC C registry)

  /// Registers a native `NitroEncodedFrameTransformerBridge*` pointer and returns a non-zero opaque token.
  static func registerTransformerBridge(_ rawPtr: Int64) -> Int64 {
    return nitro_webrtc_register_frame_transformer_bridge(rawPtr)
  }

  static func unregisterTransformerBridge(token: Int64) {
    nitro_webrtc_unregister_frame_transformer_bridge(token)
  }

  static func resolveTransformerBridge(token: Int64) -> Int64? {
    let rawPtr = nitro_webrtc_resolve_frame_transformer_bridge(token)
    return rawPtr == 0 ? nil : rawPtr
  }

  /// Scoped helper ensuring every `nitro_webrtc_retain_frame_transformer_bridge` is paired
  /// with `nitro_webrtc_release_frame_transformer_bridge`.
  static func withRetainedTransformerBridge<T>(
    token: Int64,
    _ body: (Int64) throws -> T
  ) throws -> T? {
    guard token != 0 else { return nil }
    var wasRetained: Int32 = 0
    let rawPtr = nitro_webrtc_retain_frame_transformer_bridge(token, &wasRetained)
    guard rawPtr != 0 else { return nil }
    defer {
      nitro_webrtc_release_frame_transformer_bridge(rawPtr, wasRetained)
    }
    return try body(rawPtr)
  }

  // MARK: - Opaque AudioBridge Handle Registry (backed by canonical NitroWebRTCSPIC C registry)

  /// Registers a native `NitroAudioBridge*` (`NWA1`) pointer and returns a non-zero opaque token.
  static func registerAudioBridge(_ rawPtr: Int64) -> Int64 {
    return nitro_webrtc_register_audio_bridge(rawPtr)
  }

  static func unregisterAudioBridge(token: Int64) {
    nitro_webrtc_unregister_audio_bridge(token)
  }

  static func resolveAudioBridge(token: Int64) -> Int64? {
    let rawPtr = nitro_webrtc_resolve_audio_bridge(token)
    return rawPtr == 0 ? nil : rawPtr
  }

  /// Scoped helper ensuring every `nitro_webrtc_retain_audio_bridge` is paired
  /// with `nitro_webrtc_release_audio_bridge`.
  static func withRetainedAudioBridge<T>(
    token: Int64,
    _ body: (Int64) throws -> T
  ) throws -> T? {
    guard token != 0 else { return nil }
    var wasRetained: Int32 = 0
    let rawPtr = nitro_webrtc_retain_audio_bridge(token, &wasRetained)
    guard rawPtr != 0 else { return nil }
    defer {
      nitro_webrtc_release_audio_bridge(rawPtr, wasRetained)
    }
    return try body(rawPtr)
  }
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
