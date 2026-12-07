internal import CoreFoundation
internal import CoreGraphics
internal import CoreImage
internal import CoreVideo
internal import Foundation
internal import Metal
internal import NitroWebRTCSPI
internal import QuartzCore
internal import NitroModules

public final class HybridVideoProcessor: HybridVideoProcessorSpec {
  private static let builtinProcessorId = "com.nitroui.processors.builtin"

  private static let configLock = NSLock()
  private static let stateLock = NSLock()
  private static var activeConfigs: [String: NormalizedProcessorConfig] = [:]
  private static var activeProcessors: [String: BuiltinVideoPipelineProcessor] = [:]
  private static var trackPools: [String: TrackPixelBufferPoolCache] = [:]
  private static var trackTelemetry: [String: VideoProcessorTelemetry] = [:]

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

  private final class BuiltinVideoPipelineProcessor: NitroVideoFrameProcessor {
    let config: NormalizedProcessorConfig
    private let poolCache: TrackPixelBufferPoolCache
    private let telemetry: VideoProcessorTelemetry
    let segmenter: VisionPersonSegmenter?
    let virtualBackground: CachedVirtualBackground?

    // Low-light EMA state (guarded by lumaLock for wildcard "*" safety across tracks).
    private let lumaLock = NSLock()
    private var lumaFrameCounter: Int = 0
    private var emaLuma: Double = -1.0

    // Tracks whether this processor still owns `segmenter` or transferred it to a replacement.
    private let ownershipLock = NSLock()
    private var ownsSegmenter: Bool = true

    init(
      config: NormalizedProcessorConfig,
      poolCache: TrackPixelBufferPoolCache,
      telemetry: VideoProcessorTelemetry,
      segmenter: VisionPersonSegmenter?,
      virtualBackground: CachedVirtualBackground?
    ) {
      self.config = config
      self.poolCache = poolCache
      self.telemetry = telemetry
      self.segmenter = segmenter
      self.virtualBackground = virtualBackground
    }

    func relinquishSegmenterOwnership() {
      ownershipLock.lock()
      ownsSegmenter = false
      ownershipLock.unlock()
    }

    func process(frame: NitroVideoFrame) -> NitroVideoProcessResult {
      let result = HybridVideoProcessor.processFrame(
        frame: frame,
        config: config,
        poolCache: poolCache,
        telemetry: telemetry,
        segmenter: segmenter,
        virtualBackground: virtualBackground,
        measureLuma: { pixelBuffer in
          return self.updateAutoLowLight(for: pixelBuffer)
        }
      )
      if case .drop = result {
        telemetry.recordDropped()
      }
      return result
    }

    func onDetach(trackId: String) {
      ownershipLock.lock()
      let shouldResetSegmenter = ownsSegmenter
      ownershipLock.unlock()
      if shouldResetSegmenter {
        segmenter?.resetTemporalState()
      }
      HybridVideoProcessor.handleDetach(trackId: trackId, processor: self)
    }

    /// Sparse 16x16 luma sampling directly from NV12 Plane 0 every 4 frames (~2 microseconds,
    /// zero GPU readback) with smooth EMA filtering to avoid brightness pumping.
    private func updateAutoLowLight(for pixelBuffer: CVPixelBuffer) -> (luma: Double, boost: Double) {
      guard let lighting = config.lighting, lighting.autoLowLight else {
        return (0.0, 0.0)
      }
      lumaLock.lock()
      let shouldSample = (emaLuma < 0.0) || (lumaFrameCounter % 4 == 0)
      lumaFrameCounter &+= 1
      let currentEma = emaLuma
      lumaLock.unlock()

      var measured = currentEma
      if shouldSample {
        if let sample = HybridVideoProcessor.sampleLumaFast(pixelBuffer) {
          lumaLock.lock()
          if emaLuma < 0.0 {
            emaLuma = sample
          } else {
            emaLuma = emaLuma * 0.92 + sample * 0.08
          }
          measured = emaLuma
          lumaLock.unlock()
        }
      }

      if measured < 0.0 {
        return (0.5, 0.0)
      }
      // Target comfortable mid-tone brightness (~0.42). Above 0.44, apply zero boost.
      let targetLuma = 0.44
      let deficit = max(0.0, (targetLuma - measured) / targetLuma)
      let boost = min(1.0, deficit) * lighting.lowLightStrength
      return (measured, boost)
    }
  }

  // MARK: - Public Spec API

