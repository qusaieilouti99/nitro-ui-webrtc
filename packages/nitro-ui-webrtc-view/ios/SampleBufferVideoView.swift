internal import AVFoundation
internal import AVKit
internal import CoreImage
internal import CoreMedia
internal import CoreVideo
internal import Foundation
internal import Metal
internal import UIKit
internal import WebRTC

/// High-performance hardware compositor video view powered by `AVSampleBufferDisplayLayer`.
/// - Zero-copy direct scanout for upright `RTCCVPixelBuffer` frames.
/// - Metal-accelerated orientation normalization for rotated mobile camera/remote frames so
///   both inline rendering, native iOS Picture-in-Picture, and snapshots are always upright.
/// - Automatic I420→NV12 conversion for software-decoded codecs (VP8/VP9/AV1).
final class SampleBufferVideoView: UIView, RTCVideoRenderer, AVPictureInPictureSampleBufferPlaybackDelegate {
  override class var layerClass: AnyClass {
    return AVSampleBufferDisplayLayer.self
  }

  var displayLayer: AVSampleBufferDisplayLayer {
    return layer as! AVSampleBufferDisplayLayer
  }

  private let lock = NSLock()
  private var hasRenderedFirstFrame = false
  private var lastWidth: Int32 = 0
  private var lastHeight: Int32 = 0
  private var lastRotation: Int32 = 0
  private var latestPixelBuffer: CVPixelBuffer?
  private var pipController: AVPictureInPictureController?
  private var rotationPool: CVPixelBufferPool?
  private var rotationPoolWidth: Int = 0
  private var rotationPoolHeight: Int = 0
  private lazy var ciContext: CIContext = {
    if let device = MTLCreateSystemDefaultDevice() {
      return CIContext(mtlDevice: device, options: [.cacheIntermediates: false])
    }
    return CIContext(options: [.useSoftwareRenderer: false])
  }()

  var onFirstFrameCallback: (() -> Void)?
  var onVideoSizeCallback: ((Int32, Int32, Int32) -> Void)?

  var isMirrored: Bool = false {
    didSet { updateTransform() }
  }

  var videoFit: VideoFit = .cover {
    didSet { updateVideoGravity() }
  }

  var isPiPEnabled: Bool = false {
    didSet { configurePiP() }
  }

  override init(frame: CGRect) {
    super.init(frame: frame)
    backgroundColor = .clear
    clipsToBounds = true
    updateVideoGravity()
  }

  @available(*, unavailable)
  required init?(coder: NSCoder) {
    fatalError("init(coder:) is not supported")
  }

  func resetFrameState() {
    lock.lock()
    hasRenderedFirstFrame = false
    lastWidth = 0
    lastHeight = 0
    lastRotation = 0
    latestPixelBuffer = nil
    lock.unlock()

    DispatchQueue.main.async { [weak self] in
      self?.displayLayer.flushAndRemoveImage()
    }
  }

  private func updateVideoGravity() {
    displayLayer.videoGravity = (videoFit == .contain) ? .resizeAspect : .resizeAspectFill
  }

  private func updateTransform() {
    displayLayer.transform = isMirrored
      ? CATransform3DMakeScale(-1.0, 1.0, 1.0)
      : CATransform3DIdentity
  }

  private func configurePiP() {
    guard AVPictureInPictureController.isPictureInPictureSupported() else {
      pipController = nil
      return
    }
    if isPiPEnabled {
      if pipController == nil {
        let contentSource = AVPictureInPictureController.ContentSource(
          sampleBufferDisplayLayer: displayLayer,
          playbackDelegate: self
        )
        let controller = AVPictureInPictureController(contentSource: contentSource)
        controller.canStartPictureInPictureAutomaticallyFromInline = true
        pipController = controller
      }
    } else {
      pipController?.stopPictureInPicture()
      pipController = nil
    }
  }

  func startPiP() throws {
    guard AVPictureInPictureController.isPictureInPictureSupported() else {
      throw NSError(
        domain: "NitroWebRTCView",
        code: 1,
        userInfo: [NSLocalizedDescriptionKey: "Picture-in-Picture is not supported on this device."]
      )
    }
    if pipController == nil {
      isPiPEnabled = true
    }
    pipController?.startPictureInPicture()
  }

  func stopPiP() {
    pipController?.stopPictureInPicture()
  }

  func capturePNGData() -> Data? {
    lock.lock()
    let pixelBuffer = latestPixelBuffer
    lock.unlock()
    guard let pixelBuffer else { return nil }
    let ciImage = CIImage(cvPixelBuffer: pixelBuffer)
    guard let cgImage = ciContext.createCGImage(ciImage, from: ciImage.extent) else {
      return nil
    }
    return UIImage(cgImage: cgImage).pngData()
  }

