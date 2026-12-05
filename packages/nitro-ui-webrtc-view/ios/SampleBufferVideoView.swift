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
internal import NitroWebRTCSPI
internal import QuartzCore
internal import UIKit

/// High-performance hardware compositor video view powered by `AVSampleBufferDisplayLayer`.
/// - Zero-copy direct scanout for `CVPixelBuffer`-backed `NitroVideoFrame` frames using
///   `CATransform3D` rotation (no GPU BGRA copy/rotation pass) whenever rendering inline
///   (even if `enablePiP` is true).
/// - Metal-accelerated orientation normalization (capped IOSurface BGRA pool) ONLY while iOS
///   Picture-in-Picture is actively presenting (`isPiPActive == true`), plus lazy snapshot
///   rotation in `capturePNGData()`.
/// - Accelerate (`vImageConvert_PlanarToChunky8`) + pooled NV12 conversion for software-decoded
///   I420 frames (VP8/VP9/AV1) supplied via `NitroVideoFrame.i420Provider`.
/// - Frame conversion, `CMSampleBuffer` creation, and `AVSampleBufferDisplayLayer` enqueue run
///   on a dedicated serial `renderQueue` with latest-frame coalescing (zero main-thread per-frame
///   dispatching); main thread is touched only on layout/window changes, rotation/dimension
///   changes, and first-frame callbacks.
final class SampleBufferVideoView:
  UIView,
  NitroVideoSink,
  AVPictureInPictureControllerDelegate,
  AVPictureInPictureSampleBufferPlaybackDelegate
{
  private struct CapturedFrame {
    let pixelBuffer: CVPixelBuffer
    let rotation: Int32
    let timestampNs: Int64
    let isUpright: Bool
    let cropX: Int32
    let cropY: Int32
    let cropWidth: Int32
    let cropHeight: Int32
  }

  private typealias SnapshotCompletion = (CapturedFrame?) -> Void

  private static let sharedCIContext: CIContext = {
    if let device = NitroWebRTCSPI.shared.sharedMetalDevice {
      return CIContext(mtlDevice: device, options: [.cacheIntermediates: false])
    }
    return CIContext(options: [.useSoftwareRenderer: false])
  }()

  private static let maxPoolBufferCount = 12
  private static let snapshotTimeoutSeconds: TimeInterval = 1.5
  private static let snapshotFreshFrameGraceSeconds: TimeInterval = 0.35
  private static let preAttachReplayMinIntervalSeconds: CFAbsoluteTime = 0.5
  private static let snapshotCacheMinIntervalSeconds: CFAbsoluteTime = 1.0

  let displayLayer = AVSampleBufferDisplayLayer()

  private let renderQueue = DispatchQueue(
    label: "com.nitroui.webrtc.samplebuffer.render",
    qos: .userInteractive
  )

  private let lock = NSLock()
  private var isViewCounted = false
  private var isWindowAttached = false
  private var isViewVisibleForDisplay = false
  private var isPiPActive = false
  private var frameGeneration: UInt64 = 0

  private var pendingFrame: NitroVideoFrame?
  private var isDrainingRenderQueue = false

  private var hasRenderedFirstFrame = false
  private var lastWidth: Int32 = 0
  private var lastHeight: Int32 = 0
  private var lastRotation: Int32 = 0
  private var lastTimestampNs: Int64 = 0
  private var currentLayerRotation: Int32 = 0

  // Retained ONLY while not yet attached to a visible window (copied off external pools);
  // cleared immediately once enqueued onto a visible display layer.
  private var preAttachReplayFrame: CapturedFrame?
  private var lastReplayCopyTimestamp: CFAbsoluteTime = 0

  // Lightweight owned copy of the most recently rendered frame (throttled to <= 1 Hz and
  // cleared on unmount/background/reset) so snapshots succeed cleanly on idle/static tracks
  // without pinning camera/decoder pixel-buffer pool slots.
  private var lastSnapshotFrame: CapturedFrame?
  private var lastSnapshotCopyTimestamp: CFAbsoluteTime = 0

  private var pendingSnapshotCompletions: [UUID: SnapshotCompletion] = [:]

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
  var onWindowAttachmentChanged: ((Bool) -> Void)?

  var isCurrentlyInPiP: Bool {
    lock.lock()
    defer { lock.unlock() }
    return isPiPActive
  }

  func setWindowAttachmentCounted(_ attached: Bool) {
    lock.lock()
    if attached && !isViewCounted {
      isViewCounted = true
      NitroWebRTCSPI.shared.adjustActiveVideoViews(1)
    } else if !attached && isViewCounted {
      isViewCounted = false
      NitroWebRTCSPI.shared.adjustActiveVideoViews(-1)
    }
    lock.unlock()
  }

  var isMirrored: Bool = false {
    didSet { updateLayerGeometryAndTransform() }
  }

  var videoFit: VideoFit = .cover {
    didSet { updateVideoGravity() }
  }

  var isPiPEnabled: Bool = false {
    didSet {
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
    pipController?.delegate = nil
    setWindowAttachmentCounted(false)

    lock.lock()
    pendingFrame = nil
    preAttachReplayFrame = nil
    lastSnapshotFrame = nil
    let snapshotWaiters = Array(pendingSnapshotCompletions.values)
    pendingSnapshotCompletions.removeAll()
    lock.unlock()

    for waiter in snapshotWaiters {
      waiter(nil)
    }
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
    let attached = (window != nil)
    setWindowAttachmentCounted(attached)

    var poolsToFlush: [CVPixelBufferPool] = []
    lock.lock()
    isWindowAttached = attached
    if !attached && !isPiPActive {
      pendingFrame = nil
      preAttachReplayFrame = nil
      lastSnapshotFrame = nil
      lastSnapshotCopyTimestamp = 0
      if let rPool = rotationPool {
        poolsToFlush.append(rPool)
      }
      if let nPool = nv12Pool {
        poolsToFlush.append(nPool)
      }
    }
    lock.unlock()

    for pool in poolsToFlush {
      CVPixelBufferPoolFlush(pool, .excessBuffers)
    }

    updateDisplayReadinessAndGeometry()
    onWindowAttachmentChanged?(attached)
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    updateDisplayReadinessAndGeometry()
  }

  private func updateDisplayReadinessAndGeometry() {
    updateLayerGeometryAndTransform()
    let nowReady = (window != nil) && !bounds.isEmpty
    var replayToEnqueue: CapturedFrame?
    var replayGeneration: UInt64 = 0

    lock.lock()
    let becameReady = nowReady && !isViewVisibleForDisplay
    isViewVisibleForDisplay = nowReady
    if nowReady {
      replayToEnqueue = preAttachReplayFrame
      if let replay = replayToEnqueue, lastSnapshotFrame == nil {
        lastSnapshotFrame = replay
        lastSnapshotCopyTimestamp = CFAbsoluteTimeGetCurrent()
      }
      preAttachReplayFrame = nil
      replayGeneration = frameGeneration
    }
    lock.unlock()

    if becameReady || replayToEnqueue != nil {
      renderQueue.async { [weak self] in
        guard let self else { return }
        if self.displayLayer.status == .failed || self.displayLayer.requiresFlushToResumeDecoding {
          self.displayLayer.flush()
        }
        guard let replay = replayToEnqueue else { return }

        self.lock.lock()
        let isStillValid = (self.frameGeneration == replayGeneration) &&
          (self.isViewVisibleForDisplay || self.isPiPActive)
        self.lock.unlock()
        guard isStillValid else { return }

        guard let sampleBuffer = self.createSampleBuffer(from: replay.pixelBuffer) else { return }
        if self.displayLayer.isReadyForMoreMediaData {
          self.displayLayer.enqueue(sampleBuffer)
          var shouldEmitFirst = false
          self.lock.lock()
          if self.frameGeneration == replayGeneration && !self.hasRenderedFirstFrame {
            self.hasRenderedFirstFrame = true
            shouldEmitFirst = true
          }
          self.lock.unlock()
          if shouldEmitFirst {
            DispatchQueue.main.async { [weak self] in
              self?.onFirstFrameCallback?()
            }
          }
        }
      }
    }
  }

  @objc private func handleDidEnterBackground() {
    lock.lock()
    if !isPiPActive {
      pendingFrame = nil
      preAttachReplayFrame = nil
      lastSnapshotFrame = nil
      lastSnapshotCopyTimestamp = 0
    }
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
    frameGeneration &+= 1
    pendingFrame = nil
    hasRenderedFirstFrame = false
    lastWidth = 0
    lastHeight = 0
    lastRotation = 0
    lastTimestampNs = 0
    currentLayerRotation = 0
    preAttachReplayFrame = nil
    lastReplayCopyTimestamp = 0
    lastSnapshotFrame = nil
    lastSnapshotCopyTimestamp = 0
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

    renderQueue.async { [weak self] in
      self?.displayLayer.flushAndRemoveImage()
    }
    DispatchQueue.main.async { [weak self] in
      self?.updateLayerGeometryAndTransform()
    }
  }

  private func updateVideoGravity() {
    displayLayer.videoGravity = (videoFit == .contain) ? .resizeAspect : .resizeAspectFill
  }

  private func updateLayerGeometryAndTransform() {
    lock.lock()
    let rotation = currentLayerRotation
    let pipActive = isPiPActive
    lock.unlock()

    let applyRotation = !pipActive && rotation != 0
    let isQuarterTurn = applyRotation && (rotation == 90 || rotation == 270)
    let targetBounds = isQuarterTurn
      ? CGRect(x: 0, y: 0, width: bounds.height, height: bounds.width)
      : bounds

    var transform = CATransform3DIdentity
    if applyRotation {
      let angle: CGFloat
      switch rotation {
      case 90: angle = .pi / 2.0
      case 180: angle = .pi
      case 270: angle = -.pi / 2.0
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

  private func setPiPActive(_ active: Bool) {
    let changed: Bool
    let detachedAfterPiPStop: Bool
    lock.lock()
    changed = (isPiPActive != active)
    isPiPActive = active
    detachedAfterPiPStop = changed && !active && !isWindowAttached
    if !active, let rPool = rotationPool {
      CVPixelBufferPoolFlush(rPool, .excessBuffers)
      rotationPool = nil
      rotationPoolWidth = 0
      rotationPoolHeight = 0
    }
    lock.unlock()

    if changed {
      if Thread.isMainThread {
        updateLayerGeometryAndTransform()
        if detachedAfterPiPStop {
          onWindowAttachmentChanged?(false)
        }
      } else {
        DispatchQueue.main.async { [weak self] in
          self?.updateLayerGeometryAndTransform()
          if detachedAfterPiPStop {
            self?.onWindowAttachmentChanged?(false)
          }
        }
      }
    }
  }

  private func configurePiP() {
    guard AVPictureInPictureController.isPictureInPictureSupported() else {
      pipPossibleObservation?.invalidate()
      pipPossibleObservation = nil
      pipController?.delegate = nil
      pipController = nil
      pendingStartPiP = false
      setPiPActive(false)
      return
    }
    if isPiPEnabled {
      if pipController == nil {
        let contentSource = AVPictureInPictureController.ContentSource(
          sampleBufferDisplayLayer: displayLayer,
          playbackDelegate: self
        )
        let controller = AVPictureInPictureController(contentSource: contentSource)
        controller.delegate = self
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
      pipController?.delegate = nil
      pipController?.stopPictureInPicture()
      pipController = nil
      setPiPActive(false)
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
    let semaphore = DispatchSemaphore(value: 0)
    let stateLock = NSLock()
    var completed = false
    var captured: CapturedFrame?

    let requestId = UUID()
    let completion: SnapshotCompletion = { frame in
      stateLock.lock()
      let shouldSignal = !completed
      if shouldSignal {
        completed = true
        captured = frame
      }
      stateLock.unlock()
      if shouldSignal {
        semaphore.signal()
      }
    }

    lock.lock()
    let hasCachedFallback = (lastSnapshotFrame != nil || preAttachReplayFrame != nil)
    pendingSnapshotCompletions[requestId] = completion
    lock.unlock()

    // Prefer a fresh live frame if one arrives promptly; on idle/paused/static tracks where
    // a lightweight cached frame is already available, fall back quickly instead of timing out.
    let waitTimeout = hasCachedFallback
      ? Self.snapshotFreshFrameGraceSeconds
      : Self.snapshotTimeoutSeconds
    let waitResult = semaphore.wait(timeout: .now() + waitTimeout)
    if waitResult == .timedOut {
      lock.lock()
      pendingSnapshotCompletions.removeValue(forKey: requestId)
      let fallback = lastSnapshotFrame ?? preAttachReplayFrame
      lock.unlock()

      stateLock.lock()
      if !completed {
        completed = true
        captured = fallback
      }
      stateLock.unlock()
    }

    guard let frame = captured else { return nil }
    var ciImage = CIImage(cvPixelBuffer: frame.pixelBuffer)
    ciImage = Self.applyCropIfNeeded(
      to: ciImage,
      pixelBuffer: frame.pixelBuffer,
      cropX: frame.cropX,
      cropY: frame.cropY,
      cropWidth: frame.cropWidth,
      cropHeight: frame.cropHeight
    )
    if !frame.isUpright && frame.rotation != 0 {
      if let orientation = Self.cgImageOrientation(for: frame.rotation) {
        ciImage = ciImage.oriented(orientation)
      }
    }
    guard let cgImage = Self.sharedCIContext.createCGImage(ciImage, from: ciImage.extent) else {
      return nil
    }
    return UIImage(cgImage: cgImage).pngData()
  }

  // MARK: - NitroVideoSink

  func onFrame(_ frame: NitroVideoFrame) {
    let shouldSchedule: Bool
    lock.lock()
    pendingFrame = frame
    if !isDrainingRenderQueue {
      isDrainingRenderQueue = true
      shouldSchedule = true
    } else {
      shouldSchedule = false
    }
    lock.unlock()

    if shouldSchedule {
      renderQueue.async { [weak self] in
        self?.drainPendingFrames()
      }
    }
  }

  private func drainPendingFrames() {
    while true {
      let frame: NitroVideoFrame?
      lock.lock()
      if let next = pendingFrame {
        frame = next
        pendingFrame = nil
      } else {
        isDrainingRenderQueue = false
        frame = nil
      }
      lock.unlock()

      guard let frame else { return }
      autoreleasepool {
        processAndEnqueueFrameOnRenderQueue(frame)
      }
    }
  }

  private static func normalizedRotation(_ degrees: Int32) -> Int32 {
    let normalized = ((degrees % 360) + 360) % 360
    switch normalized {
    case 90, 180, 270: return normalized
    default: return 0
    }
  }

  private func processAndEnqueueFrameOnRenderQueue(_ frame: NitroVideoFrame) {
    let now = CFAbsoluteTimeGetCurrent()
    lock.lock()
    let generation = frameGeneration
    let pipActive = isPiPActive
    let hasSnapshotsWaiting = !pendingSnapshotCompletions.isEmpty
    let canEnqueueInitially = isViewVisibleForDisplay || pipActive
    let shouldCopyReplayInitially = !canEnqueueInitially &&
      (preAttachReplayFrame == nil || (now - lastReplayCopyTimestamp) >= Self.preAttachReplayMinIntervalSeconds)
    lock.unlock()

    let rotation = Self.normalizedRotation(frame.rotation)
    let rotationDeg = rotation
    let timestampNs = frame.timestampNs

    if !canEnqueueInitially && !hasSnapshotsWaiting && !shouldCopyReplayInitially {
      let rawW = frame.width
      let rawH = frame.height
      let displayWidth: Int32 = (rotation == 90 || rotation == 270) ? rawH : rawW
      let displayHeight: Int32 = (rotation == 90 || rotation == 270) ? rawW : rawH
      var rotationChanged = false
      var shouldEmitSize = false

      lock.lock()
      if frameGeneration != generation {
        lock.unlock()
        return
      }
      lastTimestampNs = timestampNs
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

      if rotationChanged || shouldEmitSize {
        DispatchQueue.main.async { [weak self] in
          guard let self else { return }
          if rotationChanged {
            self.updateLayerGeometryAndTransform()
          }
          if shouldEmitSize {
            self.onVideoSizeCallback?(displayWidth, displayHeight, rotationDeg)
          }
        }
      }
      return
    }

    guard let rawPixelBuffer = extractPixelBuffer(from: frame) else { return }

    let rawPBWidth = Int32(CVPixelBufferGetWidth(rawPixelBuffer))
    let rawPBHeight = Int32(CVPixelBufferGetHeight(rawPixelBuffer))
    let srcCropX: Int32 = (frame.pixelBuffer != nil) ? frame.cropX : 0
    let srcCropY: Int32 = (frame.pixelBuffer != nil) ? frame.cropY : 0
    let srcCropW: Int32 = (frame.pixelBuffer != nil && frame.cropWidth > 0) ? frame.cropWidth : rawPBWidth
    let srcCropH: Int32 = (frame.pixelBuffer != nil && frame.cropHeight > 0) ? frame.cropHeight : rawPBHeight

    let pixelBuffer: CVPixelBuffer
    let bufferIsUpright: Bool
    let effectiveCropX: Int32
    let effectiveCropY: Int32
    let effectiveCropW: Int32
    let effectiveCropH: Int32

    // Only run the Metal BGRA rotation pass when PiP is actually active (since
    // AVPictureInPictureController ignores CATransform3D on the display layer).
    // While inline, always stay on the zero-copy NV12 + CATransform3D fast path.
    if !pipActive || rotation == 0 {
      pixelBuffer = rawPixelBuffer
      bufferIsUpright = (rotation == 0)
      effectiveCropX = srcCropX
      effectiveCropY = srcCropY
      effectiveCropW = srcCropW
      effectiveCropH = srcCropH
    } else if let upright = rotatePixelBuffer(
      rawPixelBuffer,
      rotation: rotation,
      cropX: srcCropX,
      cropY: srcCropY,
      cropWidth: srcCropW,
      cropHeight: srcCropH
    ) {
      pixelBuffer = upright
      bufferIsUpright = true
      effectiveCropX = 0
      effectiveCropY = 0
      effectiveCropW = Int32(CVPixelBufferGetWidth(upright))
      effectiveCropH = Int32(CVPixelBufferGetHeight(upright))
    } else {
      pixelBuffer = rawPixelBuffer
      bufferIsUpright = false
      effectiveCropX = srcCropX
      effectiveCropY = srcCropY
      effectiveCropW = srcCropW
      effectiveCropH = srcCropH
    }

    let rawW = Int32(CVPixelBufferGetWidth(pixelBuffer))
    let rawH = Int32(CVPixelBufferGetHeight(pixelBuffer))
    let displayWidth: Int32 = (!bufferIsUpright && (rotation == 90 || rotation == 270)) ? rawH : rawW
    let displayHeight: Int32 = (!bufferIsUpright && (rotation == 90 || rotation == 270)) ? rawW : rawH

    var snapshotWaiters: [SnapshotCompletion] = []
    var shouldEmitSize = false
    var rotationChanged = false
    var canEnqueue = false
    var shouldCopyReplay = false
    var shouldCopySnapshotCache = false

    lock.lock()
    if frameGeneration != generation {
      lock.unlock()
      return
    }
    lastTimestampNs = timestampNs
    if !pendingSnapshotCompletions.isEmpty {
      snapshotWaiters = Array(pendingSnapshotCompletions.values)
      pendingSnapshotCompletions.removeAll()
    }
    canEnqueue = isViewVisibleForDisplay || isPiPActive
    let currentTime = CFAbsoluteTimeGetCurrent()
    if canEnqueue {
      preAttachReplayFrame = nil
      shouldCopySnapshotCache = snapshotWaiters.isEmpty && (
        lastSnapshotFrame == nil ||
        (currentTime - lastSnapshotCopyTimestamp) >= Self.snapshotCacheMinIntervalSeconds
      )
    } else {
      shouldCopyReplay = (preAttachReplayFrame == nil) ||
        ((currentTime - lastReplayCopyTimestamp) >= Self.preAttachReplayMinIntervalSeconds)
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

    if !snapshotWaiters.isEmpty {
      let ownedSnapshotBuffer = copyPixelBuffer(pixelBuffer)
      let snapshotBuffer = ownedSnapshotBuffer ?? pixelBuffer
      let snapshotFrame = CapturedFrame(
        pixelBuffer: snapshotBuffer,
        rotation: rotation,
        timestampNs: timestampNs,
        isUpright: bufferIsUpright,
        cropX: effectiveCropX,
        cropY: effectiveCropY,
        cropWidth: effectiveCropW,
        cropHeight: effectiveCropH
      )
      if ownedSnapshotBuffer != nil {
        let copyTime = CFAbsoluteTimeGetCurrent()
        lock.lock()
        if frameGeneration == generation {
          lastSnapshotFrame = snapshotFrame
          lastSnapshotCopyTimestamp = copyTime
        }
        lock.unlock()
      }
      for waiter in snapshotWaiters {
        waiter(snapshotFrame)
      }
    }

    var shouldEmitFirst = false
    if canEnqueue {
      if let sampleBuffer = createSampleBuffer(from: pixelBuffer) {
        if displayLayer.status == .failed || displayLayer.requiresFlushToResumeDecoding {
          displayLayer.flush()
        }
        if displayLayer.isReadyForMoreMediaData {
          displayLayer.enqueue(sampleBuffer)
          lock.lock()
          if frameGeneration == generation && !hasRenderedFirstFrame {
            hasRenderedFirstFrame = true
            shouldEmitFirst = true
          }
          lock.unlock()
        }
      }
      if shouldCopySnapshotCache, let copied = copyPixelBuffer(pixelBuffer) {
        let copyTime = CFAbsoluteTimeGetCurrent()
        lock.lock()
        if frameGeneration == generation && (isViewVisibleForDisplay || isPiPActive) {
          lastSnapshotFrame = CapturedFrame(
            pixelBuffer: copied,
            rotation: rotation,
            timestampNs: timestampNs,
            isUpright: bufferIsUpright,
            cropX: effectiveCropX,
            cropY: effectiveCropY,
            cropWidth: effectiveCropW,
            cropHeight: effectiveCropH
          )
          lastSnapshotCopyTimestamp = copyTime
        }
        lock.unlock()
      }
    } else if shouldCopyReplay, let copied = copyPixelBuffer(pixelBuffer) {
      let copyTime = CFAbsoluteTimeGetCurrent()
      lock.lock()
      if frameGeneration == generation && !isViewVisibleForDisplay && !isPiPActive {
        preAttachReplayFrame = CapturedFrame(
          pixelBuffer: copied,
          rotation: rotation,
          timestampNs: timestampNs,
          isUpright: bufferIsUpright,
          cropX: effectiveCropX,
          cropY: effectiveCropY,
          cropWidth: effectiveCropW,
          cropHeight: effectiveCropH
        )
        lastReplayCopyTimestamp = copyTime
      }
      lock.unlock()
    }

    if rotationChanged || shouldEmitSize || shouldEmitFirst {
      DispatchQueue.main.async { [weak self] in
        guard let self else { return }
        if rotationChanged {
          self.updateLayerGeometryAndTransform()
        }
        if shouldEmitSize {
          self.onVideoSizeCallback?(displayWidth, displayHeight, rotationDeg)
        }
        if shouldEmitFirst {
          self.onFirstFrameCallback?()
        }
      }
    }
  }

  private func copyPixelBuffer(_ source: CVPixelBuffer) -> CVPixelBuffer? {
    let width = CVPixelBufferGetWidth(source)
    let height = CVPixelBufferGetHeight(source)
    let pixelFormat = CVPixelBufferGetPixelFormatType(source)
    guard width > 0, height > 0 else { return nil }

    let attrs: [CFString: Any] = [
      kCVPixelBufferIOSurfacePropertiesKey: [:] as [CFString: Any],
    ]
    var copyOut: CVPixelBuffer?
    let status = CVPixelBufferCreate(
      kCFAllocatorDefault,
      width,
      height,
      pixelFormat,
      attrs as CFDictionary,
      &copyOut
    )
    guard status == kCVReturnSuccess, let copy = copyOut else { return nil }

    CVPixelBufferLockBaseAddress(source, .readOnly)
    CVPixelBufferLockBaseAddress(copy, [])
    defer {
      CVPixelBufferUnlockBaseAddress(copy, [])
      CVPixelBufferUnlockBaseAddress(source, .readOnly)
    }

    let planeCount = CVPixelBufferGetPlaneCount(source)
    if planeCount > 0 {
      guard CVPixelBufferGetPlaneCount(copy) == planeCount else { return nil }
      for plane in 0..<planeCount {
        guard let srcBase = CVPixelBufferGetBaseAddressOfPlane(source, plane),
              let dstBase = CVPixelBufferGetBaseAddressOfPlane(copy, plane) else {
          return nil
        }
        let srcStride = CVPixelBufferGetBytesPerRowOfPlane(source, plane)
        let dstStride = CVPixelBufferGetBytesPerRowOfPlane(copy, plane)
        let planeHeight = CVPixelBufferGetHeightOfPlane(source, plane)
        let copyBytes = min(srcStride, dstStride)
        if srcStride == dstStride {
          memcpy(dstBase, srcBase, copyBytes * planeHeight)
        } else {
          for row in 0..<planeHeight {
            memcpy(
              dstBase.advanced(by: row * dstStride),
              srcBase.advanced(by: row * srcStride),
              copyBytes
            )
          }
        }
      }
    } else {
      guard let srcBase = CVPixelBufferGetBaseAddress(source),
            let dstBase = CVPixelBufferGetBaseAddress(copy) else {
        return nil
      }
      let srcStride = CVPixelBufferGetBytesPerRow(source)
      let dstStride = CVPixelBufferGetBytesPerRow(copy)
      let copyBytes = min(srcStride, dstStride)
      if srcStride == dstStride {
        memcpy(dstBase, srcBase, copyBytes * height)
      } else {
        for row in 0..<height {
          memcpy(
            dstBase.advanced(by: row * dstStride),
            srcBase.advanced(by: row * srcStride),
            copyBytes
          )
        }
      }
    }

    CVBufferPropagateAttachments(source, copy)
    return copy
  }

  private static func applyCropIfNeeded(
    to ciImage: CIImage,
    pixelBuffer: CVPixelBuffer,
    cropX: Int32,
    cropY: Int32,
    cropWidth: Int32,
    cropHeight: Int32
  ) -> CIImage {
    let pbWidth = CVPixelBufferGetWidth(pixelBuffer)
    let pbHeight = CVPixelBufferGetHeight(pixelBuffer)
    let cx = Int(cropX)
    let cy = Int(cropY)
    let cw = Int(cropWidth)
    let ch = Int(cropHeight)
    guard cw > 0, ch > 0, (cx > 0 || cy > 0 || cw < pbWidth || ch < pbHeight) else {
      return ciImage
    }
    let clampedX = max(0, min(pbWidth, cx))
    let clampedYTop = max(0, min(pbHeight, cy))
    let clampedW = min(cw, pbWidth - clampedX)
    let clampedH = min(ch, pbHeight - clampedYTop)
    guard clampedW > 0, clampedH > 0 else {
      return ciImage
    }
    // CoreImage uses bottom-left origin while WebRTC cropX/cropY use top-left origin.
    let ciY = pbHeight - clampedYTop - clampedH
    let cropRect = CGRect(x: clampedX, y: ciY, width: clampedW, height: clampedH)
    return ciImage
      .cropped(to: cropRect)
      .transformed(by: CGAffineTransform(translationX: -cropRect.origin.x, y: -cropRect.origin.y))
  }

  private static func cgImageOrientation(for rotation: Int32) -> CGImagePropertyOrientation? {
    switch rotation {
    case 90: return .right
    case 180: return .down
    case 270: return .left
    default: return nil
    }
  }

  private func rotatePixelBuffer(
    _ source: CVPixelBuffer,
    rotation: Int32,
    cropX: Int32,
    cropY: Int32,
    cropWidth: Int32,
    cropHeight: Int32
  ) -> CVPixelBuffer? {
    guard let orientation = Self.cgImageOrientation(for: rotation) else {
      return source
    }

    let cropped = Self.applyCropIfNeeded(
      to: CIImage(cvPixelBuffer: source),
      pixelBuffer: source,
      cropX: cropX,
      cropY: cropY,
      cropWidth: cropWidth,
      cropHeight: cropHeight
    )
    let oriented = cropped.oriented(orientation)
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

  private func extractPixelBuffer(from frame: NitroVideoFrame) -> CVPixelBuffer? {
    if let pixelBuffer = frame.pixelBuffer {
      return pixelBuffer
    }
    guard let i420Provider = frame.i420Provider else {
      return nil
    }
    var converted: CVPixelBuffer?
    let supplied = i420Provider { [weak self] planes in
      converted = self?.convertI420ToNV12PixelBuffer(planes)
    }
    return supplied ? converted : nil
  }

  private func convertI420ToNV12PixelBuffer(_ i420: NitroI420Planes) -> CVPixelBuffer? {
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
          var srcPlanes: (UnsafePointer<vImage_Buffer>?, UnsafePointer<vImage_Buffer>?) = (cbPtr, crPtr)
          var dstChannels: (UnsafeMutableRawPointer?, UnsafeMutableRawPointer?) = (dstUV, dstUV.advanced(by: 1))
          return withUnsafeMutablePointer(to: &srcPlanes) { srcTuplePtr in
            withUnsafeMutablePointer(to: &dstChannels) { dstTuplePtr in
              srcTuplePtr.withMemoryRebound(to: UnsafePointer<vImage_Buffer>?.self, capacity: 2) { srcBase in
                dstTuplePtr.withMemoryRebound(to: UnsafeMutableRawPointer?.self, capacity: 2) { dstBase in
                  vImageConvert_PlanarToChunky8(
                    srcBase,
                    dstBase,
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

  // MARK: - AVPictureInPictureControllerDelegate

  func pictureInPictureControllerWillStartPictureInPicture(
    _ pictureInPictureController: AVPictureInPictureController
  ) {
    setPiPActive(true)
  }

  func pictureInPictureControllerDidStartPictureInPicture(
    _ pictureInPictureController: AVPictureInPictureController
  ) {
    setPiPActive(true)
  }

  func pictureInPictureControllerDidStopPictureInPicture(
    _ pictureInPictureController: AVPictureInPictureController
  ) {
    setPiPActive(false)
  }

  func pictureInPictureController(
    _ pictureInPictureController: AVPictureInPictureController,
    failedToStartPictureInPictureWithError error: Error
  ) {
    pendingStartPiP = false
    setPiPActive(false)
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