  public static func setConfig(trackId: String, config: VideoProcessorConfig) throws {
    let trimmedTrackId = trackId.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !trimmedTrackId.isEmpty else {
      throw VideoProcessorError.emptyTrackId
    }
    let normalized = try NormalizedProcessorConfig.normalize(config)
    try applyNormalizedConfig(trackId: trimmedTrackId, normalized: normalized)
  }

  public static func getConfig(trackId: String) throws -> VideoProcessorConfig {
    let key = trackId.trimmingCharacters(in: .whitespacesAndNewlines)
    stateLock.lock()
    let cfg = activeConfigs[key] ?? .empty
    stateLock.unlock()
    return cfg.toPublicConfig()
  }

  public static func clearConfig(trackId: String) throws {
    let key = trackId.trimmingCharacters(in: .whitespacesAndNewlines)
    configLock.lock()
    defer { configLock.unlock() }

    NitroWebRTCSPI.shared.removeVideoProcessor(
      trackId: key,
      id: builtinProcessorId
    )

    let leftoverPool: TrackPixelBufferPoolCache?
    stateLock.lock()
    activeProcessors.removeValue(forKey: key)
    activeConfigs.removeValue(forKey: key)
    leftoverPool = trackPools.removeValue(forKey: key)
    stateLock.unlock()

    leftoverPool?.flushAndClear()
  }

  public static func getCapabilities() throws -> VideoProcessorCapabilities {
    return VideoProcessorCapabilities(
      supportsGpuPipeline: true,
      supportsPersonSegmentation: true,
      supportsVirtualBackground: true,
      supportsLowLightEnhancement: true,
      supportsBeauty: true,
      segmentationBackend: .appleVision
    )
  }

  public static func getStats(trackId: String) throws -> VideoProcessorStats {
    let key = trackId.trimmingCharacters(in: .whitespacesAndNewlines)
    stateLock.lock()
    let telemetry = trackTelemetry[key]
    stateLock.unlock()
    return telemetry?.snapshot() ?? VideoProcessorStats(
      processedFrames: 0,
      droppedFrames: 0,
      averageProcessTimeMs: 0,
      averageSegmentationTimeMs: 0,
      detectedLuma: 0,
      appliedLowLightBoost: 0
    )
  }

  public static func resetStats(trackId: String) throws {
    let key = trackId.trimmingCharacters(in: .whitespacesAndNewlines)
    stateLock.lock()
    let telemetry = trackTelemetry[key]
    stateLock.unlock()
    telemetry?.reset()
  }

  public static func setFilter(
    trackId: String,
    filter: VideoFilterType,
    intensity: Double?
  ) throws {
    let trimmedTrackId = trackId.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !trimmedTrackId.isEmpty else {
      throw VideoProcessorError.emptyTrackId
    }
    configLock.lock()
    defer { configLock.unlock() }

    stateLock.lock()
    let current = activeConfigs[trimmedTrackId] ?? .empty
    stateLock.unlock()

    let updated = current.withFilter(filter, intensity: intensity)
    try applyNormalizedConfigLocked(trackId: trimmedTrackId, normalized: updated)
  }

  public static func clearFilter(trackId: String) throws {
    let key = trackId.trimmingCharacters(in: .whitespacesAndNewlines)
    configLock.lock()
    defer { configLock.unlock() }

    stateLock.lock()
    let current = activeConfigs[key] ?? .empty
    stateLock.unlock()

    let updated = current.withFilter(.none, intensity: nil)
    try applyNormalizedConfigLocked(trackId: key, normalized: updated)
  }

  public static func getActiveFilter(trackId: String) throws -> VideoFilterType {
    let key = trackId.trimmingCharacters(in: .whitespacesAndNewlines)
    stateLock.lock()
    defer { stateLock.unlock() }
    return activeConfigs[key]?.filter ?? .none
  }

  // MARK: - Internal Configuration Lifecycle

  private static func applyNormalizedConfig(
    trackId: String,
    normalized: NormalizedProcessorConfig
  ) throws {
    configLock.lock()
    defer { configLock.unlock() }
    try applyNormalizedConfigLocked(trackId: trackId, normalized: normalized)
  }

