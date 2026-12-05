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

  public var errorDescription: String? {
    switch self {
    case .providerUnavailable:
      return "NitroWebRTC core provider is not linked or has not been registered."
    }
  }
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
}
