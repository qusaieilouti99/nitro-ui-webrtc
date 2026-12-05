internal import CoreFoundation
internal import CoreImage
internal import CoreVideo
internal import Foundation
internal import Metal
internal import WebRTC
public import NitroModules

public final class HybridVideoProcessor: HybridVideoProcessorSpec {
  private static let lock = NSLock()
  private static var activeFilters: [String: VideoFilterType] = [:]

  private static let ciContext: CIContext = {
    if let device = MTLCreateSystemDefaultDevice() {
      return CIContext(
        mtlDevice: device,
        options: [
          .cacheIntermediates: false,
          .priorityRequestLow: false,
        ]
      )
    }
    return CIContext(options: [.cacheIntermediates: false])
  }()

  private static let maxPoolBufferCount = 16
  private static let poolLock = NSLock()
  private static var pixelBufferPools: [String: CVPixelBufferPool] = [:]

  public static func setFilter(
    trackId: String,
    filter: VideoFilterType,
    intensity: Double?
  ) throws {
    if filter == .none {
      try clearFilter(trackId: trackId)
      return
    }

    lock.lock()
    activeFilters[trackId] = filter
    lock.unlock()

    let clampedIntensity = max(0.0, min(1.0, intensity ?? 0.85))
    let block: @convention(block) (RTCVideoFrame) -> RTCVideoFrame = { frame in
      return applyFilter(filter, intensity: clampedIntensity, to: frame)
    }
    registerProcessorBlock(trackId: trackId, block: block)
  }

  public static func clearFilter(trackId: String) throws {
    lock.lock()
    activeFilters.removeValue(forKey: trackId)
    let allCleared = activeFilters.isEmpty
    lock.unlock()

    registerProcessorBlock(trackId: trackId, block: nil)
    flushPools(removeAll: allCleared)
  }

  public static func getActiveFilter(trackId: String) throws -> VideoFilterType {
    lock.lock()
    defer { lock.unlock() }
    return activeFilters[trackId] ?? .none
  }

  private static func flushPools(removeAll: Bool) {
    poolLock.lock()
    for pool in pixelBufferPools.values {
      CVPixelBufferPoolFlush(pool, .excessBuffers)
    }
    if removeAll {
      pixelBufferPools.removeAll()
    }
    poolLock.unlock()
  }

  private static func registerProcessorBlock(
    trackId: String,
    block: (@convention(block) (RTCVideoFrame) -> RTCVideoFrame)?
  ) {
    guard let registryClass = NSClassFromString("NitroWebRTCTrackRegistry") as? NSObject.Type else {
      NSLog("[NitroWebRTCProcessors] NitroWebRTCTrackRegistry class not found")
      return
    }
    let selector = NSSelectorFromString("setFrameProcessorForTrackId:block:")
    guard registryClass.responds(to: selector) else {
      NSLog("[NitroWebRTCProcessors] setFrameProcessorForTrackId:block: selector not found")
      return
    }
    // Bridge via `as AnyObject` (not unsafeBitCast) so Swift copies capturing stack blocks to the heap under -O.
    let blockObj: AnyObject? = block.map { $0 as AnyObject }
    _ = registryClass.perform(selector, with: trackId, with: blockObj)
  }

  private static func applyFilter(
    _ filter: VideoFilterType,
    intensity: Double,
    to frame: RTCVideoFrame
  ) -> RTCVideoFrame {
    if filter == .none {
      return frame
    }
    guard let cvBuffer = frame.buffer as? RTCCVPixelBuffer else {
      return frame
    }
    let sourcePixelBuffer = cvBuffer.pixelBuffer
    let width = CVPixelBufferGetWidth(sourcePixelBuffer)
    let height = CVPixelBufferGetHeight(sourcePixelBuffer)
    guard width > 0, height > 0 else { return frame }

    let inputImage = CIImage(cvPixelBuffer: sourcePixelBuffer)
    let extent = inputImage.extent
    let outputImage: CIImage

    // Use immutable, thread-safe functional CoreImage graphs (no shared mutable CIFilter state).
    switch filter {
    case .none:
      outputImage = inputImage

    case .blur:
      let radius = max(2.0, intensity * 18.0)
      outputImage = inputImage
        .clampedToExtent()
        .applyingFilter("CIGaussianBlur", parameters: [kCIInputRadiusKey: radius])
        .cropped(to: extent)

    case .noir:
      outputImage = inputImage.applyingFilter("CIPhotoEffectNoir")

    case .sepia:
      outputImage = inputImage.applyingFilter(
        "CISepiaTone",
        parameters: [kCIInputIntensityKey: intensity]
      )

    case .pixelate:
      let scale = max(4.0, intensity * 28.0)
      outputImage = inputImage
        .clampedToExtent()
        .applyingFilter("CIPixellate", parameters: [kCIInputScaleKey: scale])
        .cropped(to: extent)

    case .vivid:
      outputImage = inputImage.applyingFilter(
        "CIColorControls",
        parameters: [
          kCIInputSaturationKey: 1.0 + intensity * 0.9,
          kCIInputContrastKey: 1.0 + intensity * 0.25,
        ]
      )

    case .invert:
      outputImage = inputImage.applyingFilter("CIColorInvert")
    }

    guard let destBuffer = dequeueNV12PixelBuffer(width: width, height: height) else {
      return frame
    }

    CVBufferPropagateAttachments(sourcePixelBuffer, destBuffer)
    ciContext.render(outputImage, to: destBuffer)
    let rtcDest = RTCCVPixelBuffer(pixelBuffer: destBuffer)
    return RTCVideoFrame(
      buffer: rtcDest,
      rotation: frame.rotation,
      timeStampNs: frame.timeStampNs
    )
  }

  private static func dequeueNV12PixelBuffer(width: Int, height: Int) -> CVPixelBuffer? {
    let key = "\(width)x\(height)"
    poolLock.lock()
    var pool = pixelBufferPools[key]
    if pool == nil {
      let poolAttrs: [CFString: Any] = [
        kCVPixelBufferPoolMinimumBufferCountKey: 4,
      ]
      let bufferAttrs: [CFString: Any] = [
        kCVPixelBufferPixelFormatTypeKey: kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange,
        kCVPixelBufferWidthKey: width,
        kCVPixelBufferHeightKey: height,
        kCVPixelBufferIOSurfacePropertiesKey: [:] as [String: Any],
        kCVPixelBufferMetalCompatibilityKey: true,
      ]
      var createdPool: CVPixelBufferPool?
      let status = CVPixelBufferPoolCreate(
        kCFAllocatorDefault,
        poolAttrs as CFDictionary,
        bufferAttrs as CFDictionary,
        &createdPool
      )
      if status == kCVReturnSuccess, let createdPool {
        pixelBufferPools[key] = createdPool
        pool = createdPool
      }
    }
    poolLock.unlock()

    guard let pool else { return nil }
    let auxAttrs: [CFString: Any] = [
      kCVPixelBufferPoolAllocationThresholdKey: maxPoolBufferCount,
    ]
    var pixelBuffer: CVPixelBuffer?
    var status = CVPixelBufferPoolCreatePixelBufferWithAuxAttributes(
      kCFAllocatorDefault,
      pool,
      auxAttrs as CFDictionary,
      &pixelBuffer
    )
    if status != kCVReturnSuccess {
      // Under transient encoder+compositor backpressure, fall back to standard pool dequeue
      // rather than silently dropping the active GPU filter.
      status = CVPixelBufferPoolCreatePixelBuffer(kCFAllocatorDefault, pool, &pixelBuffer)
    }
    guard status == kCVReturnSuccess else { return nil }
    return pixelBuffer
  }
}