  private static func applyNormalizedConfigLocked(
    trackId: String,
    normalized: NormalizedProcessorConfig
  ) throws {
    if !normalized.isActive {
      NitroWebRTCSPI.shared.removeVideoProcessor(
        trackId: trackId,
        id: builtinProcessorId
      )
      let leftoverPool: TrackPixelBufferPoolCache?
      stateLock.lock()
      activeProcessors.removeValue(forKey: trackId)
      activeConfigs.removeValue(forKey: trackId)
      leftoverPool = trackPools.removeValue(forKey: trackId)
      stateLock.unlock()
      leftoverPool?.flushAndClear()
      return
    }

    stateLock.lock()
    let prevProcessor = activeProcessors[trackId]
    stateLock.unlock()

    // Reuse decoded virtual background image when `imagePath` is unchanged so slider/stage tweaks
    // never re-read disk; otherwise eagerly decode & cap to 1920px off the capture thread.
    var virtualBg: CachedVirtualBackground? = nil
    if let bg = normalized.background, bg.mode == .image, let url = bg.imageUrl, let rawPath = bg.imagePath {
      if let existing = prevProcessor?.virtualBackground, existing.sourcePath == rawPath {
        virtualBg = existing
      } else {
        virtualBg = try CachedVirtualBackground(url: url, rawPath: rawPath)
      }
    }

    // Reuse existing VisionPersonSegmenter when `quality` is unchanged to keep temporal state smooth.
    let segmenter: VisionPersonSegmenter?
    var transferredSegmenter = false
    if let bg = normalized.background {
      if let existing = prevProcessor?.segmenter, existing.quality == bg.quality {
        segmenter = existing
        transferredSegmenter = true
      } else {
        segmenter = VisionPersonSegmenter(quality: bg.quality)
      }
    } else {
      segmenter = nil
    }

    if transferredSegmenter {
      prevProcessor?.relinquishSegmenterOwnership()
    }

    let processor: BuiltinVideoPipelineProcessor
    stateLock.lock()
    let poolCache = trackPools[trackId] ?? TrackPixelBufferPoolCache()
    trackPools[trackId] = poolCache
    let telemetry = trackTelemetry[trackId] ?? VideoProcessorTelemetry()
    trackTelemetry[trackId] = telemetry

    processor = BuiltinVideoPipelineProcessor(
      config: normalized,
      poolCache: poolCache,
      telemetry: telemetry,
      segmenter: segmenter,
      virtualBackground: virtualBg
    )
    activeConfigs[trackId] = normalized
    activeProcessors[trackId] = processor
    stateLock.unlock()

    let stage: NitroVideoProcessorStage = (normalized.background != nil) ? .segmentation : .effects
    _ = NitroWebRTCSPI.shared.addVideoProcessor(
      trackId: trackId,
      id: builtinProcessorId,
      stage: stage,
      processor: processor
    )
  }

  private static func handleDetach(trackId: String, processor: BuiltinVideoPipelineProcessor) {
    let evictedPool: TrackPixelBufferPoolCache?
    stateLock.lock()
    if activeProcessors[trackId] === processor {
      activeProcessors.removeValue(forKey: trackId)
      activeConfigs.removeValue(forKey: trackId)
      evictedPool = trackPools.removeValue(forKey: trackId)
    } else {
      evictedPool = nil
    }
    stateLock.unlock()

    evictedPool?.flushAndClear()
  }

  // MARK: - GPU Frame Processing Pipeline

