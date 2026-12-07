internal import AVFoundation
internal import CoreGraphics
internal import CoreVideo
internal import Darwin
internal import Foundation
internal import NitroWebRTCSPI
internal import WebRTC

/// One-shot Objective-C bootstrap hook invoked by `NitroWebRTCSPI.shared` when a companion
/// plugin accesses the SPI before `WebRTCEngine.shared` has been touched directly.
@objc(NitroWebRTCSPIBootstrap)
final class NitroWebRTCSPIBootstrap: NSObject {
  @objc static func ensureRegistered() {
    NitroWebRTCSPIImpl.registerIfNeeded()
  }
}

/// Bridges `NitroVideoFrame` <-> Chromium `RTCVideoFrame` without exposing `WebRTC` outside core.
enum NitroVideoFrameConverter {
  static func toSPIFrame(_ rtcFrame: RTCVideoFrame) -> NitroVideoFrame {
    let rotation = Int32(rtcFrame.rotation.rawValue)
    let timestampNs = rtcFrame.timeStampNs
    let buffer = rtcFrame.buffer

    let i420Provider: (@escaping (NitroI420Planes) -> Void) -> Bool = { consumer in
      let i420 = buffer.toI420()
      let planes = NitroI420Planes(
        width: i420.width,
        height: i420.height,
        dataY: i420.dataY,
        dataU: i420.dataU,
        dataV: i420.dataV,
        strideY: i420.strideY,
        strideU: i420.strideU,
        strideV: i420.strideV
      )
      consumer(planes)
      return true
    }

    if let cvBuffer = buffer as? RTCCVPixelBuffer {
      return NitroVideoFrame(
        pixelBuffer: cvBuffer.pixelBuffer,
        rotation: rotation,
        timestampNs: timestampNs,
        adaptedWidth: cvBuffer.width,
        adaptedHeight: cvBuffer.height,
        cropWidth: cvBuffer.cropWidth,
        cropHeight: cvBuffer.cropHeight,
        cropX: cvBuffer.cropX,
        cropY: cvBuffer.cropY,
        i420Provider: i420Provider
      )
    }

    return NitroVideoFrame(
      width: rtcFrame.width,
      height: rtcFrame.height,
      rotation: rotation,
      timestampNs: timestampNs,
      i420Provider: i420Provider
    )
  }

  static func toRTCFrame(_ spiFrame: NitroVideoFrame) -> RTCVideoFrame? {
    let rotation = toRTCRotation(spiFrame.rotation)

    if let pb = spiFrame.pixelBuffer {
      let pbW = Int32(CVPixelBufferGetWidth(pb))
      let pbH = Int32(CVPixelBufferGetHeight(pb))
      let rtcBuffer: RTCCVPixelBuffer
      if spiFrame.adaptedWidth == pbW &&
         spiFrame.adaptedHeight == pbH &&
         spiFrame.cropWidth == pbW &&
         spiFrame.cropHeight == pbH &&
         spiFrame.cropX == 0 &&
         spiFrame.cropY == 0 {
        rtcBuffer = RTCCVPixelBuffer(pixelBuffer: pb)
      } else {
        rtcBuffer = RTCCVPixelBuffer(
          pixelBuffer: pb,
          adaptedWidth: spiFrame.adaptedWidth,
          adaptedHeight: spiFrame.adaptedHeight,
          cropWidth: spiFrame.cropWidth,
          cropHeight: spiFrame.cropHeight,
          cropX: spiFrame.cropX,
          cropY: spiFrame.cropY
        )
      }
      return RTCVideoFrame(buffer: rtcBuffer, rotation: rotation, timeStampNs: spiFrame.timestampNs)
    }

    var builtBuffer: RTCMutableI420Buffer?
    let supplied = spiFrame.withI420Planes { planes in
      let width = planes.width
      let height = planes.height
      guard width > 0, height > 0 else { return }

      let dst = RTCMutableI420Buffer(width: width, height: height)
      let chromaW = Int(dst.chromaWidth)
      let chromaH = Int(dst.chromaHeight)
      let copyW = Int(width)
      let copyH = Int(height)

      let srcStrideY = Int(planes.strideY)
      let dstStrideY = Int(dst.strideY)
      for row in 0..<copyH {
        memcpy(
          dst.mutableDataY.advanced(by: row * dstStrideY),
          planes.dataY.advanced(by: row * srcStrideY),
          copyW
        )
      }

      let srcStrideU = Int(planes.strideU)
      let dstStrideU = Int(dst.strideU)
      let srcStrideV = Int(planes.strideV)
      let dstStrideV = Int(dst.strideV)
      for row in 0..<chromaH {
        memcpy(
          dst.mutableDataU.advanced(by: row * dstStrideU),
          planes.dataU.advanced(by: row * srcStrideU),
          chromaW
        )
        memcpy(
          dst.mutableDataV.advanced(by: row * dstStrideV),
          planes.dataV.advanced(by: row * srcStrideV),
          chromaW
        )
      }

      builtBuffer = dst
    }

    guard supplied, let buffer = builtBuffer else {
      return nil
    }
    return RTCVideoFrame(buffer: buffer, rotation: rotation, timeStampNs: spiFrame.timestampNs)
  }