  // MARK: - RTCVideoRenderer

  func setSize(_ size: CGSize) {}

  func renderFrame(_ frame: RTCVideoFrame?) {
    guard let frame, let rawPixelBuffer = extractPixelBuffer(from: frame) else { return }

    let rotation = frame.rotation
    let pixelBuffer: CVPixelBuffer
    if rotation == ._0 {
      pixelBuffer = rawPixelBuffer
    } else if let upright = rotatePixelBuffer(rawPixelBuffer, rotation: rotation) {
      pixelBuffer = upright
    } else {
      pixelBuffer = rawPixelBuffer
    }

    let width = Int32(CVPixelBufferGetWidth(pixelBuffer))
    let height = Int32(CVPixelBufferGetHeight(pixelBuffer))
    let rotationDeg = Int32(rotation.rawValue)

    var shouldEmitFirst = false
    var shouldEmitSize = false

    lock.lock()
    latestPixelBuffer = pixelBuffer
    if !hasRenderedFirstFrame {
      hasRenderedFirstFrame = true
      shouldEmitFirst = true
    }
    if width != lastWidth || height != lastHeight || rotationDeg != lastRotation {
      lastWidth = width
      lastHeight = height
      lastRotation = rotationDeg
      shouldEmitSize = true
    }
    lock.unlock()

    guard let sampleBuffer = createSampleBuffer(from: pixelBuffer) else { return }

    DispatchQueue.main.async { [weak self] in
      guard let self else { return }
      if self.displayLayer.status == .failed {
        self.displayLayer.flush()
      }
      self.displayLayer.enqueue(sampleBuffer)
      if shouldEmitSize {
        self.onVideoSizeCallback?(width, height, rotationDeg)
      }
      if shouldEmitFirst {
        self.onFirstFrameCallback?()
      }
    }
  }

  private func rotatePixelBuffer(_ source: CVPixelBuffer, rotation: RTCVideoRotation) -> CVPixelBuffer? {
    let orientation: CGImagePropertyOrientation
    switch rotation {
    case ._90: orientation = .right
    case ._180: orientation = .down
    case ._270: orientation = .left
    default: return source
    }

    let oriented = CIImage(cvPixelBuffer: source).oriented(orientation)
    let targetW = Int(oriented.extent.width)
    let targetH = Int(oriented.extent.height)
    guard targetW > 0, targetH > 0 else { return nil }

    guard let dest = dequeuePooledBuffer(width: targetW, height: targetH) else { return nil }
    let shifted = oriented.transformed(
      by: CGAffineTransform(translationX: -oriented.extent.origin.x, y: -oriented.extent.origin.y)
    )
    ciContext.render(shifted, to: dest)
    return dest
  }

  private func dequeuePooledBuffer(width: Int, height: Int) -> CVPixelBuffer? {
    lock.lock()
    if rotationPool == nil || rotationPoolWidth != width || rotationPoolHeight != height {
      var newPool: CVPixelBufferPool?
      let attrs: [CFString: Any] = [
        kCVPixelBufferPixelFormatTypeKey: kCVPixelFormatType_32BGRA,
        kCVPixelBufferWidthKey: width,
        kCVPixelBufferHeightKey: height,
        kCVPixelBufferIOSurfacePropertiesKey: [:] as [CFString: Any],
        kCVPixelBufferMetalCompatibilityKey: true,
      ]
      CVPixelBufferPoolCreate(kCFAllocatorDefault, nil, attrs as CFDictionary, &newPool)
      rotationPool = newPool
      rotationPoolWidth = width
      rotationPoolHeight = height
    }
    let pool = rotationPool
    lock.unlock()

    guard let pool else { return nil }
    var out: CVPixelBuffer?
    let status = CVPixelBufferPoolCreatePixelBuffer(kCFAllocatorDefault, pool, &out)
    return status == kCVReturnSuccess ? out : nil
  }

  private func extractPixelBuffer(from frame: RTCVideoFrame) -> CVPixelBuffer? {
    if let cvBuffer = frame.buffer as? RTCCVPixelBuffer {
      return cvBuffer.pixelBuffer
    }
    let i420 = frame.buffer.toI420()
    return convertI420ToNV12PixelBuffer(i420)
  }

