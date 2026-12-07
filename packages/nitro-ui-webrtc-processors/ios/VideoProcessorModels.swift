internal import CoreFoundation
internal import CoreGraphics
internal import CoreImage
internal import CoreVideo
internal import Foundation

internal enum VideoProcessorError: Error, LocalizedError {
  case emptyTrackId
  case missingBackgroundImagePath
  case unreadableBackgroundImage(String)
  case invalidHexColor(String)

  var errorDescription: String? {
    switch self {
    case .emptyTrackId:
      return "VideoProcessor requires a non-empty trackId (or \"*\")."
    case .missingBackgroundImagePath:
      return "Background mode 'image' requires a non-empty local imagePath."
    case .unreadableBackgroundImage(let path):
      return "Failed to load virtual background image at '\(path)'."
    case .invalidHexColor(let color):
      return "Invalid hex color '\(color)'. Expected #RGB or #RRGGBB."
    }
  }
}

internal struct RGBColor: Equatable, Sendable {
  let r: CGFloat
  let g: CGFloat
  let b: CGFloat
  let hex: String

  static let defaultStudio = RGBColor(r: 17.0 / 255.0, g: 24.0 / 255.0, b: 39.0 / 255.0, hex: "#111827")

  static func parse(_ raw: String?) throws -> RGBColor {
    guard let raw else { return .defaultStudio }
    let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !trimmed.isEmpty else { return .defaultStudio }
    var hexStr = trimmed
    if hexStr.hasPrefix("#") {
      hexStr.removeFirst()
    } else if hexStr.lowercased().hasPrefix("0x") {
      hexStr.removeFirst(2)
    }

    if hexStr.count == 3 {
      let chars = Array(hexStr)
      hexStr = "\(chars[0])\(chars[0])\(chars[1])\(chars[1])\(chars[2])\(chars[2])"
    }
    guard hexStr.count == 6, let value = UInt32(hexStr, radix: 16) else {
      throw VideoProcessorError.invalidHexColor(raw)
    }
    let r = CGFloat((value >> 16) & 0xFF) / 255.0
    let g = CGFloat((value >> 8) & 0xFF) / 255.0
    let b = CGFloat(value & 0xFF) / 255.0
    return RGBColor(r: r, g: g, b: b, hex: "#\(hexStr.uppercased())")
  }
}

internal struct NormalizedBackgroundConfig: Equatable, Sendable {
  let mode: BackgroundMode
  let blurIntensity: Double
  let imagePath: String?
  let imageUrl: URL?
  let color: RGBColor
  let edgeSoftness: Double
  let quality: SegmentationQuality

  static func normalize(_ raw: BackgroundConfig?) throws -> NormalizedBackgroundConfig? {
    guard let raw, raw.mode != .none else { return nil }
    let blurIntensity = clampUnit(raw.blurIntensity, fallback: 0.7)
    let edgeSoftness = clampUnit(raw.edgeSoftness, fallback: 0.35)
    let quality = raw.quality ?? .balanced
    let color = try RGBColor.parse(raw.color)

    var resolvedPath: String? = nil
    var resolvedUrl: URL? = nil
    if raw.mode == .image {
      let trimmed = (raw.imagePath ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
      guard !trimmed.isEmpty else {
        throw VideoProcessorError.missingBackgroundImagePath
      }
      let url: URL
      if trimmed.hasPrefix("file://") {
        if let parsed = URL(string: trimmed), parsed.isFileURL {
          url = parsed
        } else {
          let stripped = String(trimmed.dropFirst("file://".count))
          let decoded = stripped.removingPercentEncoding ?? stripped
          url = URL(fileURLWithPath: decoded)
        }
      } else {
        url = URL(fileURLWithPath: trimmed)
      }
      guard FileManager.default.isReadableFile(atPath: url.path) else {
        throw VideoProcessorError.unreadableBackgroundImage(trimmed)
      }
      resolvedPath = trimmed
      resolvedUrl = url
    }

    return NormalizedBackgroundConfig(
      mode: raw.mode,
      blurIntensity: blurIntensity,
      imagePath: resolvedPath,
      imageUrl: resolvedUrl,
      color: color,
      edgeSoftness: edgeSoftness,
      quality: quality
    )
  }

  func toPublicConfig() -> BackgroundConfig {
    return BackgroundConfig(
      mode: mode,
      blurIntensity: mode == .blur ? blurIntensity : nil,
      imagePath: mode == .image ? imagePath : nil,
      color: mode == .color ? color.hex : nil,
      edgeSoftness: edgeSoftness,
      quality: quality
    )
  }
}

internal struct NormalizedLightingConfig: Equatable, Sendable {
  let autoLowLight: Bool
  let lowLightStrength: Double
  let exposure: Double
  let contrast: Double
  let warmth: Double
  let saturation: Double