  private static func toRTCRotation(_ degrees: Int32) -> RTCVideoRotation {
    let normalized = ((degrees % 360) + 360) % 360
    switch normalized {
    case 90: return ._90
    case 180: return ._180
    case 270: return ._270
    default: return ._0
    }
  }
}

/// Idempotent closure-backed registration token.
final class ClosureRegistrationToken: NitroRegistrationToken {
  private let lock = NSLock()
  private var onCancel: (() -> Void)?

  init(_ onCancel: @escaping () -> Void) {
    self.onCancel = onCancel
  }

  func cancel() {
    lock.lock()
    let handler = onCancel
    onCancel = nil
    lock.unlock()
    handler?()
  }
}

/// Adapts a `NitroVideoSink` onto Chromium's `RTCVideoRenderer` with immediate invalidation on cancel.
/// Holds `sink` weakly so a view/sink retaining its `NitroRegistrationToken` cannot form a reference cycle.
private final class RTCSinkRendererAdapter: NSObject, RTCVideoRenderer {
  private let lock = NSLock()
  private weak var sink: NitroVideoSink?

  init(sink: NitroVideoSink) {
    self.sink = sink
    super.init()
  }

  func invalidate() {
    lock.lock()
    sink = nil
    lock.unlock()
  }

  func setSize(_ size: CGSize) {}

  func renderFrame(_ frame: RTCVideoFrame?) {
    guard let frame else { return }
    lock.lock()
    let activeSink = sink
    lock.unlock()
    guard let activeSink else { return }
    activeSink.onFrame(NitroVideoFrameConverter.toSPIFrame(frame))
  }
}

/// Tracks a sink registration that automatically binds to `trackId` even if the track registers
/// later, and cleanly detaches on `cancel()`.
final class NitroVideoSinkBinding: NitroRegistrationToken {
  let trackId: String
  private let adapter: RTCSinkRendererAdapter
  private let attachLock = NSLock()
  private var attachedTrack: RTCVideoTrack?
  private var isCancelled = false
  private var onRemoveFromRegistry: (() -> Void)?

  init(trackId: String, sink: NitroVideoSink, onRemoveFromRegistry: @escaping () -> Void) {
    self.trackId = trackId
    self.adapter = RTCSinkRendererAdapter(sink: sink)
    self.onRemoveFromRegistry = onRemoveFromRegistry
  }

  func attach(to track: RTCVideoTrack) {
    attachLock.lock()
    defer { attachLock.unlock() }
    guard !isCancelled else { return }
    if attachedTrack === track { return }
    if let previous = attachedTrack {
      previous.remove(adapter)
    }
    attachedTrack = track
    track.add(adapter)
  }

  func detach(from track: RTCVideoTrack?) {
    attachLock.lock()
    defer { attachLock.unlock() }
    guard let current = attachedTrack else { return }
    if track == nil || current === track {
      current.remove(adapter)
      attachedTrack = nil
    }
  }

  func cancel() {
    attachLock.lock()
    if isCancelled {
      attachLock.unlock()
      return
    }
    isCancelled = true
    let oldTrack = attachedTrack
    attachedTrack = nil
    let removeClosure = onRemoveFromRegistry
    onRemoveFromRegistry = nil
    adapter.invalidate()
    attachLock.unlock()

    removeClosure?()
    oldTrack?.remove(adapter)
  }

  deinit {
    cancel()
  }
}

/// Chromium-backed implementation of `NitroExternalVideoSource` feeding `RTCVideoSource` + `RTCVideoTrack`.
private final class NitroExternalVideoSourceImpl: NitroExternalVideoSource {
  let trackId: String

