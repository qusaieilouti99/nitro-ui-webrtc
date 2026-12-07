import AVFoundation
import CoreGraphics
import CoreMedia
import CoreVideo
import Foundation
import Metal
import NitroWebRTCSPIC

/// Read-only view of planar I420 (YUV 4:2:0) frame planes valid for the duration of an
/// `i420Provider` invocation.
public final class NitroI420Planes {
  public let width: Int32
  public let height: Int32
  public let dataY: UnsafePointer<UInt8>
  public let dataU: UnsafePointer<UInt8>
  public let dataV: UnsafePointer<UInt8>
  public let strideY: Int32
  public let strideU: Int32
  public let strideV: Int32

  public init(
    width: Int32,
    height: Int32,
    dataY: UnsafePointer<UInt8>,
    dataU: UnsafePointer<UInt8>,
    dataV: UnsafePointer<UInt8>,
    strideY: Int32,
    strideU: Int32,
    strideV: Int32
  ) {
    self.width = width
    self.height = height
    self.dataY = dataY
    self.dataU = dataU
    self.dataV = dataV
    self.strideY = strideY
    self.strideU = strideU
    self.strideV = strideV
  }
}

/// Chromium-free video frame carrier shared between `NitroWebRTC` core and Apple companion
/// packages (video views, GPU processors, screen capture, custom video sources).
public final class NitroVideoFrame {
  public let width: Int32
  public let height: Int32
  /// Clockwise rotation in degrees: `0`, `90`, `180`, or `270`.
  public let rotation: Int32
  public let timestampNs: Int64
  public let pixelBuffer: CVPixelBuffer?
  public let adaptedWidth: Int32
  public let adaptedHeight: Int32
  public let cropWidth: Int32
  public let cropHeight: Int32
  public let cropX: Int32
  public let cropY: Int32
  public let i420Provider: ((@escaping (NitroI420Planes) -> Void) -> Bool)?

  /// Creates a `CVPixelBuffer`-backed frame while preserving optional Chromium crop/adaptation metadata.
  public init(
    pixelBuffer: CVPixelBuffer,
    rotation: Int32 = 0,
    timestampNs: Int64 = 0,
    adaptedWidth: Int32? = nil,
    adaptedHeight: Int32? = nil,
    cropWidth: Int32? = nil,
    cropHeight: Int32? = nil,
    cropX: Int32 = 0,
    cropY: Int32 = 0,
    i420Provider: ((@escaping (NitroI420Planes) -> Void) -> Bool)? = nil
  ) {
    let pbWidth = Int32(CVPixelBufferGetWidth(pixelBuffer))
    let pbHeight = Int32(CVPixelBufferGetHeight(pixelBuffer))
    let resolvedAdaptedW = adaptedWidth ?? pbWidth
    let resolvedAdaptedH = adaptedHeight ?? pbHeight
    self.width = resolvedAdaptedW
    self.height = resolvedAdaptedH
    self.rotation = rotation
    self.timestampNs = timestampNs
    self.pixelBuffer = pixelBuffer
    self.adaptedWidth = resolvedAdaptedW
    self.adaptedHeight = resolvedAdaptedH
    self.cropWidth = cropWidth ?? pbWidth
    self.cropHeight = cropHeight ?? pbHeight
    self.cropX = cropX
    self.cropY = cropY
    self.i420Provider = i420Provider
  }

  /// Creates a planar I420-backed frame without a `CVPixelBuffer`.
  public init(
    width: Int32,
    height: Int32,
    rotation: Int32 = 0,
    timestampNs: Int64 = 0,
    i420Provider: @escaping (@escaping (NitroI420Planes) -> Void) -> Bool
  ) {
    self.width = width
    self.height = height
    self.rotation = rotation
    self.timestampNs = timestampNs
    self.pixelBuffer = nil
    self.adaptedWidth = width
    self.adaptedHeight = height
    self.cropWidth = width
    self.cropHeight = height
    self.cropX = 0
    self.cropY = 0
    self.i420Provider = i420Provider
  }

  /// Invokes `body` with planar I420 pointers if this frame can supply I420 data.
  @discardableResult
  public func withI420Planes(_ body: @escaping (NitroI420Planes) -> Void) -> Bool {
    return i420Provider?(body) ?? false
  }
}

