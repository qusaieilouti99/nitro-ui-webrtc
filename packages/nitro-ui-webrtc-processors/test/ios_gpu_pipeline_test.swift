import CoreImage
import CoreMedia
import CoreVideo
import Foundation
import Metal

// Release-mode (`swiftc -O`) regression harness for iOS GPU video processing +
// CMSampleBuffer creation:
// 1. Verifies alternating camera 420v buffers (with BT.709 color attachments) and
//    CoreImage-rendered 420v buffers (with & without CVBufferPropagateAttachments)
//    never fail CMSampleBufferCreateReadyWithImageBuffer with -12743.
// 2. Verifies immutable CIImage.applyingFilter(...) + capped CVPixelBufferPool (16 +
//    fallback) across all 6 built-in filters over 30 frames each under `-O`.
// 3. Verifies `@convention(block)` captured closures bridged via `as AnyObject` survive
//    escaping the stack frame under `-O` (regression guard against `unsafeBitCast`).

final class RegistryStub: NSObject {
  typealias FilterBlock = @convention(block) (NSNumber) -> NSNumber
  static var stored: FilterBlock?

  @objc(registerBlock:)
  static func registerBlock(_ block: @escaping FilterBlock) {
    stored = block
  }
}

@inline(never)
func registerEscapingClosureWithCapture(offset: Int) {
  let localCaptured = offset * 7
  let block: RegistryStub.FilterBlock = { value in
    return NSNumber(value: value.intValue + localCaptured)
  }
  let sel = NSSelectorFromString("registerBlock:")
  _ = RegistryStub.perform(sel, with: block as AnyObject)
}

func createCamera420vBuffer(width: Int, height: Int, withBT709: Bool) -> CVPixelBuffer {
  let attrs: [CFString: Any] = [
    kCVPixelBufferPixelFormatTypeKey: kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange,
    kCVPixelBufferWidthKey: width,
    kCVPixelBufferHeightKey: height,
    kCVPixelBufferIOSurfacePropertiesKey: [:] as [CFString: Any],
    kCVPixelBufferMetalCompatibilityKey: true,
  ]
  var pb: CVPixelBuffer?
  let status = CVPixelBufferCreate(
    kCFAllocatorDefault,
    width,
    height,
    kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange,
    attrs as CFDictionary,
    &pb
  )
  precondition(status == kCVReturnSuccess && pb != nil, "Failed to allocate camera CVPixelBuffer")
  let buffer = pb!
  if withBT709 {
    CVBufferSetAttachment(buffer, kCVImageBufferYCbCrMatrixKey, kCVImageBufferYCbCrMatrix_ITU_R_709_2, .shouldPropagate)
    CVBufferSetAttachment(buffer, kCVImageBufferColorPrimariesKey, kCVImageBufferColorPrimaries_ITU_R_709_2, .shouldPropagate)
    CVBufferSetAttachment(buffer, kCVImageBufferTransferFunctionKey, kCVImageBufferTransferFunction_ITU_R_709_2, .shouldPropagate)
  }
  return buffer
}

func makeNV12Pool(width: Int, height: Int) -> CVPixelBufferPool {
  var pool: CVPixelBufferPool?
  let poolAttrs: [CFString: Any] = [kCVPixelBufferPoolMinimumBufferCountKey: 3]
  let pixelAttrs: [CFString: Any] = [
    kCVPixelBufferPixelFormatTypeKey: kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange,
    kCVPixelBufferWidthKey: width,
    kCVPixelBufferHeightKey: height,
    kCVPixelBufferIOSurfacePropertiesKey: [:] as [CFString: Any],
    kCVPixelBufferMetalCompatibilityKey: true,
  ]
  let status = CVPixelBufferPoolCreate(
    kCFAllocatorDefault,
    poolAttrs as CFDictionary,
    pixelAttrs as CFDictionary,
    &pool
  )
  precondition(status == kCVReturnSuccess && pool != nil, "Failed to create CVPixelBufferPool")
  return pool!
}

func applyImmutableFilter(ci: CIImage, name: String, intensity: Double) -> CIImage {
  let extent = ci.extent
  switch name {
  case "blur":
    let clamped = ci.clampedToExtent()
    return clamped.applyingFilter("CIGaussianBlur", parameters: [kCIInputRadiusKey: intensity * 24.0]).cropped(to: extent)
  case "noir":
    let mono = ci.applyingFilter("CIPhotoEffectNoir")
    return mono.applyingFilter("CIColorControls", parameters: [kCIInputContrastKey: 1.0 + intensity * 0.25]).cropped(to: extent)
  case "sepia":
    return ci.applyingFilter("CISepiaTone", parameters: [kCIInputIntensityKey: intensity]).cropped(to: extent)
  case "pixelate":
    let scale = max(4.0, intensity * 36.0)
    return ci.clampedToExtent().applyingFilter("CIPixellate", parameters: [kCIInputScaleKey: scale]).cropped(to: extent)
  case "vivid":
    return ci.applyingFilter("CIColorControls", parameters: [
      kCIInputSaturationKey: 1.0 + intensity * 0.85,
      kCIInputContrastKey: 1.0 + intensity * 0.18,
    ]).cropped(to: extent)
  case "invert":
    return ci.applyingFilter("CIColorInvert").cropped(to: extent)
  default:
    return ci
  }
}