  private let lock = NSLock()
  private var source: RTCVideoSource?
  private var capturer: RTCVideoCapturer?
  private var track: RTCVideoTrack?
  private var onStopCallback: (() -> Void)?
  private var isEnded = false
  private var didInvokeStop = false

  init(width: Int32, height: Int32, fps: Int32, onStop: @escaping () -> Void) {
    let factory = WebRTCEngine.shared.factory
    let videoSource = factory.videoSource()
    let resolvedWidth = max(16, width)
    let resolvedHeight = max(16, height)
    let resolvedFps = max(1, fps)
    if width > 0 && height > 0 && fps > 0 {
      videoSource.adaptOutputFormat(
        toWidth: resolvedWidth,
        height: resolvedHeight,
        fps: resolvedFps
      )
    }

    let id = "ext-video-\(UUID().uuidString)"
    let videoTrack = factory.videoTrack(with: videoSource, trackId: id)
    let videoCapturer = RTCVideoCapturer(delegate: videoSource)

    self.trackId = id
    self.source = videoSource
    self.capturer = videoCapturer
    self.track = videoTrack
    self.onStopCallback = onStop

    NitroWebRTCTrackRegistry.setExternalTrackMetadata(
      trackId: id,
      width: resolvedWidth,
      height: resolvedHeight,
      fps: resolvedFps
    )
    NitroWebRTCTrackRegistry.register(videoTrack)
    NitroWebRTCTrackRegistry.registerStopHandler(forTrackId: id) { [weak self] in
      self?.handleStopFromTrack()
    }
  }

  deinit {
    end()
  }

  func pushFrame(_ frame: NitroVideoFrame) {
    lock.lock()
    guard !isEnded, let activeSource = source, let activeCapturer = capturer else {
      lock.unlock()
      return
    }
    lock.unlock()

    guard let rtcFrame = NitroVideoFrameConverter.toRTCFrame(frame) else {
      return
    }
    guard let processed = NitroWebRTCTrackRegistry.processFrameOrDrop(rtcFrame, trackId: trackId) else {
      return
    }
    activeSource.capturer(activeCapturer, didCapture: processed)
  }

  func updateSettings(width: Int32, height: Int32, fps: Int32) {
    lock.lock()
    guard !isEnded, let activeSource = source, let activeTrack = track else {
      lock.unlock()
      return
    }
    lock.unlock()

    let resolvedWidth = max(16, width)
    let resolvedHeight = max(16, height)
    let resolvedFps = max(1, fps)

    NitroWebRTCTrackRegistry.setExternalTrackMetadata(
      trackId: trackId,
      width: resolvedWidth,
      height: resolvedHeight,
      fps: resolvedFps
    )
    activeSource.adaptOutputFormat(
      toWidth: resolvedWidth,
      height: resolvedHeight,
      fps: resolvedFps
    )
    WebRTCConverters.cachedVideoTrack(for: activeTrack)?.updateExternalSettings(
      width: resolvedWidth,
      height: resolvedHeight,
      fps: resolvedFps
    )
  }

  func end() {
    lock.lock()
    if isEnded {
      lock.unlock()
      return
    }
    isEnded = true
    let activeTrack = track
    track = nil
    source = nil
    capturer = nil
    onStopCallback = nil
    lock.unlock()

    if let activeTrack {
      activeTrack.isEnabled = false
      WebRTCConverters.cachedVideoTrack(for: activeTrack)?.notifyExternalEnded()
    }
    NitroWebRTCTrackRegistry.registerStopHandler(forTrackId: trackId, block: nil)
    NitroWebRTCTrackRegistry.clearExternalTrackMetadata(trackId: trackId)
    if let activeTrack {
      NitroWebRTCTrackRegistry.unregister(activeTrack)
    } else {
      NitroWebRTCTrackRegistry.unregister(trackId: trackId)
    }
  }

  private func handleStopFromTrack() {
    lock.lock()
    let callback: (() -> Void)?
    if !didInvokeStop {
      didInvokeStop = true
      callback = onStopCallback
      onStopCallback = nil
    } else {
      callback = nil
    }
    lock.unlock()

    callback?()
    end()
  }
}

/// Core implementation of `NitroWebRTCSPIProvider` registered with `NitroWebRTCSPI.shared`.
final class NitroWebRTCSPIImpl: NitroWebRTCSPIProvider {
  static let shared = NitroWebRTCSPIImpl()