/// Output action returned by a `NitroVideoFrameProcessor`.
public enum NitroVideoProcessResult {
  case passThrough
  case transformed(NitroVideoFrame)
  case drop
}

/// Deterministic execution stage for composable video processor chains.
public enum NitroVideoProcessorStage: Int, Comparable {
  case preProcess = 100
  case segmentation = 200
  case effects = 300
  case overlay = 400
  case postProcess = 500

  public static func < (lhs: NitroVideoProcessorStage, rhs: NitroVideoProcessorStage) -> Bool {
    return lhs.rawValue < rhs.rawValue
  }
}

/// Deterministic execution stage for composable native `NitroAudioBridge` (`NWA1`) chains.
public enum NitroAudioStage: Int32, Comparable {
  case preProcess = 100
  case denoise = 200
  case mix = 300
  case postProcess = 400
  case tap = 500

  public static func < (lhs: NitroAudioStage, rhs: NitroAudioStage) -> Bool {
    return lhs.rawValue < rhs.rawValue
  }
}

/// Native video frame processor plugged into a local or external video track pipeline.
public protocol NitroVideoFrameProcessor: AnyObject {
  func onAttach(trackId: String)
  func process(frame: NitroVideoFrame) -> NitroVideoProcessResult
  func onDetach(trackId: String)
}

public extension NitroVideoFrameProcessor {
  func onAttach(trackId: String) {}
  func onDetach(trackId: String) {}
}

/// Video frame consumer attached to a track via `NitroWebRTCSPI.shared.attachVideoSink(...)`.
public protocol NitroVideoSink: AnyObject {
  func onFrame(_ frame: NitroVideoFrame)
}

/// Opaque cancellable handle returned for sink and processor registrations.
public protocol NitroRegistrationToken: AnyObject {
  func cancel()
}

/// External video source backed by a live Chromium `RTCVideoSource` + `RTCVideoTrack`.
public protocol NitroExternalVideoSource: AnyObject {
  var trackId: String { get }
  func pushFrame(_ frame: NitroVideoFrame)
  func updateSettings(width: Int32, height: Int32, fps: Int32)
  func end()
}

/// Errors thrown by `NitroWebRTCSPI` operations.
public enum NitroWebRTCSPIError: Error, LocalizedError {
  case providerUnavailable
  case unsupported(String)
  case invalidBridgeHandle(String)

  public var errorDescription: String? {
    switch self {
    case .providerUnavailable:
      return "NitroWebRTC core provider is not linked or has not been registered."
    case .unsupported(let message):
      return message
    case .invalidBridgeHandle(let message):
      return message
    }
  }
}

/// Media kind of a live native track exposed through `NitroWebRTCSPI`.
public enum NitroMediaKind: String {
  case audio
  case video
}

/// Lifecycle state of a live native track exposed through `NitroWebRTCSPI`.
public enum NitroTrackState: String {
  case live
  case ended
}

/// Immutable snapshot describing a live audio or video track managed by `NitroWebRTC`.
public struct NitroTrackInfo: Equatable {
  public let id: String
  public let kind: NitroMediaKind
  public let isLocal: Bool
  public let enabled: Bool
  public let muted: Bool
  public let readyState: NitroTrackState

  public init(
    id: String,
    kind: NitroMediaKind,
    isLocal: Bool,
    enabled: Bool,
    muted: Bool,
    readyState: NitroTrackState
  ) {
    self.id = id
    self.kind = kind
    self.isLocal = isLocal
    self.enabled = enabled
    self.muted = muted
    self.readyState = readyState
  }
}

/// Observer invoked by `NitroWebRTCSPI` when audio or video tracks start, update, or end.
public protocol NitroTrackLifecycleListener: AnyObject {
  func onTrackAdded(_ track: NitroTrackInfo)
  func onTrackUpdated(_ track: NitroTrackInfo)
  func onTrackRemoved(trackId: String, kind: NitroMediaKind)
}

public extension NitroTrackLifecycleListener {
  func onTrackAdded(_ track: NitroTrackInfo) {}
  func onTrackUpdated(_ track: NitroTrackInfo) {}
  func onTrackRemoved(trackId: String, kind: NitroMediaKind) {}
}

