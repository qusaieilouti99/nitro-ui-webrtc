internal import Accelerate
internal import AVFoundation
internal import AVKit
internal import CoreFoundation
internal import CoreImage
internal import CoreMedia
internal import CoreVideo
internal import Foundation
internal import ImageIO
internal import Metal
internal import QuartzCore
internal import UIKit
internal import WebRTC

/// High-performance hardware compositor video view powered by `AVSampleBufferDisplayLayer`.
/// - Zero-copy direct scanout for `RTCCVPixelBuffer` frames using `CATransform3D` rotation
///   (no GPU BGRA copy/rotation pass) when Picture-in-Picture is disabled.
/// - Metal-accelerated orientation normalization (capped IOSurface BGRA pool) only when iOS
///   Picture-in-Picture is enabled, plus lazy snapshot rotation in `capturePNGData()`.
/// - Accelerate (`vImageConvert_PlanarToChunky8`) + pooled NV12 conversion for software-decoded
///   I420 frames (VP8/VP9/AV1).
/// - All heavy buffer conversion/rotation/CMSampleBuffer creation runs off the main thread,
///   while `AVSampleBufferDisplayLayer` enqueue/geometry updates run serialized on the main
///   thread (with `window != nil && !bounds.isEmpty`, `isReadyForMoreMediaData`, and
///   `requiresFlushToResumeDecoding` recovery) to prevent cross-thread CoreAnimation races.
final class SampleBufferVideoView: UIView, RTCVideoRenderer, AVPictureInPictureSampleBufferPlaybackDelegate {
  private static let sharedCIContext: CIContext = {
    if let device = MTLCreateSystemDefaultDevice() {
      return CIContext(mtlDevice: device, options: [.cacheIntermediates: false])
    }
    return CIContext(options: [.useSoftwareRenderer: false])
  }()

  private static let maxPoolBufferCount = 12

  let displayLayer = AVSampleBufferDisplayLayer()

  private let lock = NSLock()
  private var isViewVisibleForDisplay = false

  private var hasRenderedFirstFrame = false
  private var lastWidth: Int32 = 0
  private var lastHeight: Int32 = 0
  private var lastRotation: Int32 = 0
  private var currentLayerRotation: RTCVideoRotation = ._0
  private var latestPixelBuffer: CVPixelBuffer?
  private var latestRotation: RTCVideoRotation = ._0
  private var latestPixelBufferIsUpright = true
  private var pipEnabledFlag = false

  private var pipController: AVPictureInPictureController?
  private var pipPossibleObservation: NSKeyValueObservation?
  private var pendingStartPiP = false
  private var pipRetryCount = 0

  private var rotationPool: CVPixelBufferPool?
  private var rotationPoolWidth: Int = 0
  private var rotationPoolHeight: Int = 0

  private var nv12Pool: CVPixelBufferPool?
  private var nv12PoolWidth: Int = 0
  private var nv12PoolHeight: Int = 0

  private var cachedFormatDescription: CMVideoFormatDescription?
  private var cachedFormatWidth: Int = 0
  private var cachedFormatHeight: Int = 0
  private var cachedFormatPixelType: OSType = 0

  var onFirstFrameCallback: (() -> Void)?
  var onVideoSizeCallback: ((Int32, Int32, Int32) -> Void)?

  var isMirrored: Bool = false {
    didSet { updateLayerGeometryAndTransform() }
  }

  var videoFit: VideoFit = .cover {
    didSet { updateVideoGravity() }
  }

  var isPiPEnabled: Bool = false {
    didSet {
      lock.lock()
      pipEnabledFlag = isPiPEnabled
      lock.unlock()
      configurePiP()
      updateLayerGeometryAndTransform()
    }
  }

  var estimatedPoolMemoryBytes: Int {
    lock.lock()
    defer { lock.unlock() }
    var bytes = 0
    if rotationPool != nil {
      bytes += rotationPoolWidth * rotationPoolHeight * 4 * 2
    }
    if nv12Pool != nil {
      bytes += (nv12PoolWidth * nv12PoolHeight * 3) / 2 * 2
    }
    return bytes
  }