  private static let registrationOnce: Void = {
    NitroWebRTCSPI.shared.registerProvider(NitroWebRTCSPIImpl.shared)
  }()

  static func registerIfNeeded() {
    _ = registrationOnce
  }

  private init() {}

  func attachVideoSink(trackId: String, sink: NitroVideoSink) -> NitroRegistrationToken {
    return NitroWebRTCTrackRegistry.attachVideoSink(trackId: trackId, sink: sink)
  }

  func addVideoProcessor(
    trackId: String,
    id: String,
    stage: NitroVideoProcessorStage,
    processor: NitroVideoFrameProcessor
  ) -> NitroRegistrationToken {
    return NitroWebRTCTrackRegistry.addVideoProcessor(
      trackId: trackId,
      id: id,
      stage: stage,
      processor: processor
    )
  }

  func removeVideoProcessor(trackId: String, id: String) {
    NitroWebRTCTrackRegistry.removeFrameProcessor(trackId: trackId, processorId: id)
  }

  func createExternalVideoSource(
    width: Int32,
    height: Int32,
    fps: Int32,
    onStop: @escaping () -> Void
  ) throws -> NitroExternalVideoSource {
    return NitroExternalVideoSourceImpl(
      width: width,
      height: height,
      fps: fps,
      onStop: onStop
    )
  }

  func adjustActiveVideoViews(_ delta: Int) {
    WebRTCEngine.shared.adjustVideoViews(delta)
  }

  func registerCryptorBridge(_ rawPtr: Int64) -> Int64 {
    return NitroWebRTCTrackRegistry.registerCryptorBridge(rawPtr)
  }

  func unregisterCryptorBridge(_ token: Int64) {
    NitroWebRTCTrackRegistry.unregisterCryptorBridge(token: token)
  }

  func listAudioTracks() -> [NitroTrackInfo] {
    return WebRTCEngine.shared.listAudioTracks()
  }

  func listVideoTracks() -> [NitroTrackInfo] {
    return WebRTCEngine.shared.listVideoTracks()
  }

  var activePeerConnectionCount: Int {
    return WebRTCEngine.shared.activePeerConnectionCount
  }

  func addTrackLifecycleListener(_ listener: NitroTrackLifecycleListener) -> NitroRegistrationToken {
    return WebRTCEngine.shared.addTrackLifecycleListener(listener)
  }

  func addConnectionCountListener(_ listener: NitroConnectionCountListener) -> NitroRegistrationToken {
    return WebRTCEngine.shared.addConnectionCountListener(listener)
  }

  func setTrackEnabled(trackId: String, enabled: Bool) -> Bool {
    return WebRTCEngine.shared.setTrackEnabled(trackId: trackId, enabled: enabled)
  }

  func setAllLocalAudioEnabled(_ enabled: Bool) {
    WebRTCEngine.shared.setAllLocalAudioEnabled(enabled)
  }

  func setAllLocalVideoEnabled(_ enabled: Bool) {
    WebRTCEngine.shared.setAllLocalVideoEnabled(enabled)
  }

  var supportsNativeAudioProcessing: Bool {
    return WebRTCEngine.shared.supportsNativeAudioProcessing
  }

  func setNativeAudioBridge(token: Int64) throws {
    try WebRTCEngine.shared.setNativeAudioBridge(token: token)
  }

  func attachAudioStage(
    id: String,
    stage: NitroAudioStage,
    handle: Int64
  ) throws -> NitroRegistrationToken {
    return try WebRTCEngine.shared.attachAudioStage(id: id, stage: stage, handle: handle)
  }

  func detachAudioStage(id: String) {
    WebRTCEngine.shared.detachAudioStage(id: id)
  }

  #if os(iOS)
  func notifyAudioSessionDidActivate(_ audioSession: AVAudioSession) {
    HybridAudioSession.handleCallKitAudioSessionDidActivate(audioSession)
  }

  func notifyAudioSessionDidDeactivate(_ audioSession: AVAudioSession) {
    HybridAudioSession.handleCallKitAudioSessionDidDeactivate(audioSession)
  }

  func setAudioPlayoutAndRecordingEnabled(_ enabled: Bool) {
    HybridAudioSession.setAudioPlayoutAndRecordingEnabled(enabled)
  }
  #endif
}