  var isActive: Bool {
    return autoLowLight
      || abs(exposure) > 0.001
      || abs(contrast) > 0.001
      || abs(warmth) > 0.001
      || abs(saturation) > 0.001
  }

  static func normalize(_ raw: LightingConfig?) -> NormalizedLightingConfig? {
    guard let raw else { return nil }
    let normalized = NormalizedLightingConfig(
      autoLowLight: raw.autoLowLight ?? false,
      lowLightStrength: clampUnit(raw.lowLightStrength, fallback: 0.65),
      exposure: clampSignedUnit(raw.exposure, fallback: 0.0),
      contrast: clampSignedUnit(raw.contrast, fallback: 0.0),
      warmth: clampSignedUnit(raw.warmth, fallback: 0.0),
      saturation: clampSignedUnit(raw.saturation, fallback: 0.0)
    )
    return normalized.isActive ? normalized : nil
  }

  func toPublicConfig() -> LightingConfig {
    return LightingConfig(
      autoLowLight: autoLowLight,
      lowLightStrength: autoLowLight ? lowLightStrength : nil,
      exposure: exposure,
      contrast: contrast,
      warmth: warmth,
      saturation: saturation
    )
  }
}

internal struct NormalizedBeautyConfig: Equatable, Sendable {
  let enabled: Bool
  let smoothing: Double
  let brighten: Double

  var isActive: Bool {
    return enabled && (smoothing > 0.001 || brighten > 0.001)
  }

  static func normalize(_ raw: BeautyConfig?) -> NormalizedBeautyConfig? {
    guard let raw else { return nil }
    let enabled = raw.enabled ?? true
    let normalized = NormalizedBeautyConfig(
      enabled: enabled,
      smoothing: clampUnit(raw.smoothing, fallback: 0.45),
      brighten: clampUnit(raw.brighten, fallback: 0.15)
    )
    return normalized.isActive ? normalized : nil
  }

  func toPublicConfig() -> BeautyConfig {
    return BeautyConfig(
      enabled: enabled,
      smoothing: smoothing,
      brighten: brighten
    )
  }
}

internal struct NormalizedProcessorConfig: Equatable, Sendable {
  let background: NormalizedBackgroundConfig?
  let lighting: NormalizedLightingConfig?
  let beauty: NormalizedBeautyConfig?
  let filter: VideoFilterType
  let filterIntensity: Double

  static let empty = NormalizedProcessorConfig(
    background: nil,
    lighting: nil,
    beauty: nil,
    filter: .none,
    filterIntensity: 0.85
  )

  var isActive: Bool {
    return background != nil || lighting != nil || beauty != nil || filter != .none
  }