/// Observer invoked by `NitroWebRTCSPI` when the number of active PeerConnections changes.
public protocol NitroConnectionCountListener: AnyObject {
  func onActivePeerConnectionCountChanged(_ count: Int)
}

/// Strongly typed provider interface implemented by `NitroWebRTC` core.
public protocol NitroWebRTCSPIProvider: AnyObject {
  func attachVideoSink(trackId: String, sink: NitroVideoSink) -> NitroRegistrationToken
  func addVideoProcessor(
    trackId: String,
    id: String,
    stage: NitroVideoProcessorStage,
    processor: NitroVideoFrameProcessor
  ) -> NitroRegistrationToken
  func removeVideoProcessor(trackId: String, id: String)
  func createExternalVideoSource(
    width: Int32,
    height: Int32,
    fps: Int32,
    onStop: @escaping () -> Void
  ) throws -> NitroExternalVideoSource
  func adjustActiveVideoViews(_ delta: Int)
  func registerCryptorBridge(_ rawPtr: Int64) -> Int64
  func unregisterCryptorBridge(_ token: Int64)

  // Track & connection registry (for CallKit / Call Manager / PiP plugins)
  func listAudioTracks() -> [NitroTrackInfo]
  func listVideoTracks() -> [NitroTrackInfo]
  var activePeerConnectionCount: Int { get }
  func addTrackLifecycleListener(_ listener: NitroTrackLifecycleListener) -> NitroRegistrationToken
  func addConnectionCountListener(_ listener: NitroConnectionCountListener) -> NitroRegistrationToken
  func setTrackEnabled(trackId: String, enabled: Bool) -> Bool
  func setAllLocalAudioEnabled(_ enabled: Bool)
  func setAllLocalVideoEnabled(_ enabled: Bool)

  // Audio processing bridge (NWA1)
  var supportsNativeAudioProcessing: Bool { get }
  func setNativeAudioBridge(token: Int64) throws
  func attachAudioStage(id: String, stage: NitroAudioStage, handle: Int64) throws -> NitroRegistrationToken
  func detachAudioStage(id: String)

  // Synchronous native audio session handoff (for CallKit providers)
  #if os(iOS)
  func notifyAudioSessionDidActivate(_ audioSession: AVAudioSession)
  func notifyAudioSessionDidDeactivate(_ audioSession: AVAudioSession)
  func setAudioPlayoutAndRecordingEnabled(_ enabled: Bool)
  #endif
}

private final class NoOpRegistrationToken: NitroRegistrationToken {
  func cancel() {}
}

/// Process-wide Chromium-free SPI facade for Apple companion packages.
public final class NitroWebRTCSPI {
  public static let shared = NitroWebRTCSPI()

  public static var spiVersion: UInt32 {
    return nitro_webrtc_spi_version()
  }

  private static let defaultMetalDevice: MTLDevice? = MTLCreateSystemDefaultDevice()

  private let lock = NSLock()
  private let bootstrapLock = NSLock()
  private var _provider: NitroWebRTCSPIProvider?
  private var didAttemptBootstrap = false

  private init() {}

  /// Shared lazy `MTLDevice` to avoid redundant GPU context creation across views and processors.
  public var sharedMetalDevice: MTLDevice? {
    return Self.defaultMetalDevice
  }

  /// Registers the concrete `NitroWebRTC` core implementation backing this SPI.
  public func registerProvider(_ provider: NitroWebRTCSPIProvider) {
    lock.lock()
    _provider = provider
    didAttemptBootstrap = true
    lock.unlock()
  }

  private func ensureCoreBootstrapped() {
    bootstrapLock.lock()
    defer { bootstrapLock.unlock() }

    lock.lock()
    if _provider != nil || didAttemptBootstrap {
      lock.unlock()
      return
    }
    lock.unlock()

    if let cls = NSClassFromString("NitroWebRTCSPIBootstrap") as? NSObject.Type {
      let sel = NSSelectorFromString("ensureRegistered")
      if cls.responds(to: sel) {
        _ = cls.perform(sel)
      }
    }

    lock.lock()
    didAttemptBootstrap = true
    lock.unlock()
  }

