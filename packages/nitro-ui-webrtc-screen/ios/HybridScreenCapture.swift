internal import CoreFoundation
internal import CoreMedia
internal import CoreVideo
internal import Darwin
internal import Foundation
internal import ImageIO
internal import NitroModules
internal import NitroWebRTCSPI
internal import ReplayKit
internal import UIKit

final class HybridScreenCapture: HybridScreenCaptureSpec {
  private static let socketFileName = "nw.sock"
  private static let broadcastStartedNotification = "com.nitroui.webrtc.broadcast.started"
  private static let broadcastFinishedNotification = "com.nitroui.webrtc.broadcast.finished"
  private static let darwinObserverToken = NSObject()

  private static let lock = NSLock()
  private static var currentState: ScreenCaptureState = .idle
  private static var activeTrackId: String?
  private static var activeSource: NitroExternalVideoSource?
  private static var broadcastReceiver: BroadcastSocketReceiver?
  private static var broadcastSessionObservedActive = false
  private static var isObservingBroadcastNotifications = false
  private static var lastError: String?
  private static var nextListenerId: UInt64 = 1
  private static var listeners: [UInt64: any Callback<(ScreenCaptureStatus), Void>] = [:]

  static func isSupported() throws -> Bool {
    return RPScreenRecorder.shared().isAvailable
  }

  static func getStatus() throws -> ScreenCaptureStatus {
    return snapshotStatus()
  }

  static func startCapture(options: ScreenCaptureOptions) throws -> any Promise<ScreenCaptureStatus> {
    let promise = Promise___NitroWebRTCScreen__ScreenCaptureStatus.pending()

    if let extensionId = options.broadcastExtensionBundleId, !extensionId.isEmpty {
      startBroadcastExtensionCapture(
        extensionId: extensionId,
        options: options,
        promise: promise
      )
      return promise
    }

    // Zero-setup in-app ReplayKit capture feeding a live Chromium RTCVideoTrack.
    let recorder = RPScreenRecorder.shared()
    guard recorder.isAvailable else {
      let err = "ReplayKit screen capture is unavailable on this device."
      updateStatus(state: .error, trackId: nil, error: err)
      promise.reject(error: RuntimeError(err))
      return promise
    }

    teardownActiveSession(emitStopped: false)
    updateStatus(state: .starting, trackId: nil, error: nil)

    let dimensions = resolveCaptureDimensions(options: options)
    var createdTrackId: String?
    let externalSource: NitroExternalVideoSource
    do {
      externalSource = try NitroWebRTCSPI.shared.createExternalVideoSource(
        width: dimensions.width,
        height: dimensions.height,
        fps: dimensions.fps,
        onStop: {
          lock.lock()
          let expectedId = createdTrackId
          lock.unlock()
          stopCaptureFromTrack(expectedTrackId: expectedId)
        }
      )
    } catch {
      let err = error.localizedDescription
      updateStatus(state: .error, trackId: nil, error: err)
      promise.reject(error: RuntimeError(err))
      return promise
    }

    let trackId = externalSource.trackId

    lock.lock()
    createdTrackId = trackId
    activeSource = externalSource
    activeTrackId = trackId
    lock.unlock()

    recorder.startCapture(handler: { sampleBuffer, sampleBufferType, error in
      if let error {
        lock.lock()
        let isCurrentSession = (activeTrackId == trackId)
        lock.unlock()
        if isCurrentSession {
          teardownActiveSession(emitStopped: false)
          updateStatus(state: .error, trackId: nil, error: error.localizedDescription)
        }
        return
      }
      guard sampleBufferType == .video,
            let pixelBuffer = CMSampleBufferGetImageBuffer(sampleBuffer) else {
        return
      }
      lock.lock()
      let isCurrentSession = (activeTrackId == trackId)
      lock.unlock()
      guard isCurrentSession else { return }

      let timestampSec = CMTimeGetSeconds(CMSampleBufferGetPresentationTimeStamp(sampleBuffer))
      let timestampNs = timestampSec.isFinite ? Int64(timestampSec * 1_000_000_000) : 0
      let rotation = extractRotationDegrees(from: sampleBuffer)
      externalSource.pushFrame(
        NitroVideoFrame(
          pixelBuffer: pixelBuffer,
          rotation: rotation,
          timestampNs: timestampNs
        )
      )
    }, completionHandler: { error in
      if let error {
        lock.lock()
        let isCurrentSession = (activeTrackId == trackId)
        lock.unlock()
        if isCurrentSession {
          teardownActiveSession(emitStopped: false)
          updateStatus(state: .error, trackId: nil, error: error.localizedDescription)
        }
        promise.reject(error: RuntimeError(error.localizedDescription))
        return
      }

      lock.lock()
      let isCurrentSession = (activeTrackId == trackId)
      if isCurrentSession {
        currentState = .capturing
        lastError = nil
        let status = ScreenCaptureStatus(
          state: currentState,
          isSupported: RPScreenRecorder.shared().isAvailable,
          activeTrackId: activeTrackId,
          errorMessage: lastError
        )
        let activeListeners = Array(listeners.values)
        lock.unlock()

        for listener in activeListeners {
          listener.callAndForget(status)
        }
        promise.resolve(result: status)
      } else {
        let shouldStopRecorder = (activeTrackId == nil || broadcastReceiver != nil || currentState != .capturing)
        lock.unlock()

        // stopCapture() (or a superseding session) ended this request before the ReplayKit
        // permission prompt completed: immediately stop the recorder and reject cleanly.
        if shouldStopRecorder {
          recorder.stopCapture { _ in }
        }
        promise.reject(error: RuntimeError("Screen capture was stopped before permission completed."))
      }
    })

    return promise
  }