  private func convertI420ToNV12PixelBuffer(_ i420: any RTCI420BufferProtocol) -> CVPixelBuffer? {
    let width = Int(i420.width)
    let height = Int(i420.height)
    guard width > 0, height > 0 else { return nil }

    var pixelBuffer: CVPixelBuffer?
    let attrs: [CFString: Any] = [
      kCVPixelBufferIOSurfacePropertiesKey: [:] as [CFString: Any],
      kCVPixelBufferCGImageCompatibilityKey: true,
      kCVPixelBufferCGBitmapContextCompatibilityKey: true,
    ]
    let status = CVPixelBufferCreate(
      kCFAllocatorDefault,
      width,
      height,
      kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange,
      attrs as CFDictionary,
      &pixelBuffer
    )
    guard status == kCVReturnSuccess, let dst = pixelBuffer else { return nil }

    CVPixelBufferLockBaseAddress(dst, [])
    defer { CVPixelBufferUnlockBaseAddress(dst, []) }

    if let dstY = CVPixelBufferGetBaseAddressOfPlane(dst, 0) {
      let dstStrideY = CVPixelBufferGetBytesPerRowOfPlane(dst, 0)
      let srcStrideY = Int(i420.strideY)
      let srcY = i420.dataY
      for row in 0..<height {
        memcpy(dstY.advanced(by: row * dstStrideY), srcY.advanced(by: row * srcStrideY), width)
      }
    }

    if let dstUV = CVPixelBufferGetBaseAddressOfPlane(dst, 1) {
      let dstStrideUV = CVPixelBufferGetBytesPerRowOfPlane(dst, 1)
      let srcStrideU = Int(i420.strideU)
      let srcStrideV = Int(i420.strideV)
      let srcU = i420.dataU
      let srcV = i420.dataV
      let chromaHeight = (height + 1) / 2
      let chromaWidth = (width + 1) / 2
      let dstUVBytes = dstUV.assumingMemoryBound(to: UInt8.self)
      for row in 0..<chromaHeight {
        let dstRow = dstUVBytes.advanced(by: row * dstStrideUV)
        let uRow = srcU.advanced(by: row * srcStrideU)
        let vRow = srcV.advanced(by: row * srcStrideV)
        for col in 0..<chromaWidth {
          dstRow[col * 2] = uRow[col]
          dstRow[col * 2 + 1] = vRow[col]
        }
      }
    }

    return dst
  }

  private func createSampleBuffer(from pixelBuffer: CVPixelBuffer) -> CMSampleBuffer? {
    var formatDescription: CMVideoFormatDescription?
    let formatStatus = CMVideoFormatDescriptionCreateForImageBuffer(
      allocator: kCFAllocatorDefault,
      imageBuffer: pixelBuffer,
      formatDescriptionOut: &formatDescription
    )
    guard formatStatus == noErr, let formatDescription else { return nil }

    var timingInfo = CMSampleTimingInfo(
      duration: .invalid,
      presentationTimeStamp: CMClockGetTime(CMClockGetHostTimeClock()),
      decodeTimeStamp: .invalid
    )
    var sampleBuffer: CMSampleBuffer?
    let sampleStatus = CMSampleBufferCreateReadyWithImageBuffer(
      allocator: kCFAllocatorDefault,
      imageBuffer: pixelBuffer,
      formatDescription: formatDescription,
      sampleTiming: &timingInfo,
      sampleBufferOut: &sampleBuffer
    )
    guard sampleStatus == noErr, let sampleBuffer else { return nil }

    if let attachments = CMSampleBufferGetSampleAttachmentsArray(sampleBuffer, createIfNecessary: true) {
      let dict = unsafeBitCast(CFArrayGetValueAtIndex(attachments, 0), to: CFMutableDictionary.self)
      CFDictionarySetValue(
        dict,
        Unmanaged.passUnretained(kCMSampleAttachmentKey_DisplayImmediately).toOpaque(),
        Unmanaged.passUnretained(kCFBooleanTrue).toOpaque()
      )
    }
    return sampleBuffer
  }

  // MARK: - AVPictureInPictureSampleBufferPlaybackDelegate

  func pictureInPictureController(
    _ pictureInPictureController: AVPictureInPictureController,
    setPlaying playing: Bool
  ) {}

  func pictureInPictureControllerTimeRangeForPlayback(
    _ pictureInPictureController: AVPictureInPictureController
  ) -> CMTimeRange {
    return CMTimeRange(start: .negativeInfinity, duration: .positiveInfinity)
  }

  func pictureInPictureControllerIsPlaybackPaused(
    _ pictureInPictureController: AVPictureInPictureController
  ) -> Bool {
    return false
  }

  func pictureInPictureController(
    _ pictureInPictureController: AVPictureInPictureController,
    didTransitionToRenderSize newRenderSize: CMVideoDimensions
  ) {}

  func pictureInPictureController(
    _ pictureInPictureController: AVPictureInPictureController,
    skipByInterval skipInterval: CMTime,
    completion completionHandler: @escaping () -> Void
  ) {
    completionHandler()
  }
}
