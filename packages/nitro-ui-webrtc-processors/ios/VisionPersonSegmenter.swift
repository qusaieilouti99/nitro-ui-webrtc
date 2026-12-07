internal import CoreGraphics
internal import CoreImage
internal import CoreVideo
internal import Foundation
internal import ImageIO
internal import Vision

/// Runs Apple Vision `VNGeneratePersonSegmentationRequest` on the Apple Neural Engine / GPU,
/// aligns the returned upright matte back into raw `CVPixelBuffer` sensor coordinates, and applies
/// lightweight temporal EMA smoothing on a compact `L8` buffer (~48 KB at 256x192) so edges stay
/// flicker-free without retaining CoreImage DAGs across frames.
internal final class VisionPersonSegmenter {
  let quality: SegmentationQuality
  private let lock = NSLock()
  private let sequenceHandler = VNSequenceRequestHandler()
  private let request: VNGeneratePersonSegmentationRequest

  private var smoothedBytes: [UInt8] = []
  private var smoothedWidth: Int = 0
  private var smoothedHeight: Int = 0
  private var lastRotation: Int32 = -1

  init(quality: SegmentationQuality) {
    self.quality = quality
    let req = VNGeneratePersonSegmentationRequest()
    req.qualityLevel = (quality == .fast) ? .fast : .balanced
    req.outputPixelFormat = kCVPixelFormatType_OneComponent8
    self.request = req
  }

  static func normalizedRotation(_ rotation: Int32) -> Int32 {
    let mod = ((rotation % 360) + 360) % 360
    switch mod {
    case 90, 180, 270: return mod
    default: return 0
    }
  }

  /// EXIF orientation telling Vision how to rotate the raw sensor buffer to be upright.
  static func forwardOrientation(for rotation: Int32) -> CGImagePropertyOrientation {
    switch normalizedRotation(rotation) {
    case 90: return .right
    case 180: return .down
    case 270: return .left
    default: return .up
    }
  }

  /// Inverse EXIF orientation rotating an upright mask or virtual background back into raw sensor
  /// `CVPixelBuffer` coordinates so Chromium's downstream `frame.rotation` displays it upright.
  static func inverseOrientation(for rotation: Int32) -> CGImagePropertyOrientation {
    switch normalizedRotation(rotation) {
    case 90: return .left
    case 180: return .down
    case 270: return .right
    default: return .up
    }
  }

  /// Generates a person foreground alpha mask (`CIImage`) aligned to `targetExtent` in raw sensor
  /// buffer coordinates, with subtle edge feathering and temporal EMA stabilization.
  func segmentMask(
    for pixelBuffer: CVPixelBuffer,
    rotation: Int32,
    targetExtent: CGRect,
    edgeSoftness: Double
  ) -> CIImage? {
    guard targetExtent.width > 0, targetExtent.height > 0 else { return nil }
    let normRot = Self.normalizedRotation(rotation)
    let forward = Self.forwardOrientation(for: normRot)
    let inverse = Self.inverseOrientation(for: normRot)

    let snapshotData: Data
    let maskW: Int
    let maskH: Int

    lock.lock()
    do {
      try sequenceHandler.perform([request], on: pixelBuffer, orientation: forward)
    } catch {
      lock.unlock()
      return nil
    }

    guard let rawMaskBuffer = request.results?.first?.pixelBuffer else {
      lock.unlock()
      return nil
    }

    guard let blended = updateTemporalEmaLocked(rawMask: rawMaskBuffer, rotation: normRot) else {
      lock.unlock()
      return nil
    }
    snapshotData = blended.data
    maskW = blended.width
    maskH = blended.height
    lock.unlock()

    // `CIImage(bitmapData:..., format: .L8)` uses top-down row layout matching `CIImage(cvPixelBuffer:)`,
    // and holds an immutable Data snapshot safe for concurrent CoreImage rendering.
    var maskImage = CIImage(
      bitmapData: snapshotData,
      bytesPerRow: maskW,
      size: CGSize(width: maskW, height: maskH),
      format: .L8,
      colorSpace: nil
    )
    if inverse != .up {
      maskImage = maskImage.oriented(inverse)
    }

    let maskExtent = maskImage.extent
    guard maskExtent.width > 0, maskExtent.height > 0 else { return nil }

    let scaleX = targetExtent.width / maskExtent.width
    let scaleY = targetExtent.height / maskExtent.height
    maskImage = maskImage
      .transformed(by: CGAffineTransform(translationX: -maskExtent.origin.x, y: -maskExtent.origin.y))
      .transformed(by: CGAffineTransform(scaleX: scaleX, y: scaleY))

    let featherRadius = 0.5 + edgeSoftness * 3.5
    if featherRadius > 0.1 {
      maskImage = maskImage
        .clampedToExtent()
        .applyingFilter("CIGaussianBlur", parameters: [kCIInputRadiusKey: featherRadius])
        .cropped(to: targetExtent)
    } else {
      maskImage = maskImage.cropped(to: targetExtent)
    }
    return maskImage
  }

  func resetTemporalState() {
    lock.lock()
    smoothedBytes.removeAll(keepingCapacity: false)
    smoothedWidth = 0
    smoothedHeight = 0
    lastRotation = -1
    lock.unlock()
  }