  static func stopCapture() throws -> any Promise<Void> {
    let promise = Promise_void.pending()
    let recorder = RPScreenRecorder.shared()

    teardownActiveSession(emitStopped: false)

    if recorder.isRecording {
      recorder.stopCapture { error in
        updateStatus(state: .stopped, trackId: nil, error: error?.localizedDescription)
        if let error {
          promise.reject(error: RuntimeError(error.localizedDescription))
        } else {
          promise.resolve(result: ())
        }
      }
    } else {
      updateStatus(state: .stopped, trackId: nil, error: nil)
      promise.resolve(result: ())
    }
    return promise
  }

  static func addOnStatusChangeListener(
    listener: any Callback<(ScreenCaptureStatus), Void>
  ) throws -> ListenerSubscription {
    lock.lock()
    let id = nextListenerId
    nextListenerId += 1
    listeners[id] = listener
    lock.unlock()

    return ListenerSubscription(remove: Callback_void.native {
      lock.lock()
      listeners.removeValue(forKey: id)
      lock.unlock()
    })
  }

  // MARK: - Broadcast Extension Host Receiver

  private static func startBroadcastExtensionCapture(
    extensionId: String,
    options: ScreenCaptureOptions,
    promise: Promise___NitroWebRTCScreen__ScreenCaptureStatus
  ) {
    teardownActiveSession(emitStopped: false)

    var preparedTrackId: String?

    if let appGroupId = options.appGroupId, !appGroupId.isEmpty {
      guard let containerURL = FileManager.default.containerURL(
        forSecurityApplicationGroupIdentifier: appGroupId
      ) else {
        let err = "Unable to resolve App Group container '\(appGroupId)'. Verify App Group entitlements."
        updateStatus(state: .error, trackId: nil, error: err)
        promise.reject(error: RuntimeError(err))
        return
      }

      let socketPath = buildSocketPath(containerURL: containerURL)
      let dimensions = resolveCaptureDimensions(options: options)
      var createdTrackId: String?
      let externalSource: NitroExternalVideoSource
      do {
        externalSource = try NitroWebRTCSPI.shared.createExternalVideoSource(
          width: dimensions.width,
          height: dimensions.height,
          fps: dimensions.fps,
          onStop: {
            lock.lock()
            let expectedId = createdTrackId
            lock.unlock()
            stopCaptureFromTrack(expectedTrackId: expectedId)
          }
        )
      } catch {
        let err = error.localizedDescription
        updateStatus(state: .error, trackId: nil, error: err)
        promise.reject(error: RuntimeError(err))
        return
      }

      let trackId = externalSource.trackId

      let receiver = BroadcastSocketReceiver(
        socketPath: socketPath,
        onClientConnected: {
          lock.lock()
          if activeTrackId == trackId {
            broadcastSessionObservedActive = true
          }
          lock.unlock()
        },
        onFrame: { frame in
          lock.lock()
          let isCurrent = (activeTrackId == trackId)
          if isCurrent {
            broadcastSessionObservedActive = true
          }
          let needsCapturingTransition = (currentState == .starting && isCurrent)
          lock.unlock()
          if needsCapturingTransition {
            updateStatus(state: .capturing, trackId: trackId, error: nil)
          }
          externalSource.pushFrame(frame)
        }
      )

      do {
        try receiver.start()
      } catch {
        externalSource.end()
        let err = "Failed to start broadcast socket receiver: \(error.localizedDescription)"
        updateStatus(state: .error, trackId: nil, error: err)
        promise.reject(error: RuntimeError(err))
        return
      }

      lock.lock()
      createdTrackId = trackId
      activeSource = externalSource
      activeTrackId = trackId
      broadcastReceiver = receiver
      broadcastSessionObservedActive = false
      lock.unlock()

      registerBroadcastDarwinObservers()
      preparedTrackId = trackId
    }

    DispatchQueue.main.async {
      updateStatus(state: .starting, trackId: preparedTrackId, error: nil)
      let picker = RPSystemBroadcastPickerView(frame: CGRect(x: 0, y: 0, width: 1, height: 1))
      picker.preferredExtension = extensionId
      picker.showsMicrophoneButton = false
      for subview in picker.subviews {
        if let button = subview as? UIButton {
          button.sendActions(for: .allTouchEvents)
          break
        }
      }
      promise.resolve(result: snapshotStatus())
    }
  }