  override init(frame: CGRect) {
    super.init(frame: frame)
    backgroundColor = .clear
    clipsToBounds = true
    displayLayer.videoGravity = .resizeAspectFill
    layer.insertSublayer(displayLayer, at: 0)
    updateVideoGravity()

    NotificationCenter.default.addObserver(
      self,
      selector: #selector(handleDidEnterBackground),
      name: UIApplication.didEnterBackgroundNotification,
      object: nil
    )
  }

  @available(*, unavailable)
  required init?(coder: NSCoder) {
    fatalError("init(coder:) is not supported")
  }

  deinit {
    NotificationCenter.default.removeObserver(self)
    pipPossibleObservation?.invalidate()
    pipPossibleObservation = nil
  }

  override var bounds: CGRect {
    didSet {
      if bounds.size != oldValue.size {
        updateDisplayReadinessAndGeometry()
      }
    }
  }

  override func didMoveToWindow() {
    super.didMoveToWindow()
    updateDisplayReadinessAndGeometry()
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    updateDisplayReadinessAndGeometry()
  }

  private func updateDisplayReadinessAndGeometry() {
    updateLayerGeometryAndTransform()
    let nowReady = (window != nil) && !bounds.isEmpty
    var bufferToReplay: CVPixelBuffer?
    lock.lock()
    let becameReady = nowReady && !isViewVisibleForDisplay
    isViewVisibleForDisplay = nowReady
    if becameReady {
      bufferToReplay = latestPixelBuffer
    }
    lock.unlock()

    if becameReady {
      if displayLayer.status == .failed || displayLayer.requiresFlushToResumeDecoding {
        displayLayer.flush()
      }
      if let bufferToReplay, let sampleBuffer = createSampleBuffer(from: bufferToReplay) {
        if displayLayer.isReadyForMoreMediaData {
          displayLayer.enqueue(sampleBuffer)
        }
      }
    }
  }

  @objc private func handleDidEnterBackground() {
    lock.lock()
    latestPixelBuffer = nil
    if let rPool = rotationPool {
      CVPixelBufferPoolFlush(rPool, .excessBuffers)
    }
    if let nPool = nv12Pool {
      CVPixelBufferPoolFlush(nPool, .excessBuffers)
    }
    lock.unlock()
  }

  func resetFrameState() {
    lock.lock()
    hasRenderedFirstFrame = false
    lastWidth = 0
    lastHeight = 0
    lastRotation = 0
    currentLayerRotation = ._0
    latestPixelBuffer = nil
    latestRotation = ._0
    latestPixelBufferIsUpright = true
    cachedFormatDescription = nil
    cachedFormatWidth = 0
    cachedFormatHeight = 0
    cachedFormatPixelType = 0
    if let rPool = rotationPool {
      CVPixelBufferPoolFlush(rPool, .excessBuffers)
    }
    rotationPool = nil
    rotationPoolWidth = 0
    rotationPoolHeight = 0
    if let nPool = nv12Pool {
      CVPixelBufferPoolFlush(nPool, .excessBuffers)
    }
    nv12Pool = nil
    nv12PoolWidth = 0
    nv12PoolHeight = 0
    lock.unlock()

    DispatchQueue.main.async { [weak self] in
      guard let self else { return }
      self.displayLayer.flushAndRemoveImage()
      self.updateLayerGeometryAndTransform()
    }
  }

  private func updateVideoGravity() {
    displayLayer.videoGravity = (videoFit == .contain) ? .resizeAspect : .resizeAspectFill
  }

  private func updateLayerGeometryAndTransform() {
    lock.lock()
    let rotation = currentLayerRotation
    let pipActive = pipEnabledFlag
    lock.unlock()

    let applyRotation = !pipActive && rotation != ._0
    let isQuarterTurn = applyRotation && (rotation == ._90 || rotation == ._270)
    let targetBounds = isQuarterTurn
      ? CGRect(x: 0, y: 0, width: bounds.height, height: bounds.width)
      : bounds

    var transform = CATransform3DIdentity
    if applyRotation {
      let angle: CGFloat
      switch rotation {
      case ._90: angle = .pi / 2.0
      case ._180: angle = .pi
      case ._270: angle = -.pi / 2.0
      default: angle = 0
      }
      transform = CATransform3DMakeRotation(angle, 0, 0, 1)
    }
    if isMirrored {
      transform = CATransform3DConcat(transform, CATransform3DMakeScale(-1.0, 1.0, 1.0))
    }

    CATransaction.begin()
    CATransaction.setDisableActions(true)
    displayLayer.transform = CATransform3DIdentity
    displayLayer.bounds = targetBounds
    displayLayer.position = CGPoint(x: bounds.midX, y: bounds.midY)
    displayLayer.transform = transform
    CATransaction.commit()
  }

