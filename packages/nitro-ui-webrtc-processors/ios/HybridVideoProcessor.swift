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

  private static var poolLock = NSLock()
  private static var pixelBufferPool: CVPixelBufferPool?
  private static var poolWidth: Int = 0
  private static var poolHeight: Int = 0

  public static func setFilter(
    trackId: String,
    filter: VideoFilterType,
    intensity: Double?
  ) throws {
    lock.lock()
    if filter == .none {
      activeFilters.removeValue(forKey: trackId)
    } else {
      activeFilters[trackId] = filter
    }
    lock.unlock()

    if filter == .none {
      registerProcessorBlock(trackId: trackId, block: nil)
      return
    }

    let clampedIntensity = max(0.0, min(1.0, intensity ?? 0.85))
    let block: @convention(block) (RTCVideoFrame) -> RTCVideoFrame = { frame in
      return applyFilter(filter, intensity: clampedIntensity, to: frame)
    }
    registerProcessorBlock(trackId: trackId, block: block)
  }

  public static func clearFilter(trackId: String) throws {
    lock.lock()
    activeFilters.removeValue(forKey: trackId)
    lock.unlock()
    registerProcessorBlock(trackId: trackId, block: nil)
  }

  public static func getActiveFilter(trackId: String) throws -> VideoFilterType {
    lock.lock()
    defer { lock.unlock() }
    return activeFilters[trackId] ?? .none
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

    switch filter {
    case .none:
      return frame

    case .blur:
      let radius = max(2.0, intensity * 18.0)
      if let f = CIFilter(name: "CIGaussianBlur") {
        f.setValue(inputImage.clampedToExtent(), forKey: kCIInputImageKey)
        f.setValue(radius, forKey: kCIInputRadiusKey)
        outputImage = (f.outputImage ?? inputImage).cropped(to: extent)
      } else {
        outputImage = inputImage
      }

    case .noir:
      if let f = CIFilter(name: "CIPhotoEffectNoir") {
        f.setValue(inputImage, forKey: kCIInputImageKey)
        outputImage = f.outputImage ?? inputImage
      } else {
        outputImage = inputImage
      }

    case .sepia:
      if let f = CIFilter(name: "CISepiaTone") {
        f.setValue(inputImage, forKey: kCIInputImageKey)
        f.setValue(intensity, forKey: kCIInputIntensityKey)
        outputImage = f.outputImage ?? inputImage
      } else {
        outputImage = inputImage
      }

    case .pixelate:
      let scale = max(4.0, intensity * 28.0)
      if let f = CIFilter(name: "CIPixellate") {
        f.setValue(inputImage.clampedToExtent(), forKey: kCIInputImageKey)
        f.setValue(scale, forKey: kCIInputScaleKey)
        outputImage = (f.outputImage ?? inputImage).cropped(to: extent)
      } else {
        outputImage = inputImage
      }

    case .vivid:
      if let f = CIFilter(name: "CIColorControls") {
        f.setValue(inputImage, forKey: kCIInputImageKey)
        f.setValue(1.0 + intensity * 0.9, forKey: kCIInputSaturationKey)
        f.setValue(1.0 + intensity * 0.25, forKey: kCIInputContrastKey)
        outputImage = f.outputImage ?? inputImage
      } else {
        outputImage = inputImage
      }

    case .invert:
      if let f = CIFilter(name: "CIColorInvert") {
        f.setValue(inputImage, forKey: kCIInputImageKey)
        outputImage = f.outputImage ?? inputImage
      } else {
        outputImage = inputImage
      }
    }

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
    poolLock.lock()
    defer { poolLock.unlock() }

    if pixelBufferPool == nil || poolWidth != width || poolHeight != height {
      pixelBufferPool = nil
      poolWidth = width
      poolHeight = height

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
      var pool: CVPixelBufferPool?
      let status = CVPixelBufferPoolCreate(
        kCFAllocatorDefault,
        poolAttrs as CFDictionary,
        bufferAttrs as CFDictionary,
        &pool
      )
      guard status == kCVReturnSuccess else { return nil }
      pixelBufferPool = pool
    }

    guard let pool = pixelBufferPool else { return nil }
    var pixelBuffer: CVPixelBuffer?
    let status = CVPixelBufferPoolCreatePixelBuffer(kCFAllocatorDefault, pool, &pixelBuffer)
    guard status == kCVReturnSuccess else { return nil }
    return pixelBuffer
  }
}