  private static func registerBroadcastDarwinObservers() {
    lock.lock()
    if isObservingBroadcastNotifications {
      lock.unlock()
      return
    }
    isObservingBroadcastNotifications = true
    lock.unlock()

    let center = CFNotificationCenterGetDarwinNotifyCenter()
    let observer = Unmanaged.passUnretained(darwinObserverToken).toOpaque()

    CFNotificationCenterAddObserver(
      center,
      observer,
      { _, _, _, _, _ in
        HybridScreenCapture.handleBroadcastStartedNotification()
      },
      broadcastStartedNotification as CFString,
      nil,
      .deliverImmediately
    )

    CFNotificationCenterAddObserver(
      center,
      observer,
      { _, _, _, _, _ in
        HybridScreenCapture.handleBroadcastFinishedNotification()
      },
      broadcastFinishedNotification as CFString,
      nil,
      .deliverImmediately
    )
  }

  private static func unregisterBroadcastDarwinObservers() {
    lock.lock()
    let wasObserving = isObservingBroadcastNotifications
    isObservingBroadcastNotifications = false
    lock.unlock()

    guard wasObserving else { return }
    let center = CFNotificationCenterGetDarwinNotifyCenter()
    let observer = Unmanaged.passUnretained(darwinObserverToken).toOpaque()
    CFNotificationCenterRemoveObserver(
      center,
      observer,
      CFNotificationName(broadcastStartedNotification as CFString),
      nil
    )
    CFNotificationCenterRemoveObserver(
      center,
      observer,
      CFNotificationName(broadcastFinishedNotification as CFString),
      nil
    )
  }

  private static func handleBroadcastStartedNotification() {
    lock.lock()
    let trackId = activeTrackId
    let hasReceiver = broadcastReceiver != nil
    if hasReceiver {
      broadcastSessionObservedActive = true
    }
    lock.unlock()
    guard hasReceiver else { return }
    updateStatus(state: .capturing, trackId: trackId, error: nil)
  }