  /// Blends `~78% current + ~22% previous` on the tiny L8 mask buffer (~48 KB)
  /// to eliminate hair/shoulder shimmer with minimal motion lag.
  private func updateTemporalEmaLocked(
    rawMask: CVPixelBuffer,
    rotation: Int32
  ) -> (data: Data, width: Int, height: Int)? {
    let w = CVPixelBufferGetWidth(rawMask)
    let h = CVPixelBufferGetHeight(rawMask)
    guard w > 0, h > 0 else { return nil }

    CVPixelBufferLockBaseAddress(rawMask, .readOnly)
    defer { CVPixelBufferUnlockBaseAddress(rawMask, .readOnly) }

    guard let srcBase = CVPixelBufferGetBaseAddress(rawMask)?.assumingMemoryBound(to: UInt8.self) else {
      return nil
    }
    let srcBpr = CVPixelBufferGetBytesPerRow(rawMask)
    let total = w * h

    let resetNeeded = (smoothedBytes.count != total)
      || (smoothedWidth != w)
      || (smoothedHeight != h)
      || (lastRotation != rotation)

    if resetNeeded {
      smoothedBytes = [UInt8](repeating: 0, count: total)
      smoothedBytes.withUnsafeMutableBufferPointer { dstBuf in
        guard let dstBase = dstBuf.baseAddress else { return }
        for y in 0..<h {
          dstBase.advanced(by: y * w).update(from: srcBase.advanced(by: y * srcBpr), count: w)
        }
      }
      smoothedWidth = w
      smoothedHeight = h
      lastRotation = rotation
    } else {
      // Integer EMA: 200/256 (~78%) current + 56/256 (~22%) previous.
      smoothedBytes.withUnsafeMutableBufferPointer { dstBuf in
        guard let dstBase = dstBuf.baseAddress else { return }
        for y in 0..<h {
          let srcRow = srcBase.advanced(by: y * srcBpr)
          let dstRow = dstBase.advanced(by: y * w)
          for x in 0..<w {
            let curr = Int(srcRow[x])
            let prev = Int(dstRow[x])
            dstRow[x] = UInt8((curr * 200 + prev * 56 + 128) >> 8)
          }
        }
      }
    }

    return (Data(smoothedBytes), w, h)
  }
}

/// Eagerly decodes and caps a local virtual background image off the capture thread (max 1920px,
/// EXIF-oriented), and caches aspect-fill, rotation-compensated `CIImage` variants keyed by
/// `(rawWidth, rawHeight, rotation)` so the capture thread never hits disk.
internal final class CachedVirtualBackground {
  private static let maxDimensionPx: Int = 1920

  let sourcePath: String
  private let uprightSource: CIImage
  private let lock = NSLock()
  private var cachedKey: String = ""
  private var cachedImage: CIImage?

  init(url: URL, rawPath: String) throws {
    guard let source = CGImageSourceCreateWithURL(url as CFURL, nil) else {
      throw VideoProcessorError.unreadableBackgroundImage(rawPath)
    }
    let options: [CFString: Any] = [
      kCGImageSourceCreateThumbnailFromImageAlways: true,
      kCGImageSourceCreateThumbnailWithTransform: true,
      kCGImageSourceShouldCacheImmediately: true,
      kCGImageSourceThumbnailMaxPixelSize: Self.maxDimensionPx,
    ]
    guard let cgImage = CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary),
          cgImage.width > 0,
          cgImage.height > 0 else {
      throw VideoProcessorError.unreadableBackgroundImage(rawPath)
    }
    self.sourcePath = rawPath
    let loaded = CIImage(cgImage: cgImage)
    self.uprightSource = loaded.transformed(
      by: CGAffineTransform(translationX: -loaded.extent.origin.x, y: -loaded.extent.origin.y)
    )
  }

  func image(forRawWidth rawWidth: Int, rawHeight: Int, rotation: Int32) -> CIImage {
    let normRot = VisionPersonSegmenter.normalizedRotation(rotation)
    let key = "\(rawWidth)x\(rawHeight)_\(normRot)"

    lock.lock()
    if cachedKey == key, let cachedImage {
      lock.unlock()
      return cachedImage
    }
    lock.unlock()

    let isQuarterTurn = (normRot == 90 || normRot == 270)
    let displayWidth = CGFloat(isQuarterTurn ? rawHeight : rawWidth)
    let displayHeight = CGFloat(isQuarterTurn ? rawWidth : rawHeight)
    let srcWidth = uprightSource.extent.width
    let srcHeight = uprightSource.extent.height

    // Aspect-fill into the upright display rectangle, then center-crop.
    let scale = max(displayWidth / srcWidth, displayHeight / srcHeight)
    let scaledWidth = srcWidth * scale
    let scaledHeight = srcHeight * scale
    let offsetX = (displayWidth - scaledWidth) * 0.5
    let offsetY = (displayHeight - scaledHeight) * 0.5

    var prepared = uprightSource
      .transformed(by: CGAffineTransform(scaleX: scale, y: scale))
      .transformed(by: CGAffineTransform(translationX: offsetX, y: offsetY))
      .cropped(to: CGRect(x: 0, y: 0, width: displayWidth, height: displayHeight))

    let inverse = VisionPersonSegmenter.inverseOrientation(for: normRot)
    if inverse != .up {
      prepared = prepared.oriented(inverse)
    }
    prepared = prepared.cropped(to: CGRect(x: 0, y: 0, width: CGFloat(rawWidth), height: CGFloat(rawHeight)))

    lock.lock()
    cachedKey = key
    cachedImage = prepared
    lock.unlock()
    return prepared
  }
}