  private func configurePiP() {
    guard AVPictureInPictureController.isPictureInPictureSupported() else {
      pipPossibleObservation?.invalidate()
      pipPossibleObservation = nil
      pipController = nil
      pendingStartPiP = false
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
        pipPossibleObservation = controller.observe(
          \.isPictureInPicturePossible,
          options: [.new]
        ) { [weak self] ctrl, _ in
          DispatchQueue.main.async {
            self?.tryStartPendingPiP(controller: ctrl)
          }
        }
        pipController = controller
      }
    } else {
      pendingStartPiP = false
      pipPossibleObservation?.invalidate()
      pipPossibleObservation = nil
      pipController?.stopPictureInPicture()
      pipController = nil
    }
  }

  private func tryStartPendingPiP(controller: AVPictureInPictureController) {
    guard pendingStartPiP, controller.isPictureInPicturePossible else { return }
    pendingStartPiP = false
    controller.startPictureInPicture()
  }

  private func schedulePiPRetry() {
    guard pendingStartPiP, pipRetryCount < 8 else {
      pendingStartPiP = false
      return
    }
    pipRetryCount += 1
    DispatchQueue.main.asyncAfter(deadline: .now() + 0.12) { [weak self] in
      guard let self, self.pendingStartPiP, let controller = self.pipController else { return }
      if controller.isPictureInPicturePossible {
        self.pendingStartPiP = false
        controller.startPictureInPicture()
      } else {
        self.schedulePiPRetry()
      }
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
    guard let controller = pipController else { return }
    if controller.isPictureInPicturePossible {
      pendingStartPiP = false
      controller.startPictureInPicture()
    } else {
      pendingStartPiP = true
      pipRetryCount = 0
      schedulePiPRetry()
    }
  }

  func stopPiP() {
    pendingStartPiP = false
    pipController?.stopPictureInPicture()
  }

  func capturePNGData() -> Data? {
    lock.lock()
    let pixelBuffer = latestPixelBuffer
    let rotation = latestRotation
    let alreadyUpright = latestPixelBufferIsUpright
    lock.unlock()

    guard let pixelBuffer else { return nil }
    var ciImage = CIImage(cvPixelBuffer: pixelBuffer)
    if !alreadyUpright && rotation != ._0 {
      if let orientation = Self.cgImageOrientation(for: rotation) {
        ciImage = ciImage.oriented(orientation)
      }
    }
    guard let cgImage = Self.sharedCIContext.createCGImage(ciImage, from: ciImage.extent) else {
      return nil
    }
    return UIImage(cgImage: cgImage).pngData()
  }

  // MARK: - RTCVideoRenderer

  func setSize(_ size: CGSize) {}

  func renderFrame(_ frame: RTCVideoFrame?) {
    guard let frame, let rawPixelBuffer = extractPixelBuffer(from: frame) else { return }

    lock.lock()
    let pipActive = pipEnabledFlag
    lock.unlock()

    let rotation = frame.rotation
    let pixelBuffer: CVPixelBuffer
    let bufferIsUpright: Bool

    // Only run the Metal BGRA rotation pass when PiP is active (since AVPictureInPictureController
    // does not honor CATransform3D on the display layer). Otherwise pass NV12 straight through
    // and rotate zero-copy via CATransform3D.
    if !pipActive || rotation == ._0 {
      pixelBuffer = rawPixelBuffer
      bufferIsUpright = (rotation == ._0)
    } else if let upright = rotatePixelBuffer(rawPixelBuffer, rotation: rotation) {
      pixelBuffer = upright
      bufferIsUpright = true
    } else {
      pixelBuffer = rawPixelBuffer
      bufferIsUpright = false
    }

    let rawW = Int32(CVPixelBufferGetWidth(pixelBuffer))
    let rawH = Int32(CVPixelBufferGetHeight(pixelBuffer))
    let displayWidth: Int32 = (!bufferIsUpright && (rotation == ._90 || rotation == ._270)) ? rawH : rawW
    let displayHeight: Int32 = (!bufferIsUpright && (rotation == ._90 || rotation == ._270)) ? rawW : rawH
    let rotationDeg = Int32(rotation.rawValue)

    var shouldEmitFirst = false
    var shouldEmitSize = false
    var rotationChanged = false

    lock.lock()
    latestPixelBuffer = pixelBuffer
    latestRotation = rotation
    latestPixelBufferIsUpright = bufferIsUpright
    if !hasRenderedFirstFrame {
      hasRenderedFirstFrame = true
      shouldEmitFirst = true
    }
    if currentLayerRotation != rotation {
      currentLayerRotation = rotation
      rotationChanged = true
    }
    if displayWidth != lastWidth || displayHeight != lastHeight || rotationDeg != lastRotation {
      lastWidth = displayWidth
      lastHeight = displayHeight
      lastRotation = rotationDeg
      shouldEmitSize = true
    }
    lock.unlock()

    guard let sampleBuffer = createSampleBuffer(from: pixelBuffer) else { return }

    DispatchQueue.main.async { [weak self] in
      guard let self else { return }
      if rotationChanged {
        self.updateLayerGeometryAndTransform()
      }
      if self.window != nil && !self.bounds.isEmpty {
        if self.displayLayer.status == .failed || self.displayLayer.requiresFlushToResumeDecoding {
          self.displayLayer.flush()
        }
        if self.displayLayer.isReadyForMoreMediaData {
          self.displayLayer.enqueue(sampleBuffer)
        }
      }
      if shouldEmitSize {
        self.onVideoSizeCallback?(displayWidth, displayHeight, rotationDeg)
      }
      if shouldEmitFirst {
        self.onFirstFrameCallback?()
      }
    }
  }

  private static func cgImageOrientation(for rotation: RTCVideoRotation) -> CGImagePropertyOrientation? {
    switch rotation {
    case ._90: return .right
    case ._180: return .down
    case ._270: return .left
    default: return nil
    }
  }

  private func rotatePixelBuffer(_ source: CVPixelBuffer, rotation: RTCVideoRotation) -> CVPixelBuffer? {
    guard let orientation = Self.cgImageOrientation(for: rotation) else {
      return source
    }

    let oriented = CIImage(cvPixelBuffer: source).oriented(orientation)
    let targetW = Int(oriented.extent.width)
    let targetH = Int(oriented.extent.height)
    guard targetW > 0, targetH > 0 else { return nil }

    guard let dest = dequeueRotationBuffer(width: targetW, height: targetH) else { return nil }
    let shifted = oriented.transformed(
      by: CGAffineTransform(translationX: -oriented.extent.origin.x, y: -oriented.extent.origin.y)
    )
    Self.sharedCIContext.render(shifted, to: dest)
    return dest
  }

  private func dequeueRotationBuffer(width: Int, height: Int) -> CVPixelBuffer? {
    lock.lock()
    if rotationPool == nil || rotationPoolWidth != width || rotationPoolHeight != height {
      if let oldPool = rotationPool {
        CVPixelBufferPoolFlush(oldPool, .excessBuffers)
      }
      var newPool: CVPixelBufferPool?
      let poolAttrs: [CFString: Any] = [
        kCVPixelBufferPoolMinimumBufferCountKey: 2,
      ]
      let attrs: [CFString: Any] = [
        kCVPixelBufferPixelFormatTypeKey: kCVPixelFormatType_32BGRA,
        kCVPixelBufferWidthKey: width,
        kCVPixelBufferHeightKey: height,
        kCVPixelBufferIOSurfacePropertiesKey: [:] as [CFString: Any],
        kCVPixelBufferMetalCompatibilityKey: true,
      ]
      CVPixelBufferPoolCreate(kCFAllocatorDefault, poolAttrs as CFDictionary, attrs as CFDictionary, &newPool)
      rotationPool = newPool
      rotationPoolWidth = width
      rotationPoolHeight = height
    }
    let pool = rotationPool
    lock.unlock()

    guard let pool else { return nil }
    let auxAttrs: [CFString: Any] = [
      kCVPixelBufferPoolAllocationThresholdKey: Self.maxPoolBufferCount,
    ]
    var out: CVPixelBuffer?
    let status = CVPixelBufferPoolCreatePixelBufferWithAuxAttributes(
      kCFAllocatorDefault,
      pool,
      auxAttrs as CFDictionary,
      &out
    )
    return status == kCVReturnSuccess ? out : nil
  }

  private func dequeueNV12Buffer(width: Int, height: Int) -> CVPixelBuffer? {
    lock.lock()
    if nv12Pool == nil || nv12PoolWidth != width || nv12PoolHeight != height {
      if let oldPool = nv12Pool {
        CVPixelBufferPoolFlush(oldPool, .excessBuffers)
      }
      var newPool: CVPixelBufferPool?
      let poolAttrs: [CFString: Any] = [
        kCVPixelBufferPoolMinimumBufferCountKey: 2,
      ]
      let attrs: [CFString: Any] = [
        kCVPixelBufferPixelFormatTypeKey: kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange,
        kCVPixelBufferWidthKey: width,
        kCVPixelBufferHeightKey: height,
        kCVPixelBufferIOSurfacePropertiesKey: [:] as [CFString: Any],
        kCVPixelBufferCGImageCompatibilityKey: true,
        kCVPixelBufferCGBitmapContextCompatibilityKey: true,
      ]
      CVPixelBufferPoolCreate(kCFAllocatorDefault, poolAttrs as CFDictionary, attrs as CFDictionary, &newPool)
      nv12Pool = newPool
      nv12PoolWidth = width
      nv12PoolHeight = height
    }
    let pool = nv12Pool
    lock.unlock()

    guard let pool else { return nil }
    let auxAttrs: [CFString: Any] = [
      kCVPixelBufferPoolAllocationThresholdKey: Self.maxPoolBufferCount,
    ]
    var out: CVPixelBuffer?
    let status = CVPixelBufferPoolCreatePixelBufferWithAuxAttributes(
      kCFAllocatorDefault,
      pool,
      auxAttrs as CFDictionary,
      &out
    )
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
    guard let dst = dequeueNV12Buffer(width: width, height: height) else { return nil }

    CVPixelBufferLockBaseAddress(dst, [])
    defer { CVPixelBufferUnlockBaseAddress(dst, []) }

    if let dstY = CVPixelBufferGetBaseAddressOfPlane(dst, 0) {
      let dstStrideY = CVPixelBufferGetBytesPerRowOfPlane(dst, 0)
      let srcStrideY = Int(i420.strideY)
      let srcY = i420.dataY
      if dstStrideY == srcStrideY && srcStrideY == width {
        memcpy(dstY, srcY, width * height)
      } else {
        for row in 0..<height {
          memcpy(dstY.advanced(by: row * dstStrideY), srcY.advanced(by: row * srcStrideY), width)
        }
      }
    }

    if let dstUV = CVPixelBufferGetBaseAddressOfPlane(dst, 1) {
      let dstStrideUV = CVPixelBufferGetBytesPerRowOfPlane(dst, 1)
      let srcStrideU = Int(i420.strideU)
      let srcStrideV = Int(i420.strideV)
      let chromaHeight = (height + 1) / 2
      let chromaWidth = (width + 1) / 2

      var srcCb = vImage_Buffer(
        data: UnsafeMutableRawPointer(mutating: i420.dataU),
        height: vImagePixelCount(chromaHeight),
        width: vImagePixelCount(chromaWidth),
        rowBytes: srcStrideU
      )
      var srcCr = vImage_Buffer(
        data: UnsafeMutableRawPointer(mutating: i420.dataV),
        height: vImagePixelCount(chromaHeight),
        width: vImagePixelCount(chromaWidth),
        rowBytes: srcStrideV
      )
      let vErr: vImage_Error = withUnsafePointer(to: &srcCb) { cbPtr in
        withUnsafePointer(to: &srcCr) { crPtr in
          var srcPlanes: [UnsafePointer<vImage_Buffer>?] = [cbPtr, crPtr]
          var dstChannels: [UnsafeMutableRawPointer?] = [dstUV, dstUV.advanced(by: 1)]
          return srcPlanes.withUnsafeMutableBufferPointer { srcBuf in
            dstChannels.withUnsafeMutableBufferPointer { dstBuf in
              vImageConvert_PlanarToChunky8(
                srcBuf.baseAddress!,
                dstBuf.baseAddress!,
                2,
                2,
                vImagePixelCount(chromaWidth),
                vImagePixelCount(chromaHeight),
                dstStrideUV,
                vImage_Flags(kvImageNoFlags)
              )
            }
          }
        }
      }
      if vErr != kvImageNoError {
        let srcU = i420.dataU
        let srcV = i420.dataV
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
    }

    return dst
  }

  private func createFormatDescription(for pixelBuffer: CVPixelBuffer) -> CMVideoFormatDescription? {
    var formatDescription: CMVideoFormatDescription?
    let formatStatus = CMVideoFormatDescriptionCreateForImageBuffer(
      allocator: kCFAllocatorDefault,
      imageBuffer: pixelBuffer,
      formatDescriptionOut: &formatDescription
    )
    guard formatStatus == noErr, let formatDescription else { return nil }

    let width = CVPixelBufferGetWidth(pixelBuffer)
    let height = CVPixelBufferGetHeight(pixelBuffer)
    let pixelFormat = CVPixelBufferGetPixelFormatType(pixelBuffer)
    lock.lock()
    cachedFormatDescription = formatDescription
    cachedFormatWidth = width
    cachedFormatHeight = height
    cachedFormatPixelType = pixelFormat
    lock.unlock()
    return formatDescription
  }

  private func getOrCreateFormatDescription(for pixelBuffer: CVPixelBuffer) -> CMVideoFormatDescription? {
    let width = CVPixelBufferGetWidth(pixelBuffer)
    let height = CVPixelBufferGetHeight(pixelBuffer)
    let pixelFormat = CVPixelBufferGetPixelFormatType(pixelBuffer)

    lock.lock()
    if let cached = cachedFormatDescription,
       cachedFormatWidth == width,
       cachedFormatHeight == height,
       cachedFormatPixelType == pixelFormat {
      lock.unlock()
      return cached
    }
    lock.unlock()

    return createFormatDescription(for: pixelBuffer)
  }

  private func createSampleBuffer(from pixelBuffer: CVPixelBuffer) -> CMSampleBuffer? {
    guard let formatDescription = getOrCreateFormatDescription(for: pixelBuffer) else { return nil }

    var timingInfo = CMSampleTimingInfo(
      duration: .invalid,
      presentationTimeStamp: CMClockGetTime(CMClockGetHostTimeClock()),
      decodeTimeStamp: .invalid
    )
    var sampleBuffer: CMSampleBuffer?
    var sampleStatus = CMSampleBufferCreateReadyWithImageBuffer(
      allocator: kCFAllocatorDefault,
      imageBuffer: pixelBuffer,
      formatDescription: formatDescription,
      sampleTiming: &timingInfo,
      sampleBufferOut: &sampleBuffer
    )
    // Different pixel buffer sources (e.g. AVCaptureSession vs CoreImage GPU filter) can share
    // width/height/pixelFormat while differing in color-space attachments, causing -12743
    // (kCMSampleBufferError_InvalidMediaFormat). Rebuild and refresh the cached description.
    if sampleStatus != noErr, let freshFormat = createFormatDescription(for: pixelBuffer) {
      sampleBuffer = nil
      sampleStatus = CMSampleBufferCreateReadyWithImageBuffer(
        allocator: kCFAllocatorDefault,
        imageBuffer: pixelBuffer,
        formatDescription: freshFormat,
        sampleTiming: &timingInfo,
        sampleBufferOut: &sampleBuffer
      )
    }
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