  private static func processFrame(
    frame: NitroVideoFrame,
    config: NormalizedProcessorConfig,
    poolCache: TrackPixelBufferPoolCache,
    telemetry: VideoProcessorTelemetry,
    segmenter: VisionPersonSegmenter?,
    virtualBackground: CachedVirtualBackground?,
    measureLuma: (CVPixelBuffer) -> (luma: Double, boost: Double)
  ) -> NitroVideoProcessResult {
    guard config.isActive else {
      return .passThrough
    }
    guard let sourcePixelBuffer = frame.pixelBuffer else {
      // Fail closed while processing is active so unfiltered/unblurred frames never leak through.
      return .drop
    }
    let width = CVPixelBufferGetWidth(sourcePixelBuffer)
    let height = CVPixelBufferGetHeight(sourcePixelBuffer)
    guard width > 0, height > 0 else { return .drop }

    let startSec = CACurrentMediaTime()
    let inputImage = CIImage(cvPixelBuffer: sourcePixelBuffer)
    let extent = inputImage.extent

    // 1. Optional auto low-light scene luma estimation.
    var detectedLuma: Double? = nil
    var appliedLowLightBoost: Double? = nil
    var lowLightBoostValue = 0.0
    if let lighting = config.lighting, lighting.autoLowLight {
      let measurement = measureLuma(sourcePixelBuffer)
      detectedLuma = measurement.luma
      appliedLowLightBoost = measurement.boost
      lowLightBoostValue = measurement.boost
    }

    // 2. Optional Apple Vision person segmentation.
    var personMask: CIImage? = nil
    var segMs: Double? = nil
    if let bg = config.background {
      guard let segmenter else { return .drop }
      let segStart = CACurrentMediaTime()
      let mask = segmenter.segmentMask(
        for: sourcePixelBuffer,
        rotation: frame.rotation,
        targetExtent: extent,
        edgeSoftness: bg.edgeSoftness
      )
      segMs = (CACurrentMediaTime() - segStart) * 1000.0
      guard let mask else {
        // Fail closed when person segmentation cannot produce a mask so the raw background never leaks.
        return .drop
      }
      personMask = mask
    }

    // 3. Apply lighting consistently to camera imagery, and beauty to the foreground person.
    let litCamera: CIImage
    if let lighting = config.lighting {
      litCamera = applyLighting(
        to: inputImage,
        lighting: lighting,
        lowLightBoost: lowLightBoostValue,
        extent: extent
      )
    } else {
      litCamera = inputImage
    }

    let foreground: CIImage
    if let beauty = config.beauty {
      foreground = applyBeauty(to: litCamera, beauty: beauty, extent: extent)
    } else {
      foreground = litCamera
    }

    // 4. Optional person-segmented background blur / virtual image / solid studio color.
    var composited = foreground
    if let bg = config.background, let mask = personMask {
      let backgroundLayer: CIImage
      switch bg.mode {
      case .none:
        backgroundLayer = foreground
      case .blur:
        // Half-res Gaussian blur on the lighting-adjusted camera frame provides lush wide bokeh
        // at ~1/4 the GPU cost while keeping room brightness consistent with the foreground.
        let halfScale: CGFloat = 0.5
        let radius = max(3.0, 4.0 + bg.blurIntensity * 22.0) * Double(halfScale)
        let down = litCamera.transformed(by: CGAffineTransform(scaleX: halfScale, y: halfScale))
        let blurredHalf = down
          .clampedToExtent()
          .applyingFilter("CIGaussianBlur", parameters: [kCIInputRadiusKey: radius])
          .cropped(to: down.extent)
        backgroundLayer = blurredHalf
          .transformed(by: CGAffineTransform(scaleX: 1.0 / halfScale, y: 1.0 / halfScale))
          .cropped(to: extent)
      case .image:
        guard let virtualBackground else { return .drop }
        backgroundLayer = virtualBackground.image(
          forRawWidth: width,
          rawHeight: height,
          rotation: frame.rotation
        )
      case .color:
        let ciColor = CIColor(red: bg.color.r, green: bg.color.g, blue: bg.color.b, alpha: 1.0)
        backgroundLayer = CIImage(color: ciColor).cropped(to: extent)
      }

      composited = foreground.applyingFilter(
        "CIBlendWithMask",
        parameters: [
          kCIInputBackgroundImageKey: backgroundLayer,
          kCIInputMaskImageKey: mask,
        ]
      ).cropped(to: extent)
    }

    // 5. Optional creative look filter.
    let outputImage: CIImage
    if config.filter != .none {
      outputImage = applyCreativeFilter(
        config.filter,
        intensity: config.filterIntensity,
        to: composited,
        extent: extent
      )
    } else {
      outputImage = composited
    }

    guard !outputImage.extent.isEmpty,
          outputImage.extent.width.isFinite,
          outputImage.extent.height.isFinite else {
      return .drop
    }

    let sourceFormat = CVPixelBufferGetPixelFormatType(sourcePixelBuffer)
    let outputFormat = matchedNV12PixelFormat(for: sourceFormat)
    guard let destBuffer = poolCache.dequeue(
      width: width,
      height: height,
      pixelFormat: outputFormat
    ) else {
      return .drop
    }

    CVBufferRemoveAllAttachments(destBuffer)
    CVBufferPropagateAttachments(sourcePixelBuffer, destBuffer)
    ciContext.render(outputImage, to: destBuffer)

    let totalMs = (CACurrentMediaTime() - startSec) * 1000.0
    telemetry.recordProcessed(
      processTimeMs: totalMs,
      segmentationTimeMs: segMs,
      detectedLuma: detectedLuma,
      appliedLowLightBoost: appliedLowLightBoost
    )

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

  private static func applyBeauty(
    to image: CIImage,
    beauty: NormalizedBeautyConfig,
    extent: CGRect
  ) -> CIImage {
    var result = image
    if beauty.smoothing > 0.001 {
      // Edge-preserving noise reduction keeps eyes, glasses, and hair crisp while smoothing skin.
      let noiseLevel = 0.015 + beauty.smoothing * 0.085
      let sharpness = max(0.1, 0.45 - beauty.smoothing * 0.25)
      let smoothed = result
        .clampedToExtent()
        .applyingFilter(
          "CINoiseReduction",
          parameters: [
            "inputNoiseLevel": noiseLevel,
            "inputSharpness": sharpness,
          ]
        )
        .cropped(to: extent)

      let mixAmount = min(0.85, beauty.smoothing * 0.85)
      result = result.applyingFilter(
        "CIDissolveTransition",
        parameters: [
          kCIInputTargetImageKey: smoothed,
          kCIInputTimeKey: mixAmount,
        ]
      ).cropped(to: extent)
    }

    if beauty.brighten > 0.001 {
      result = result.applyingFilter(
        "CIHighlightShadowAdjust",
        parameters: [
          "inputShadowAmount": beauty.brighten * 0.28,
          "inputHighlightAmount": 1.0,
        ]
      )
    }
    return result
  }

  private static func applyLighting(
    to image: CIImage,
    lighting: NormalizedLightingConfig,
    lowLightBoost: Double,
    extent: CGRect
  ) -> CIImage {
    var result = image

    if lowLightBoost > 0.005 {
      // Highlight-safe shadow curve lifts dark faces without clipping bright windows behind you.
      result = result.applyingFilter(
        "CIHighlightShadowAdjust",
        parameters: [
          "inputShadowAmount": lowLightBoost * 0.85,
          "inputHighlightAmount": max(0.75, 1.0 - lowLightBoost * 0.18),
        ]
      )
    }

    let totalExposureEv = lighting.exposure * 1.5 + lowLightBoost * 0.65
    if abs(totalExposureEv) > 0.005 {
      result = result.applyingFilter(
        "CIExposureAdjust",
        parameters: [kCIInputEVKey: totalExposureEv]
      )
    }

    if abs(lighting.warmth) > 0.005 {
      // Neutral 6500K shifted cooler (-2000K) or warmer (+2000K).
      let targetTemp = 6500.0 + lighting.warmth * 2000.0
      result = result.applyingFilter(
        "CITemperatureAndTint",
        parameters: [
          "inputNeutral": CIVector(x: 6500.0, y: 0.0),
          "inputTargetNeutral": CIVector(x: CGFloat(targetTemp), y: 0.0),
        ]
      )
    }

    if abs(lighting.contrast) > 0.005 || abs(lighting.saturation) > 0.005 {
      let contrastVal = max(0.25, 1.0 + lighting.contrast * 0.5)
      let saturationVal = max(0.0, 1.0 + lighting.saturation * 0.85)
      result = result.applyingFilter(
        "CIColorControls",
        parameters: [
          kCIInputContrastKey: contrastVal,
          kCIInputSaturationKey: saturationVal,
        ]
      )
    }

    return result.cropped(to: extent)
  }

  private static func applyCreativeFilter(
    _ filter: VideoFilterType,
    intensity: Double,
    to image: CIImage,
    extent: CGRect
  ) -> CIImage {
    switch filter {
    case .none:
      return image
    case .blur:
      let radius = max(2.0, intensity * 18.0)
      return image
        .clampedToExtent()
        .applyingFilter("CIGaussianBlur", parameters: [kCIInputRadiusKey: radius])
        .cropped(to: extent)
    case .noir:
      return image.applyingFilter("CIPhotoEffectNoir")
    case .sepia:
      return image.applyingFilter(
        "CISepiaTone",
        parameters: [kCIInputIntensityKey: intensity]
      )
    case .pixelate:
      let scale = max(4.0, intensity * 28.0)
      return image
        .clampedToExtent()
        .applyingFilter("CIPixellate", parameters: [kCIInputScaleKey: scale])
        .cropped(to: extent)
    case .vivid:
      return image.applyingFilter(
        "CIColorControls",
        parameters: [
          kCIInputSaturationKey: 1.0 + intensity * 0.9,
          kCIInputContrastKey: 1.0 + intensity * 0.25,
        ]
      )
    case .invert:
      return image.applyingFilter("CIColorInvert")
    }
  }

  /// Samples a sparse 16x16 grid from the center-weighted region of NV12 Plane 0 (luma) or BGRA.
  /// Runs in ~2 microseconds on CPU with zero GPU synchronization.
  private static func sampleLumaFast(_ pixelBuffer: CVPixelBuffer) -> Double? {
    CVPixelBufferLockBaseAddress(pixelBuffer, .readOnly)
    defer { CVPixelBufferUnlockBaseAddress(pixelBuffer, .readOnly) }

    let format = CVPixelBufferGetPixelFormatType(pixelBuffer)
    let isPlanarY = CVPixelBufferIsPlanar(pixelBuffer) && CVPixelBufferGetPlaneCount(pixelBuffer) >= 1
    let grid = 16

    if isPlanarY {
      let w = CVPixelBufferGetWidthOfPlane(pixelBuffer, 0)
      let h = CVPixelBufferGetHeightOfPlane(pixelBuffer, 0)
      guard w >= grid, h >= grid,
            let rawBase = CVPixelBufferGetBaseAddressOfPlane(pixelBuffer, 0) else {
        return nil
      }
      let bpr = CVPixelBufferGetBytesPerRowOfPlane(pixelBuffer, 0)
      let is10Bit = (format == kCVPixelFormatType_420YpCbCr10BiPlanarVideoRange
        || format == kCVPixelFormatType_420YpCbCr10BiPlanarFullRange)
      let isVideoRange = (format == kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange
        || format == kCVPixelFormatType_420YpCbCr10BiPlanarVideoRange)
      var sum: Double = 0
      var count: Double = 0
      // Sample middle 70% of the frame (weighted toward the caller's face/subject).
      let startX = Int(Double(w) * 0.15)
      let endX = Int(Double(w) * 0.85)
      let startY = Int(Double(h) * 0.15)
      let endY = Int(Double(h) * 0.85)
      let stepX = max(1, (endX - startX) / grid)
      let stepY = max(1, (endY - startY) / grid)

      if is10Bit {
        var y = startY
        while y < endY {
          let row = rawBase.advanced(by: y * bpr).assumingMemoryBound(to: UInt16.self)
          var x = startX
          while x < endX {
            // CoreVideo 10-bit bi-planar stores 10-bit samples in the MSB of UInt16 (0..65535).
            let raw8 = Double(row[x] >> 8)
            let normalized = isVideoRange
              ? max(0.0, min(1.0, (raw8 - 16.0) / 219.0))
              : (raw8 / 255.0)
            sum += normalized
            count += 1
            x += stepX
          }
          y += stepY
        }
      } else {
        let base = rawBase.assumingMemoryBound(to: UInt8.self)
        var y = startY
        while y < endY {
          let row = base.advanced(by: y * bpr)
          var x = startX
          while x < endX {
            let raw = Double(row[x])
            let normalized = isVideoRange
              ? max(0.0, min(1.0, (raw - 16.0) / 219.0))
              : (raw / 255.0)
            sum += normalized
            count += 1
            x += stepX
          }
          y += stepY
        }
      }
      return count > 0 ? (sum / count) : nil
    }

    if format == kCVPixelFormatType_32BGRA {
      let w = CVPixelBufferGetWidth(pixelBuffer)
      let h = CVPixelBufferGetHeight(pixelBuffer)
      guard w >= grid, h >= grid,
            let base = CVPixelBufferGetBaseAddress(pixelBuffer)?.assumingMemoryBound(to: UInt8.self) else {
        return nil
      }
      let bpr = CVPixelBufferGetBytesPerRow(pixelBuffer)
      var sum: Double = 0
      var count: Double = 0
      let stepX = max(1, w / grid)
      let stepY = max(1, h / grid)
      var y = stepY / 2
      while y < h {
        let row = base.advanced(by: y * bpr)
        var x = stepX / 2
        while x < w {
          let offset = x * 4
          let b = Double(row[offset])
          let g = Double(row[offset + 1])
          let r = Double(row[offset + 2])
          sum += (0.299 * r + 0.587 * g + 0.114 * b) / 255.0
          count += 1
          x += stepX
        }
        y += stepY
      }
      return count > 0 ? (sum / count) : nil
    }

    return nil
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
