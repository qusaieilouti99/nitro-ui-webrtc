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

  private static let maxPoolBufferCount = 6
  private static let poolLock = NSLock()
  private static var pixelBufferPools: [String: CVPixelBufferPool] = [:]

  private static let filterLock = NSLock()
  private static var cachedFilters: [VideoFilterType: CIFilter] = [:]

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

  private static func cachedCIFilter(for filter: VideoFilterType) -> CIFilter? {
    if let existing = cachedFilters[filter] {
      return existing
    }
    let name: String
    switch filter {
    case .none: return nil
    case .blur: name = "CIGaussianBlur"
    case .noir: name = "CIPhotoEffectNoir"
    case .sepia: name = "CISepiaTone"
    case .pixelate: name = "CIPixellate"
    case .vivid: name = "CIColorControls"
    case .invert: name = "CIColorInvert"
    }
    guard let created = CIFilter(name: name) else { return nil }
    cachedFilters[filter] = created
    return created
  }

  private static func registerProcessorBlock(
    trackId: String,
    block: (@convention(block) (RTCVideoFrame) -> RTCVideoFrame)?
  ) {
    guard let registryClass = NSClassFromString("NitroWebRTCTrackRegistry") as? NSObject.Type else {
      return
    }
    let selector = NSSelectorFromString("setFrameProcessorForTrackId:block:")
    guard registryClass.responds(to: selector) else { return }
    let blockObj: AnyObject? = block.map { unsafeBitCast($0, to: AnyObject.self) }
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

    filterLock.lock()
    if let f = cachedCIFilter(for: filter) {
      switch filter {
      case .none:
        outputImage = inputImage

      case .blur:
        let radius = max(2.0, intensity * 18.0)
        f.setValue(inputImage.clampedToExtent(), forKey: kCIInputImageKey)
        f.setValue(radius, forKey: kCIInputRadiusKey)
        outputImage = (f.outputImage ?? inputImage).cropped(to: extent)

      case .noir:
        f.setValue(inputImage, forKey: kCIInputImageKey)
        outputImage = f.outputImage ?? inputImage

      case .sepia:
        f.setValue(inputImage, forKey: kCIInputImageKey)
        f.setValue(intensity, forKey: kCIInputIntensityKey)
        outputImage = f.outputImage ?? inputImage

      case .pixelate:
        let scale = max(4.0, intensity * 28.0)
        f.setValue(inputImage.clampedToExtent(), forKey: kCIInputImageKey)
        f.setValue(scale, forKey: kCIInputScaleKey)
        outputImage = (f.outputImage ?? inputImage).cropped(to: extent)

      case .vivid:
        f.setValue(inputImage, forKey: kCIInputImageKey)
        f.setValue(1.0 + intensity * 0.9, forKey: kCIInputSaturationKey)
        f.setValue(1.0 + intensity * 0.25, forKey: kCIInputContrastKey)
        outputImage = f.outputImage ?? inputImage

      case .invert:
        f.setValue(inputImage, forKey: kCIInputImageKey)
        outputImage = f.outputImage ?? inputImage
      }
      // Release input CVPixelBuffer reference from the cached filter immediately.
      f.setValue(nil, forKey: kCIInputImageKey)
    } else {
      outputImage = inputImage
    }
    filterLock.unlock()

    guard let destBuffer = dequeueNV12PixelBuffer(width: width, height: height) else {
      return frame
    }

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
        kCVPixelBufferPoolMinimumBufferCountKey: 3,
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
    let status = CVPixelBufferPoolCreatePixelBufferWithAuxAttributes(
      kCFAllocatorDefault,
      pool,
      auxAttrs as CFDictionary,
      &pixelBuffer
    )
    guard status == kCVReturnSuccess else { return nil }
    return pixelBuffer
  }
}