  private func resolveProvider() -> NitroWebRTCSPIProvider? {
    lock.lock()
    if let existing = _provider {
      lock.unlock()
      return existing
    }
    let alreadyBootstrapped = didAttemptBootstrap
    lock.unlock()

    if !alreadyBootstrapped {
      ensureCoreBootstrapped()
    }

    lock.lock()
    let resolved = _provider
    lock.unlock()
    return resolved
  }

  /// Attaches a `NitroVideoSink` to `trackId`. If `trackId` is registered later, the sink
  /// automatically binds upon track registration; calling `token.cancel()` detaches immediately.
  public func attachVideoSink(trackId: String, sink: NitroVideoSink) -> NitroRegistrationToken {
    guard let provider = resolveProvider() else {
      return NoOpRegistrationToken()
    }
    return provider.attachVideoSink(trackId: trackId, sink: sink)
  }

  /// Registers a staged video frame processor on `trackId` (or `"*"` for all local tracks).
  public func addVideoProcessor(
    trackId: String,
    id: String,
    stage: NitroVideoProcessorStage,
    processor: NitroVideoFrameProcessor
  ) -> NitroRegistrationToken {
    guard let provider = resolveProvider() else {
      return NoOpRegistrationToken()
    }
    return provider.addVideoProcessor(
      trackId: trackId,
      id: id,
      stage: stage,
      processor: processor
    )
  }

  /// Removes a video frame processor by `(trackId, id)` and invokes `onDetach(trackId:)`.
  public func removeVideoProcessor(trackId: String, id: String) {
    resolveProvider()?.removeVideoProcessor(trackId: trackId, id: id)
  }

  /// Creates a live external video source backed by Chromium `RTCVideoSource` + `RTCVideoTrack`.
  public func createExternalVideoSource(
    width: Int32,
    height: Int32,
    fps: Int32,
    onStop: @escaping () -> Void
  ) throws -> NitroExternalVideoSource {
    guard let provider = resolveProvider() else {
      throw NitroWebRTCSPIError.providerUnavailable
    }
    return try provider.createExternalVideoSource(
      width: width,
      height: height,
      fps: fps,
      onStop: onStop
    )
  }

  /// Adjusts the active video view count reported by `WebRTCDebug.getStats()`.
  public func adjustActiveVideoViews(_ delta: Int) {
    resolveProvider()?.adjustActiveVideoViews(delta)
  }

  /// Registers a native `NitroFrameCryptorBridge*` pointer and returns an opaque handle token.
  public func registerCryptorBridge(_ rawPtr: Int64) -> Int64 {
    return nitro_webrtc_register_frame_cryptor_bridge(rawPtr)
  }

  /// Unregisters a previously registered opaque `NitroFrameCryptorBridge` handle token.
  public func unregisterCryptorBridge(_ token: Int64) {
    nitro_webrtc_unregister_frame_cryptor_bridge(token)
  }

  /// Registers a native `NitroEncodedFrameTransformerBridge*` pointer and returns an opaque handle token.
  public func registerFrameTransformerBridge(_ rawPtr: Int64) -> Int64 {
    return nitro_webrtc_register_frame_transformer_bridge(rawPtr)
  }

  /// Unregisters a previously registered opaque `NitroEncodedFrameTransformerBridge` handle token.
  public func unregisterFrameTransformerBridge(_ token: Int64) {
    nitro_webrtc_unregister_frame_transformer_bridge(token)
  }

  /// Registers a native `NitroAudioBridge*` (`NWA1`) pointer and returns an opaque handle token.
  public func registerAudioBridge(_ rawPtr: Int64) -> Int64 {
    return nitro_webrtc_register_audio_bridge(rawPtr)
  }

  /// Unregisters a previously registered opaque `NitroAudioBridge` (`NWA1`) handle token.
  public func unregisterAudioBridge(_ token: Int64) {
    nitro_webrtc_unregister_audio_bridge(token)
  }

  /// Returns `true` when the linked Chromium binary exposes `NitroAudioBridge` (`NWA1`) hooks.
  public var supportsNativeAudioProcessing: Bool {
    return resolveProvider()?.supportsNativeAudioProcessing ?? false
  }

  /// Attaches a registered opaque `NitroAudioBridge` (`NWA1`) token to stage `"default"` at
  /// `.denoise` (200) in Chromium's composite audio pipeline. Pass `0` to detach stage `"default"`
  /// while preserving other attached stages.
  public func setNativeAudioBridge(token: Int64) throws {
    guard let provider = resolveProvider() else {
      throw NitroWebRTCSPIError.providerUnavailable
    }
    try provider.setNativeAudioBridge(token: token)
  }