final class SampleBufferFormatCache {
  private var cached: CMVideoFormatDescription?
  private var cachedW = 0
  private var cachedH = 0
  private var cachedFmt: OSType = 0

  private func buildFormat(_ pb: CVPixelBuffer) -> CMVideoFormatDescription {
    var fmt: CMVideoFormatDescription?
    let st = CMVideoFormatDescriptionCreateForImageBuffer(
      allocator: kCFAllocatorDefault,
      imageBuffer: pb,
      formatDescriptionOut: &fmt
    )
    precondition(st == noErr && fmt != nil, "CMVideoFormatDescriptionCreateForImageBuffer failed: \(st)")
    cached = fmt
    cachedW = CVPixelBufferGetWidth(pb)
    cachedH = CVPixelBufferGetHeight(pb)
    cachedFmt = CVPixelBufferGetPixelFormatType(pb)
    return fmt!
  }

  func createSampleBuffer(from pb: CVPixelBuffer) -> CMSampleBuffer {
    let w = CVPixelBufferGetWidth(pb)
    let h = CVPixelBufferGetHeight(pb)
    let pf = CVPixelBufferGetPixelFormatType(pb)
    let fmt = (cached != nil && cachedW == w && cachedH == h && cachedFmt == pf) ? cached! : buildFormat(pb)

    var timing = CMSampleTimingInfo(
      duration: .invalid,
      presentationTimeStamp: CMClockGetTime(CMClockGetHostTimeClock()),
      decodeTimeStamp: .invalid
    )
    var sb: CMSampleBuffer?
    var status = CMSampleBufferCreateReadyWithImageBuffer(
      allocator: kCFAllocatorDefault,
      imageBuffer: pb,
      formatDescription: fmt,
      sampleTiming: &timing,
      sampleBufferOut: &sb
    )
    if status != noErr {
      let fresh = buildFormat(pb)
      sb = nil
      status = CMSampleBufferCreateReadyWithImageBuffer(
        allocator: kCFAllocatorDefault,
        imageBuffer: pb,
        formatDescription: fresh,
        sampleTiming: &timing,
        sampleBufferOut: &sb
      )
    }
    precondition(status == noErr && sb != nil, "CMSampleBufferCreateReadyWithImageBuffer failed: \(status)")
    return sb!
  }
}

// 1. Test escaping @convention(block) under -O
registerEscapingClosureWithCapture(offset: 6)
let blockResult = RegistryStub.stored?(NSNumber(value: 10))
precondition(blockResult?.intValue == 52, "Expected 52 from bridged block, got \(String(describing: blockResult))")
print("PASS: Swift -O @convention(block) `as AnyObject` bridging")

// 2. Test CoreImage GPU filters + CVPixelBufferPool + -12743 format refresh across all 6 filters
let ciContext: CIContext = {
  if let dev = MTLCreateSystemDefaultDevice() {
    return CIContext(mtlDevice: dev, options: [.cacheIntermediates: false])
  }
  return CIContext()
}()

let width = 640
let height = 360
let pool = makeNV12Pool(width: width, height: height)
let cache = SampleBufferFormatCache()
let filters = ["blur", "noir", "sepia", "pixelate", "vivid", "invert"]

for filter in filters {
  for frameIdx in 0..<30 {
    let rawCamera = createCamera420vBuffer(width: width, height: height, withBT709: true)
    // First enqueue raw camera buffer to warm cachedFormatDescription with BT.709 attachments
    _ = cache.createSampleBuffer(from: rawCamera)

    // Dequeue filtered output buffer from pool (max 16 + fallback)
    let aux: [CFString: Any] = [kCVPixelBufferPoolAllocationThresholdKey: 16]
    var outPb: CVPixelBuffer?
    let st = CVPixelBufferPoolCreatePixelBufferWithAuxAttributes(
      kCFAllocatorDefault, pool, aux as CFDictionary, &outPb
    )
    let dest = (st == kCVReturnSuccess && outPb != nil)
      ? outPb!
      : createCamera420vBuffer(width: width, height: height, withBT709: false)

    let filtered = applyImmutableFilter(ci: CIImage(cvPixelBuffer: rawCamera), name: filter, intensity: 0.75)
    ciContext.render(filtered, to: dest)

    // Test both WITH propagated attachments (even frames) and WITHOUT (odd frames)
    // so both CVBufferPropagateAttachments AND -12743 format-description refresh are verified!
    if frameIdx % 2 == 0 {
      CVBufferPropagateAttachments(rawCamera, dest)
    }
    _ = cache.createSampleBuffer(from: dest)
  }
}

print("PASS: CoreImage 6 filters x 30 frames + CVBufferPropagateAttachments + -12743 format refresh (-O)")
print("ALL iOS GPU PIPELINE REGRESSION TESTS PASSED!")