  private static func handleBroadcastFinishedNotification() {
    lock.lock()
    let shouldTeardown = (broadcastReceiver != nil && broadcastSessionObservedActive)
    lock.unlock()
    // Ignore stale Darwin "finished" notifications from a prior broadcast session if the
    // newly started session has not yet observed "started" or an active socket connection.
    guard shouldTeardown else { return }
    teardownActiveSession(emitStopped: true)
  }

  private static func stopCaptureFromTrack(expectedTrackId: String?) {
    lock.lock()
    let matchesActive = (expectedTrackId != nil && activeTrackId == expectedTrackId)
    lock.unlock()
    guard matchesActive else { return }

    teardownActiveSession(emitStopped: false)
    let recorder = RPScreenRecorder.shared()
    if recorder.isRecording {
      recorder.stopCapture { _ in
        updateStatus(state: .stopped, trackId: nil, error: nil)
      }
    } else {
      updateStatus(state: .stopped, trackId: nil, error: nil)
    }
  }

  private static func teardownActiveSession(emitStopped: Bool) {
    unregisterBroadcastDarwinObservers()

    lock.lock()
    let oldSource = activeSource
    let oldReceiver = broadcastReceiver
    broadcastReceiver = nil
    broadcastSessionObservedActive = false
    activeSource = nil
    activeTrackId = nil
    lock.unlock()

    oldReceiver?.stop()
    oldSource?.end()

    if emitStopped {
      updateStatus(state: .stopped, trackId: nil, error: nil)
    }
  }

  // MARK: - Helpers

  private static func buildSocketPath(containerURL: URL) -> String {
    // Normalize /private/var/ -> /var/ (saves 8 bytes) so the App Group socket path fits
    // within Darwin's 104-byte sockaddr_un.sun_path limit on all physical iOS devices.
    var basePath = containerURL.path
    if basePath.hasPrefix("/private/var/") {
      basePath = "/var/" + basePath.dropFirst("/private/var/".count)
    }
    return (basePath as NSString).appendingPathComponent(socketFileName)
  }

  private static func resolveCaptureDimensions(
    options: ScreenCaptureOptions
  ) -> (width: Int32, height: Int32, fps: Int32) {
    let width = Int32(max(16, Int(options.width ?? 1280)))
    let height = Int32(max(16, Int(options.height ?? 720)))
    let fps = Int32(max(1, Int(options.fps ?? 30)))
    return (width, height, fps)
  }

  private static func extractRotationDegrees(from sampleBuffer: CMSampleBuffer) -> Int32 {
    guard let raw = CMGetAttachment(
      sampleBuffer,
      key: RPVideoSampleOrientationKey as CFString,
      attachmentModeOut: nil
    ) else {
      return 0
    }
    guard let num = raw as? NSNumber,
          let orientation = CGImagePropertyOrientation(rawValue: num.uint32Value) else {
      return 0
    }
    switch orientation {
    case .up, .upMirrored: return 0
    case .right, .rightMirrored: return 90
    case .down, .downMirrored: return 180
    case .left, .leftMirrored: return 270
    }
  }

  private static func snapshotStatus() -> ScreenCaptureStatus {
    lock.lock()
    defer { lock.unlock() }
    return ScreenCaptureStatus(
      state: currentState,
      isSupported: RPScreenRecorder.shared().isAvailable,
      activeTrackId: activeTrackId,
      errorMessage: lastError
    )
  }

  private static func updateStatus(state: ScreenCaptureState, trackId: String?, error: String?) {
    lock.lock()
    currentState = state
    activeTrackId = trackId
    lastError = error
    let status = ScreenCaptureStatus(
      state: currentState,
      isSupported: RPScreenRecorder.shared().isAvailable,
      activeTrackId: activeTrackId,
      errorMessage: lastError
    )
    let activeListeners = Array(listeners.values)
    lock.unlock()

    for listener in activeListeners {
      listener.callAndForget(status)
    }
  }
}

// MARK: - App Group Unix Domain Socket Broadcast Receiver

private final class BroadcastSocketReceiver {
  private static let headerByteCount = 28
  private static let maxPayloadBytes = 64 * 1024 * 1024
  private static let maxPoolBufferCount = 6
  private static let stopControlByte: UInt8 = 0x01