  /// Attaches a registered opaque `NitroAudioBridge` (`NWA1`) handle to the ordered multi-stage
  /// composite audio pipeline under `id` at `stage`.
  /// Replacing an existing `id` atomically swaps the stage without disturbing other stages.
  /// Calling `cancel()` on the returned token detaches this specific registration.
  public func attachAudioStage(
    id: String,
    stage: NitroAudioStage,
    handle: Int64
  ) throws -> NitroRegistrationToken {
    guard let provider = resolveProvider() else {
      throw NitroWebRTCSPIError.providerUnavailable
    }
    return try provider.attachAudioStage(id: id, stage: stage, handle: handle)
  }

  /// Detaches the audio bridge stage registered under `id`, preserving all other stages.
  public func detachAudioStage(id: String) {
    resolveProvider()?.detachAudioStage(id: id)
  }

  /// Returns snapshots of all currently live audio tracks (local and remote).
  public func listAudioTracks() -> [NitroTrackInfo] {
    return resolveProvider()?.listAudioTracks() ?? []
  }

  /// Returns snapshots of all currently live video tracks (local and remote).
  public func listVideoTracks() -> [NitroTrackInfo] {
    return resolveProvider()?.listVideoTracks() ?? []
  }

  /// Returns the current number of active (non-closed) PeerConnections.
  public var activePeerConnectionCount: Int {
    return resolveProvider()?.activePeerConnectionCount ?? 0
  }

  /// Subscribes to live track addition, state update, and removal events.
  /// The SPI holds `listener` weakly; callers must retain it for as long as desired.
  public func addTrackLifecycleListener(
    _ listener: NitroTrackLifecycleListener
  ) -> NitroRegistrationToken {
    guard let provider = resolveProvider() else {
      return NoOpRegistrationToken()
    }
    return provider.addTrackLifecycleListener(listener)
  }

  /// Subscribes to changes in the active PeerConnection count.
  /// The SPI holds `listener` weakly; callers must retain it for as long as desired.
  public func addConnectionCountListener(
    _ listener: NitroConnectionCountListener
  ) -> NitroRegistrationToken {
    guard let provider = resolveProvider() else {
      return NoOpRegistrationToken()
    }
    return provider.addConnectionCountListener(listener)
  }

  /// Immediately enables or disables a live audio or video track by `trackId`.
  /// Returns `true` if the track was found and updated.
  @discardableResult
  public func setTrackEnabled(trackId: String, enabled: Bool) -> Bool {
    return resolveProvider()?.setTrackEnabled(trackId: trackId, enabled: enabled) ?? false
  }

  /// Immediately enables or disables all live local audio tracks (e.g., native mute action).
  public func setAllLocalAudioEnabled(_ enabled: Bool) {
    resolveProvider()?.setAllLocalAudioEnabled(enabled)
  }

  /// Immediately enables or disables all live local video tracks (e.g., native camera pause).
  public func setAllLocalVideoEnabled(_ enabled: Bool) {
    resolveProvider()?.setAllLocalVideoEnabled(enabled)
  }

  #if os(iOS)
  /// Synchronously hands an activated `AVAudioSession` from CallKit (`provider(_:didActivate:)`)
  /// directly to Chromium's `RTCAudioSession` without an async JS round-trip.
  public func notifyAudioSessionDidActivate(_ audioSession: AVAudioSession) {
    resolveProvider()?.notifyAudioSessionDidActivate(audioSession)
  }

  /// Synchronously notifies Chromium's `RTCAudioSession` that CallKit deactivated the audio session.
  public func notifyAudioSessionDidDeactivate(_ audioSession: AVAudioSession) {
    resolveProvider()?.notifyAudioSessionDidDeactivate(audioSession)
  }

  /// Synchronously toggles Chromium's `RTCAudioSession.isAudioEnabled`.
  public func setAudioPlayoutAndRecordingEnabled(_ enabled: Bool) {
    resolveProvider()?.setAudioPlayoutAndRecordingEnabled(enabled)
  }
  #endif
}