  static func normalize(_ raw: VideoProcessorConfig) throws -> NormalizedProcessorConfig {
    let background = try NormalizedBackgroundConfig.normalize(raw.background)
    let lighting = NormalizedLightingConfig.normalize(raw.lighting)
    let beauty = NormalizedBeautyConfig.normalize(raw.beauty)
    let filter = raw.filter ?? .none
    let filterIntensity = clampUnit(raw.filterIntensity, fallback: 0.85)
    return NormalizedProcessorConfig(
      background: background,
      lighting: lighting,
      beauty: beauty,
      filter: filter,
      filterIntensity: filterIntensity
    )
  }

  func withFilter(_ nextFilter: VideoFilterType, intensity: Double?) -> NormalizedProcessorConfig {
    return NormalizedProcessorConfig(
      background: background,
      lighting: lighting,
      beauty: beauty,
      filter: nextFilter,
      filterIntensity: nextFilter == .none ? 0.85 : clampUnit(intensity, fallback: 0.85)
    )
  }

  func toPublicConfig() -> VideoProcessorConfig {
    return VideoProcessorConfig(
      background: background?.toPublicConfig(),
      lighting: lighting?.toPublicConfig(),
      beauty: beauty?.toPublicConfig(),
      filter: filter == .none ? nil : filter,
      filterIntensity: filter == .none ? nil : filterIntensity
    )
  }
}

internal final class VideoProcessorTelemetry {
  private let lock = NSLock()
  private var processedFrames: Double = 0
  private var droppedFrames: Double = 0
  private var averageProcessTimeMs: Double = 0
  private var averageSegmentationTimeMs: Double = 0
  private var detectedLuma: Double = 0
  private var appliedLowLightBoost: Double = 0

  func recordProcessed(
    processTimeMs: Double,
    segmentationTimeMs: Double?,
    detectedLuma: Double?,
    appliedLowLightBoost: Double?
  ) {
    lock.lock()
    processedFrames += 1
    if processedFrames == 1 {
      averageProcessTimeMs = processTimeMs
    } else {
      averageProcessTimeMs = averageProcessTimeMs * 0.9 + processTimeMs * 0.1
    }
    if let segMs = segmentationTimeMs {
      if averageSegmentationTimeMs == 0 {
        averageSegmentationTimeMs = segMs
      } else {
        averageSegmentationTimeMs = averageSegmentationTimeMs * 0.9 + segMs * 0.1
      }
    }
    if let luma = detectedLuma {
      self.detectedLuma = luma
    }
    if let boost = appliedLowLightBoost {
      self.appliedLowLightBoost = boost
    }
    lock.unlock()
  }

  func recordDropped() {
    lock.lock()
    droppedFrames += 1
    lock.unlock()
  }

  func reset() {
    lock.lock()
    processedFrames = 0
    droppedFrames = 0
    averageProcessTimeMs = 0
    averageSegmentationTimeMs = 0
    detectedLuma = 0
    appliedLowLightBoost = 0
    lock.unlock()
  }

  func snapshot() -> VideoProcessorStats {
    lock.lock()
    defer { lock.unlock() }
    return VideoProcessorStats(
      processedFrames: processedFrames,
      droppedFrames: droppedFrames,
      averageProcessTimeMs: averageProcessTimeMs,
      averageSegmentationTimeMs: averageSegmentationTimeMs,
      detectedLuma: detectedLuma,
      appliedLowLightBoost: appliedLowLightBoost
    )
  }
}

internal final class TrackPixelBufferPoolCache {
  private static let maxPoolBufferCount = 16
  private static let maxPoolEntries = 4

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
        while pools.count >= Self.maxPoolEntries, !poolOrder.isEmpty {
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
      kCVPixelBufferPoolAllocationThresholdKey: Self.maxPoolBufferCount,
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

@inline(__always)
internal func clampUnit(_ value: Double?, fallback: Double) -> Double {
  guard let value, value.isFinite else { return fallback }
  return max(0.0, min(1.0, value))
}

@inline(__always)
internal func clampSignedUnit(_ value: Double?, fallback: Double) -> Double {
  guard let value, value.isFinite else { return fallback }
  return max(-1.0, min(1.0, value))
}