  private let socketPath: String
  private let onClientConnected: (() -> Void)?
  private let onFrame: (NitroVideoFrame) -> Void
  private let queue = DispatchQueue(
    label: "com.nitroui.webrtcscreen.broadcast.receiver",
    qos: .userInteractive
  )
  private let fdLock = NSLock()
  private var listenFD: Int32 = -1
  private var clientFD: Int32 = -1
  private var isRunning = false

  private var pixelBufferPool: CVPixelBufferPool?
  private var poolWidth: Int = 0
  private var poolHeight: Int = 0
  private var poolFormat: OSType = 0
  private var payloadScratch = [UInt8]()

  init(
    socketPath: String,
    onClientConnected: (() -> Void)? = nil,
    onFrame: @escaping (NitroVideoFrame) -> Void
  ) {
    self.socketPath = socketPath
    self.onClientConnected = onClientConnected
    self.onFrame = onFrame
  }

  func start() throws {
    unlink(socketPath)

    let fd = socket(AF_UNIX, SOCK_STREAM, 0)
    guard fd >= 0 else {
      throw POSIXError(.EIO)
    }
    var noSigPipe: Int32 = 1
    setsockopt(fd, SOL_SOCKET, SO_NOSIGPIPE, &noSigPipe, socklen_t(MemoryLayout<Int32>.size))

    var addr = sockaddr_un()
    addr.sun_family = sa_family_t(AF_UNIX)
    let pathBytes = socketPath.utf8CString
    let maxLen = MemoryLayout.size(ofValue: addr.sun_path)
    guard pathBytes.count <= maxLen else {
      close(fd)
      throw NSError(
        domain: "NitroWebRTCScreen",
        code: Int(ENAMETOOLONG),
        userInfo: [
          NSLocalizedDescriptionKey:
            "App Group Unix socket path exceeds Darwin's \(maxLen)-byte sun_path limit (\(pathBytes.count) bytes): \(socketPath)"
        ]
      )
    }
    withUnsafeMutableBytes(of: &addr.sun_path) { raw in
      for i in 0..<pathBytes.count {
        raw[i] = UInt8(bitPattern: pathBytes[i])
      }
    }

    let bindRes = withUnsafePointer(to: &addr) { ptr in
      ptr.withMemoryRebound(to: sockaddr.self, capacity: 1) { sockPtr in
        Darwin.bind(fd, sockPtr, socklen_t(MemoryLayout<sockaddr_un>.size))
      }
    }
    guard bindRes == 0 else {
      close(fd)
      throw POSIXError(POSIXErrorCode(rawValue: errno) ?? .EIO)
    }

    guard Darwin.listen(fd, 2) == 0 else {
      close(fd)
      unlink(socketPath)
      throw POSIXError(POSIXErrorCode(rawValue: errno) ?? .EIO)
    }

    fdLock.lock()
    listenFD = fd
    isRunning = true
    fdLock.unlock()

    queue.async { [weak self] in
      self?.acceptLoop(listenFD: fd)
    }
  }

  func stop() {
    fdLock.lock()
    isRunning = false
    let lfd = listenFD
    listenFD = -1
    if clientFD >= 0 {
      // Send a 1-byte stop signal and shut down while holding fdLock so acceptLoop cannot
      // close clientFD concurrently, and so the Broadcast Upload Extension immediately stops
      // even when the screen is static.
      var stopSignal = Self.stopControlByte
      _ = withUnsafeBytes(of: &stopSignal) { raw -> Int in
        guard let base = raw.baseAddress else { return -1 }
        return Darwin.send(clientFD, base, 1, MSG_DONTWAIT)
      }
      shutdown(clientFD, SHUT_RDWR)
      clientFD = -1
    }
    fdLock.unlock()

    if lfd >= 0 {
      shutdown(lfd, SHUT_RDWR)
      close(lfd)
    }
    unlink(socketPath)

    queue.async { [weak self] in
      guard let self else { return }
      if let pool = self.pixelBufferPool {
        CVPixelBufferPoolFlush(pool, .excessBuffers)
      }
      self.pixelBufferPool = nil
      self.payloadScratch.removeAll(keepingCapacity: false)
    }
  }

