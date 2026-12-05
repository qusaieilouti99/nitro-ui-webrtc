internal import CoreFoundation
internal import CoreImage
internal import CoreVideo
internal import Foundation
internal import Metal
internal import NitroWebRTCSPI
public import NitroModules

public final class HybridVideoProcessor: HybridVideoProcessorSpec {
  private static let builtinProcessorId = "com.nitroui.processors.builtin"
  private static let maxPoolBufferCount = 16
  private static let maxPoolEntries = 4

  private static let configLock = NSLock()
  private static let stateLock = NSLock()
  private static var activeFilters: [String: VideoFilterType] = [:]
  private static var activeProcessors: [String: BuiltinVideoFilterProcessor] = [:]
  private static var trackPools: [String: TrackPixelBufferPoolCache] = [:]

  private static let ciContext: CIContext = {
    if let device = NitroWebRTCSPI.shared.sharedMetalDevice {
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

  private final class TrackPixelBufferPoolCache {
    private let lock = NSLock()
    private var pools: [String: CVPixelBufferPool] = [:]
    private var poolOrder: [String] = []

    func dequeue(width: Int, height: Int, pixelFormat: OSType) -> CVPixelBuffer? {
      let key = "\(width)x\(height)_\(pixelFormat)"
      var evictedPools: [CVPixelBufferPool] = []

      lock.lock()
      var pool = pools[key]
      if pool != nil {
        if poolOrder.last != key {
          if let idx = poolOrder.firstIndex(of: key) {
            poolOrder.remove(at: idx)
          }
          poolOrder.append(key)
        }
      } else {
        let poolAttrs: [CFString: Any] = [
          kCVPixelBufferPoolMinimumBufferCountKey: 4,
        ]
        let bufferAttrs: [CFString: Any] = [
          kCVPixelBufferPixelFormatTypeKey: pixelFormat,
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
          while pools.count >= HybridVideoProcessor.maxPoolEntries, !poolOrder.isEmpty {
            let oldestKey = poolOrder.removeFirst()
            if let evicted = pools.removeValue(forKey: oldestKey) {
              evictedPools.append(evicted)
            }
          }
          pools[key] = createdPool
          poolOrder.append(key)
          pool = createdPool
        }
      }
      lock.unlock()

      for evicted in evictedPools {
        CVPixelBufferPoolFlush(evicted, .excessBuffers)
      }

      guard let pool else { return nil }
      let auxAttrs: [CFString: Any] = [
        kCVPixelBufferPoolAllocationThresholdKey: HybridVideoProcessor.maxPoolBufferCount,
      ]
      var pixelBuffer: CVPixelBuffer?
      let status = CVPixelBufferPoolCreatePixelBufferWithAuxAttributes(
        kCFAllocatorDefault,
        pool,
        auxAttrs as CFDictionary,
        &pixelBuffer
      )
      // Strictly honor the pool allocation threshold so backpressure drops frames cleanly
      // instead of allocating unbounded IOSurface memory.
      guard status == kCVReturnSuccess, let pixelBuffer else { return nil }
      return pixelBuffer
    }

    func flushAndClear() {
      lock.lock()
      let poolsToFlush = Array(pools.values)
      pools.removeAll()
      poolOrder.removeAll()
      lock.unlock()

      for pool in poolsToFlush {
        CVPixelBufferPoolFlush(pool, .excessBuffers)
      }
    }
  }

  private final class BuiltinVideoFilterProcessor: NitroVideoFrameProcessor {
    private let filter: VideoFilterType
    private let intensity: Double
    private let poolCache: TrackPixelBufferPoolCache

    init(filter: VideoFilterType, intensity: Double, poolCache: TrackPixelBufferPoolCache) {
      self.filter = filter
      self.intensity = intensity
      self.poolCache = poolCache
    }

    func process(frame: NitroVideoFrame) -> NitroVideoProcessResult {
      return HybridVideoProcessor.applyFilter(
        filter,
        intensity: intensity,
        poolCache: poolCache,
        to: frame
      )
    }

    func onDetach(trackId: String) {
      HybridVideoProcessor.handleDetach(trackId: trackId, processor: self)
    }
  }

  public static func setFilter(
    trackId: String,
    filter: VideoFilterType,
    intensity: Double?
  ) throws {
    if filter == .none {
      try clearFilter(trackId: trackId)
      return
    }

    let clampedIntensity = max(0.0, min(1.0, intensity ?? 0.85))
    configLock.lock()
    defer { configLock.unlock() }

    let processor: BuiltinVideoFilterProcessor
    stateLock.lock()
    let poolCache = trackPools[trackId] ?? TrackPixelBufferPoolCache()
    trackPools[trackId] = poolCache
    processor = BuiltinVideoFilterProcessor(
      filter: filter,
      intensity: clampedIntensity,
      poolCache: poolCache
    )
    activeFilters[trackId] = filter
    activeProcessors[trackId] = processor
    stateLock.unlock()

    _ = NitroWebRTCSPI.shared.addVideoProcessor(
      trackId: trackId,
      id: builtinProcessorId,
      stage: .effects,
      processor: processor
    )
  }

  public static func clearFilter(trackId: String) throws {
    configLock.lock()
    defer { configLock.unlock() }

    NitroWebRTCSPI.shared.removeVideoProcessor(
      trackId: trackId,
      id: builtinProcessorId
    )

    let leftoverPool: TrackPixelBufferPoolCache?
    stateLock.lock()
    activeProcessors.removeValue(forKey: trackId)
    activeFilters.removeValue(forKey: trackId)
    leftoverPool = trackPools.removeValue(forKey: trackId)
    stateLock.unlock()

    leftoverPool?.flushAndClear()
  }

  public static func getActiveFilter(trackId: String) throws -> VideoFilterType {
    stateLock.lock()
    defer { stateLock.unlock() }
    return activeFilters[trackId] ?? .none
  }

  private static func handleDetach(trackId: String, processor: BuiltinVideoFilterProcessor) {
    let evictedPool: TrackPixelBufferPoolCache?
    stateLock.lock()
    if activeProcessors[trackId] === processor {
      activeProcessors.removeValue(forKey: trackId)
      activeFilters.removeValue(forKey: trackId)
      evictedPool = trackPools.removeValue(forKey: trackId)
    } else {
      evictedPool = nil
    }
    stateLock.unlock()

    evictedPool?.flushAndClear()
  }

  private static func applyFilter(
    _ filter: VideoFilterType,
    intensity: Double,
    poolCache: TrackPixelBufferPoolCache,
    to frame: NitroVideoFrame
  ) -> NitroVideoProcessResult {
    if filter == .none {
      return .passThrough
    }
    guard let sourcePixelBuffer = frame.pixelBuffer else {
      // Fail closed while a filter is active so unfiltered frames never leak through.
      return .drop
    }
    let width = CVPixelBufferGetWidth(sourcePixelBuffer)
    let height = CVPixelBufferGetHeight(sourcePixelBuffer)
    guard width > 0, height > 0 else { return .drop }

    let inputImage = CIImage(cvPixelBuffer: sourcePixelBuffer)
    let extent = inputImage.extent
    let outputImage: CIImage

    // Use immutable, thread-safe functional CoreImage graphs (no shared mutable CIFilter state).
    switch filter {
    case .none:
      return .passThrough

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

    guard !outputImage.extent.isEmpty,
          outputImage.extent.width.isFinite,
          outputImage.extent.height.isFinite else {
      // Fail closed if CoreImage failed to construct a valid filtered output image.
      return .drop
    }

    let sourceFormat = CVPixelBufferGetPixelFormatType(sourcePixelBuffer)
    let outputFormat = matchedNV12PixelFormat(for: sourceFormat)
    guard let destBuffer = poolCache.dequeue(
      width: width,
      height: height,
      pixelFormat: outputFormat
    ) else {
      // Fail closed when the bounded pixel-buffer pool is exhausted under backpressure.
      return .drop
    }

    CVBufferRemoveAllAttachments(destBuffer)
    CVBufferPropagateAttachments(sourcePixelBuffer, destBuffer)
    ciContext.render(outputImage, to: destBuffer)
    let transformed = NitroVideoFrame(
      pixelBuffer: destBuffer,
      rotation: frame.rotation,
      timestampNs: frame.timestampNs,
      adaptedWidth: frame.adaptedWidth,
      adaptedHeight: frame.adaptedHeight,
      cropWidth: frame.cropWidth,
      cropHeight: frame.cropHeight,
      cropX: frame.cropX,
      cropY: frame.cropY
    )
    return .transformed(transformed)
  }

  private static func matchedNV12PixelFormat(for sourceFormat: OSType) -> OSType {
    switch sourceFormat {
    case kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange,
         kCVPixelFormatType_420YpCbCr10BiPlanarVideoRange:
      return kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange
    case kCVPixelFormatType_420YpCbCr8BiPlanarFullRange,
         kCVPixelFormatType_420YpCbCr10BiPlanarFullRange:
      return kCVPixelFormatType_420YpCbCr8BiPlanarFullRange
    default:
      return kCVPixelFormatType_420YpCbCr8BiPlanarFullRange
    }
  }
}