  private func acceptLoop(listenFD: Int32) {
    while true {
      fdLock.lock()
      let running = isRunning
      fdLock.unlock()
      if !running { break }

      let accepted = Darwin.accept(listenFD, nil, nil)
      if accepted < 0 {
        if errno == EINTR { continue }
        break
      }

      var noSigPipe: Int32 = 1
      setsockopt(accepted, SOL_SOCKET, SO_NOSIGPIPE, &noSigPipe, socklen_t(MemoryLayout<Int32>.size))

      fdLock.lock()
      if !isRunning {
        fdLock.unlock()
        close(accepted)
        break
      }
      clientFD = accepted
      fdLock.unlock()

      onClientConnected?()
      readFrames(from: accepted)

      fdLock.lock()
      if clientFD == accepted {
        clientFD = -1
      }
      fdLock.unlock()
      close(accepted)
    }
  }

  private func readFrames(from fd: Int32) {
    var headerBytes = [UInt8](repeating: 0, count: Self.headerByteCount)

    while true {
      let shouldContinue = autoreleasepool { () -> Bool in
        let headerOk = headerBytes.withUnsafeMutableBytes { buf -> Bool in
          guard let base = buf.baseAddress else { return false }
          return readExact(fd, base, Self.headerByteCount)
        }
        guard headerOk else { return false }

        let width = Int(readUInt32LE(headerBytes, offset: 0))
        let height = Int(readUInt32LE(headerBytes, offset: 4))
        let pixelFormat = OSType(readUInt32LE(headerBytes, offset: 8))
        let rotationDeg = readUInt32LE(headerBytes, offset: 12)
        let timestampNs = readInt64LE(headerBytes, offset: 16)
        let byteCount = Int(readUInt32LE(headerBytes, offset: 24))

        guard width > 0, height > 0, width <= 8192, height <= 8192,
              byteCount > 0, byteCount <= Self.maxPayloadBytes else {
          return false
        }

        if payloadScratch.count < byteCount {
          payloadScratch = [UInt8](repeating: 0, count: byteCount)
        }

        let payloadOk = payloadScratch.withUnsafeMutableBytes { buf -> Bool in
          guard let base = buf.baseAddress else { return false }
          return readExact(fd, base, byteCount)
        }
        guard payloadOk else { return false }

        guard let pixelBuffer = buildPixelBuffer(
          width: width,
          height: height,
          pixelFormat: pixelFormat,
          byteCount: byteCount
        ) else {
          return true
        }

        let rotation = normalizedRotationDegrees(rotationDeg)
        let frame = NitroVideoFrame(
          pixelBuffer: pixelBuffer,
          rotation: rotation,
          timestampNs: timestampNs
        )
        onFrame(frame)
        return true
      }
      if !shouldContinue { break }
    }
  }

  private func buildPixelBuffer(
    width: Int,
    height: Int,
    pixelFormat: OSType,
    byteCount: Int
  ) -> CVPixelBuffer? {
    let isNV12 = (
      pixelFormat == kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange ||
      pixelFormat == kCVPixelFormatType_420YpCbCr8BiPlanarFullRange
    )
    let isBGRA = (pixelFormat == kCVPixelFormatType_32BGRA)
    guard isNV12 || isBGRA else { return nil }

    let targetFormat: OSType = isBGRA
      ? kCVPixelFormatType_32BGRA
      : pixelFormat

    guard let pb = dequeuePixelBuffer(width: width, height: height, format: targetFormat) else {
      return nil
    }

    CVPixelBufferLockBaseAddress(pb, [])
    defer { CVPixelBufferUnlockBaseAddress(pb, []) }

    return payloadScratch.withUnsafeBytes { rawPayload -> CVPixelBuffer? in
      guard let srcBase = rawPayload.baseAddress else { return nil }

      if isNV12 {
        let ySize = width * height
        let uvRowBytes = ((width + 1) / 2) * 2
        let uvHeight = (height + 1) / 2
        let uvSize = uvRowBytes * uvHeight
        guard byteCount >= ySize + uvSize,
              let dstY = CVPixelBufferGetBaseAddressOfPlane(pb, 0),
              let dstUV = CVPixelBufferGetBaseAddressOfPlane(pb, 1) else {
          return nil
        }

        let dstYStride = CVPixelBufferGetBytesPerRowOfPlane(pb, 0)
        if dstYStride == width {
          memcpy(dstY, srcBase, ySize)
        } else {
          for row in 0..<height {
            memcpy(dstY.advanced(by: row * dstYStride), srcBase.advanced(by: row * width), width)
          }
        }

        let srcUV = srcBase.advanced(by: ySize)
        let dstUVStride = CVPixelBufferGetBytesPerRowOfPlane(pb, 1)
        if dstUVStride == uvRowBytes {
          memcpy(dstUV, srcUV, uvSize)
        } else {
          for row in 0..<uvHeight {
            memcpy(
              dstUV.advanced(by: row * dstUVStride),
              srcUV.advanced(by: row * uvRowBytes),
              uvRowBytes
            )
          }
        }
        return pb
      } else {
        let rowBytes = width * 4
        guard byteCount >= rowBytes * height,
              let dstBase = CVPixelBufferGetBaseAddress(pb) else {
          return nil
        }
        let dstStride = CVPixelBufferGetBytesPerRow(pb)
        if dstStride == rowBytes {
          memcpy(dstBase, srcBase, rowBytes * height)
        } else {
          for row in 0..<height {
            memcpy(dstBase.advanced(by: row * dstStride), srcBase.advanced(by: row * rowBytes), rowBytes)
          }
        }
        return pb
      }
    }
  }

  private func dequeuePixelBuffer(width: Int, height: Int, format: OSType) -> CVPixelBuffer? {
    if pixelBufferPool == nil || poolWidth != width || poolHeight != height || poolFormat != format {
      if let oldPool = pixelBufferPool {
        CVPixelBufferPoolFlush(oldPool, .excessBuffers)
      }
      var createdPool: CVPixelBufferPool?
      let poolAttrs: [CFString: Any] = [
        kCVPixelBufferPoolMinimumBufferCountKey: 2,
      ]
      let bufferAttrs: [CFString: Any] = [
        kCVPixelBufferPixelFormatTypeKey: format,
        kCVPixelBufferWidthKey: width,
        kCVPixelBufferHeightKey: height,
        kCVPixelBufferIOSurfacePropertiesKey: [:] as [CFString: Any],
        kCVPixelBufferMetalCompatibilityKey: true,
      ]
      CVPixelBufferPoolCreate(
        kCFAllocatorDefault,
        poolAttrs as CFDictionary,
        bufferAttrs as CFDictionary,
        &createdPool
      )
      pixelBufferPool = createdPool
      poolWidth = width
      poolHeight = height
      poolFormat = format
    }

    guard let pool = pixelBufferPool else { return nil }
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

  private func readExact(_ fd: Int32, _ dst: UnsafeMutableRawPointer, _ length: Int) -> Bool {
    var offset = 0
    while offset < length {
      let n = Darwin.recv(fd, dst.advanced(by: offset), length - offset, 0)
      if n > 0 {
        offset += n
      } else if n < 0 && errno == EINTR {
        continue
      } else {
        return false
      }
    }
    return true
  }

  private func readUInt32LE(_ bytes: [UInt8], offset: Int) -> UInt32 {
    return UInt32(bytes[offset])
      | (UInt32(bytes[offset + 1]) << 8)
      | (UInt32(bytes[offset + 2]) << 16)
      | (UInt32(bytes[offset + 3]) << 24)
  }

  private func readInt64LE(_ bytes: [UInt8], offset: Int) -> Int64 {
    var value: UInt64 = 0
    for i in 0..<8 {
      value |= UInt64(bytes[offset + i]) << UInt64(i * 8)
    }
    return Int64(bitPattern: value)
  }

  private func normalizedRotationDegrees(_ deg: UInt32) -> Int32 {
    switch deg {
    case 90: return 90
    case 180: return 180
    case 270: return 270
    default: return 0
    }
  }
}
