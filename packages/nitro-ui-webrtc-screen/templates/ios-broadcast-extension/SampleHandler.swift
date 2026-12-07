import CoreAudioTypes
import CoreMedia
import CoreVideo
import Darwin
import Foundation
import ImageIO
import ReplayKit

/// Drop-in ReplayKit Broadcast Upload Extension template for system-wide iOS screen sharing
/// (video + system/app audio) with `nitro-ui-webrtc-screen`.
///
/// Setup in Xcode:
/// 1. File -> New -> Target -> Broadcast Upload Extension (uncheck "Include UI Extension").
/// 2. Enable the same App Group (e.g. `group.com.yourcompany.yourapp`) on BOTH your main app
///    and this Broadcast Upload Extension target.
/// 3. Pass both identifiers to `ScreenCapture.startCapture({ appGroupId, broadcastExtensionBundleId, captureAudio: true })`.
/// 4. Replace `appGroupIdentifier` below with your App Group ID.
final class SampleHandler: RPBroadcastSampleHandler {
  private let appGroupIdentifier = "group.com.example.nitrouiwebrtc"
  private let socketFileName = "nw.sock"

  private static let headerByteCount = 28
  private static let audioPacketFormat: UInt32 = 0x50434D31 // 'PCM1'
  private static let pcmFlagIsFloat32: UInt32 = 1 << 0
  private static let maxAudioPayloadBytes = 256 * 1024
  private static let maxAudioChannels = 8
  private static let maxConnectAttempts = 10
  private static let connectRetryIntervalUsecs: useconds_t = 150_000
  private static let stopControlByte: UInt8 = 0x01

  private enum SendResult {
    case success
    case timedOut
    case brokenPipe
  }

  private let controlQueue = DispatchQueue(
    label: "com.nitroui.webrtcscreen.broadcast.control",
    qos: .userInitiated
  )
  private var socketFD: Int32 = -1
  private var readSource: DispatchSourceRead?
  private var isFinished = false
  private var isReconnecting = false
  // Non-blocking drop-if-busy gate so ReplayKit never queues frames and hits the 50 MB jetsam limit.
  private let sendLock = NSLock()
  private var frameBuffer = [UInt8]()
  private var audioBuffer = [UInt8]()

  override func broadcastStarted(withSetupInfo setupInfo: [String: NSObject]?) {
    sendLock.lock()
    isFinished = false
    isReconnecting = false
    sendLock.unlock()

    do {
      try connectToHostAppSocket()
      postDarwinNotification("com.nitroui.webrtc.broadcast.started")
    } catch {
      sendLock.lock()
      let shouldFinish = !isFinished
      isFinished = true
      sendLock.unlock()
      if shouldFinish {
        finishBroadcastWithError(error)
      }
    }
  }

  override func broadcastPaused() {
    postDarwinNotification("com.nitroui.webrtc.broadcast.paused")
  }

  override func broadcastResumed() {
    postDarwinNotification("com.nitroui.webrtc.broadcast.resumed")
  }

  override func broadcastFinished() {
    sendLock.lock()
    isFinished = true
    closeSocketLocked()
    frameBuffer.removeAll(keepingCapacity: false)
    audioBuffer.removeAll(keepingCapacity: false)
    sendLock.unlock()
    postDarwinNotification("com.nitroui.webrtc.broadcast.finished")
  }

  override func processSampleBuffer(
    _ sampleBuffer: CMSampleBuffer,
    with sampleBufferType: RPSampleBufferType
  ) {
    switch sampleBufferType {
    case .video:
      guard let pixelBuffer = CMSampleBufferGetImageBuffer(sampleBuffer) else {
        return
      }
      let hostDisconnected = transmitVideoFrame(pixelBuffer: pixelBuffer, sampleBuffer: sampleBuffer)
      if hostDisconnected {
        notifyBroadcastStoppedByHost()
      }

    case .audioApp:
      let hostDisconnected = transmitAudioSampleBuffer(sampleBuffer)
      if hostDisconnected {
        notifyBroadcastStoppedByHost()
      }

    default:
      break
    }
  }

  private func transmitVideoFrame(
    pixelBuffer: CVPixelBuffer,
    sampleBuffer: CMSampleBuffer
  ) -> Bool {
    // Drop frame immediately if a previous packet is still being transmitted over IPC.
    guard sendLock.try() else { return false }
    defer { sendLock.unlock() }

    if socketFD < 0 {
      if !isFinished {
        scheduleReconnectLocked()
      }
      return false
    }

    CVPixelBufferLockBaseAddress(pixelBuffer, .readOnly)
    defer { CVPixelBufferUnlockBaseAddress(pixelBuffer, .readOnly) }

    let width = CVPixelBufferGetWidth(pixelBuffer)
    let height = CVPixelBufferGetHeight(pixelBuffer)
    guard width > 0, height > 0 else { return false }

    let pixelFormat = CVPixelBufferGetPixelFormatType(pixelBuffer)
    let rotation = extractRotationDegrees(from: sampleBuffer)
    let timestampSec = CMTimeGetSeconds(CMSampleBufferGetPresentationTimeStamp(sampleBuffer))
    let timestampNs = timestampSec.isFinite ? Int64(timestampSec * 1_000_000_000) : 0

    let isNV12 = (
      pixelFormat == kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange ||
      pixelFormat == kCVPixelFormatType_420YpCbCr8BiPlanarFullRange
    )
    let isBGRA = (pixelFormat == kCVPixelFormatType_32BGRA)
    guard isNV12 || isBGRA else { return false }

    let payloadByteCount: Int
    if isNV12 {
      let ySize = width * height
      let uvRowBytes = ((width + 1) / 2) * 2
      let uvHeight = (height + 1) / 2
      payloadByteCount = ySize + (uvRowBytes * uvHeight)
    } else {
      payloadByteCount = width * 4 * height
    }

    let totalBytes = Self.headerByteCount + payloadByteCount
    if frameBuffer.count < totalBytes {
      frameBuffer = [UInt8](repeating: 0, count: totalBytes)
    }

    // Serialize exact 28-byte packed little-endian wire header:
    // [0..3] width, [4..7] height, [8..11] pixelFormat, [12..15] rotation,
    // [16..23] timestampNs, [24..27] byteCount.
    writeUInt32LE(&frameBuffer, offset: 0, value: UInt32(width))
    writeUInt32LE(&frameBuffer, offset: 4, value: UInt32(height))
    writeUInt32LE(&frameBuffer, offset: 8, value: UInt32(pixelFormat))
    writeUInt32LE(&frameBuffer, offset: 12, value: rotation)
    writeInt64LE(&frameBuffer, offset: 16, value: timestampNs)
    writeUInt32LE(&frameBuffer, offset: 24, value: UInt32(payloadByteCount))

    let packedOk = frameBuffer.withUnsafeMutableBytes { dstRaw -> Bool in
      guard let dstBase = dstRaw.baseAddress else { return false }
      let payloadDst = dstBase.advanced(by: Self.headerByteCount)

      if isNV12 {
        guard CVPixelBufferGetPlaneCount(pixelBuffer) >= 2,
              let yBase = CVPixelBufferGetBaseAddressOfPlane(pixelBuffer, 0),
              let uvBase = CVPixelBufferGetBaseAddressOfPlane(pixelBuffer, 1) else {
          return false
        }
        let yStride = CVPixelBufferGetBytesPerRowOfPlane(pixelBuffer, 0)
        let uvStride = CVPixelBufferGetBytesPerRowOfPlane(pixelBuffer, 1)
        let ySize = width * height
        if yStride == width {
          memcpy(payloadDst, yBase, ySize)
        } else {
          for row in 0..<height {
            memcpy(payloadDst.advanced(by: row * width), yBase.advanced(by: row * yStride), width)
          }
        }

        let uvRowBytes = ((width + 1) / 2) * 2
        let uvHeight = (height + 1) / 2
        let uvDst = payloadDst.advanced(by: ySize)
        if uvStride == uvRowBytes {
          memcpy(uvDst, uvBase, uvRowBytes * uvHeight)
        } else {
          for row in 0..<uvHeight {
            memcpy(uvDst.advanced(by: row * uvRowBytes), uvBase.advanced(by: row * uvStride), uvRowBytes)
          }
        }
        return true
      } else {
        guard let bgraBase = CVPixelBufferGetBaseAddress(pixelBuffer) else { return false }
        let stride = CVPixelBufferGetBytesPerRow(pixelBuffer)
        let rowBytes = width * 4
        if stride == rowBytes {
          memcpy(payloadDst, bgraBase, rowBytes * height)
        } else {
          for row in 0..<height {
            memcpy(payloadDst.advanced(by: row * rowBytes), bgraBase.advanced(by: row * stride), rowBytes)
          }
        }
        return true
      }
    }

    guard packedOk else { return false }

    let sendResult = frameBuffer.withUnsafeBytes { raw -> SendResult in
      guard let base = raw.baseAddress else { return .brokenPipe }
      return sendAll(socketFD, base, totalBytes)
    }
    return handleSendResultLocked(sendResult)
  }

  /// Normalizes ReplayKit `.audioApp` LPCM to little-endian interleaved Int16 or Float32 and
  /// transmits it over the shared App Group socket using the backward-compatible `'PCM1'`
  /// 28-byte header without ever blocking ReplayKit indefinitely or exceeding the 50 MB limit.
  private func transmitAudioSampleBuffer(_ sampleBuffer: CMSampleBuffer) -> Bool {
    // Wait up to 15 ms if a video frame is mid-send so tiny ~2 KB audio packets do not drop
    // into 23 ms audio holes, while staying bounded if the host socket stalls.
    guard sendLock.lock(before: Date(timeIntervalSinceNow: 0.015)) else { return false }
    defer { sendLock.unlock() }

    if socketFD < 0 {
      if !isFinished {
        scheduleReconnectLocked()
      }
      return false
    }

    guard let formatDesc = CMSampleBufferGetFormatDescription(sampleBuffer),
          let asbdPtr = CMAudioFormatDescriptionGetStreamBasicDescription(formatDesc) else {
      return false
    }
    let asbd = asbdPtr.pointee
    guard asbd.mFormatID == kAudioFormatLinearPCM,
          asbd.mSampleRate.isFinite,
          asbd.mSampleRate >= 8000,
          asbd.mSampleRate <= 192000,
          asbd.mChannelsPerFrame >= 1,
          asbd.mChannelsPerFrame <= UInt32(Self.maxAudioChannels) else {
      return false
    }

    let numFrames = CMSampleBufferGetNumSamples(sampleBuffer)
    guard numFrames > 0 else { return false }

    let flags = asbd.mFormatFlags
    let isFloat = (flags & kAudioFormatFlagIsFloat) != 0
    let isSignedInt = (flags & kAudioFormatFlagIsSignedInteger) != 0
    let isBigEndian = (flags & kAudioFormatFlagIsBigEndian) != 0
    let isNonInterleaved = (flags & kAudioFormatFlagIsNonInterleaved) != 0
    let bitsPerChannel = asbd.mBitsPerChannel

    guard (isFloat && bitsPerChannel == 32) || (isSignedInt && bitsPerChannel == 16) else {
      return false
    }

    var neededSize = 0
    let sizeStatus = CMSampleBufferGetAudioBufferListWithRetainedBlockBuffer(
      sampleBuffer,
      bufferListSizeNeededOut: &neededSize,
      bufferListOut: nil,
      bufferListSize: 0,
      blockBufferAllocator: nil,
      blockBufferMemoryAllocator: nil,
      flags: kCMSampleBufferFlag_AudioBufferList_Assure16ByteAlignment,
      blockBufferOut: nil
    )
    guard sizeStatus == noErr, neededSize >= MemoryLayout<AudioBufferList>.size else {
      return false
    }

    let sampleRateHz = UInt32(asbd.mSampleRate.rounded())
    let sampleByteSize = isFloat ? 4 : 2
    let timestampSec = CMTimeGetSeconds(CMSampleBufferGetPresentationTimeStamp(sampleBuffer))
    let timestampNs = timestampSec.isFinite ? Int64(timestampSec * 1_000_000_000) : 0

    var totalBytesToSend = 0
    var blockBuffer: CMBlockBuffer?
    withUnsafeTemporaryAllocation(
      byteCount: neededSize,
      alignment: MemoryLayout<AudioBufferList>.alignment
    ) { rawBuf in
      guard let base = rawBuf.baseAddress else { return }
      let ablPtr = base.assumingMemoryBound(to: AudioBufferList.self)
      let status = CMSampleBufferGetAudioBufferListWithRetainedBlockBuffer(
        sampleBuffer,
        bufferListSizeNeededOut: nil,
        bufferListOut: ablPtr,
        bufferListSize: neededSize,
        blockBufferAllocator: kCFAllocatorDefault,
        blockBufferMemoryAllocator: kCFAllocatorDefault,
        flags: kCMSampleBufferFlag_AudioBufferList_Assure16ByteAlignment,
        blockBufferOut: &blockBuffer
      )
      guard status == noErr else { return }

      withExtendedLifetime(blockBuffer) {
        let buffers = UnsafeMutableAudioBufferListPointer(ablPtr)
        guard !buffers.isEmpty else { return }

        let chCount: Int
        let actualFrames: Int
        if isNonInterleaved {
          chCount = min(Int(asbd.mChannelsPerFrame), min(buffers.count, Self.maxAudioChannels))
          guard chCount > 0 else { return }
          var frames = Int(numFrames)
          for c in 0..<chCount {
            guard buffers[c].mData != nil else { return }
            frames = min(frames, Int(buffers[c].mDataByteSize) / sampleByteSize)
          }
          actualFrames = frames
        } else {
          chCount = Int(asbd.mChannelsPerFrame)
          guard let data = buffers[0].mData, buffers[0].mDataByteSize > 0 else { return }
          _ = data
          actualFrames = min(Int(numFrames), Int(buffers[0].mDataByteSize) / (chCount * sampleByteSize))
        }

        let payloadByteCount = actualFrames * chCount * sampleByteSize
        guard actualFrames > 0, payloadByteCount > 0, payloadByteCount <= Self.maxAudioPayloadBytes else {
          return
        }

        let totalBytes = Self.headerByteCount + payloadByteCount
        if audioBuffer.count < totalBytes {
          audioBuffer = [UInt8](repeating: 0, count: totalBytes)
        }

        // 'PCM1' 28-byte header:
        // [0..3] sampleRateHz, [4..7] numChannels, [8..11] 'PCM1' (0x50434D31),
        // [12..15] pcmFlags (bit 0 = isFloat32, normalized LE interleaved),
        // [16..23] timestampNs, [24..27] byteCount.
        let outPcmFlags: UInt32 = isFloat ? Self.pcmFlagIsFloat32 : 0
        writeUInt32LE(&audioBuffer, offset: 0, value: sampleRateHz)
        writeUInt32LE(&audioBuffer, offset: 4, value: UInt32(chCount))
        writeUInt32LE(&audioBuffer, offset: 8, value: Self.audioPacketFormat)
        writeUInt32LE(&audioBuffer, offset: 12, value: outPcmFlags)
        writeInt64LE(&audioBuffer, offset: 16, value: timestampNs)
        writeUInt32LE(&audioBuffer, offset: 24, value: UInt32(payloadByteCount))

        audioBuffer.withUnsafeMutableBytes { dstRaw in
          guard let dstBase = dstRaw.baseAddress else { return }
          let dst = dstBase.advanced(by: Self.headerByteCount).assumingMemoryBound(to: UInt8.self)

          if !isNonInterleaved {
            let src = buffers[0].mData!.assumingMemoryBound(to: UInt8.self)
            if !isBigEndian {
              memcpy(dst, src, payloadByteCount)
            } else if sampleByteSize == 2 {
              let sampleCount = actualFrames * chCount
              for i in 0..<sampleCount {
                let off = i * 2
                dst[off] = src[off + 1]
                dst[off + 1] = src[off]
              }
            } else {
              let sampleCount = actualFrames * chCount
              for i in 0..<sampleCount {
                let off = i * 4
                dst[off] = src[off + 3]
                dst[off + 1] = src[off + 2]
                dst[off + 2] = src[off + 1]
                dst[off + 3] = src[off]
              }
            }
          } else {
            for f in 0..<actualFrames {
              for c in 0..<chCount {
                let src = buffers[c].mData!.assumingMemoryBound(to: UInt8.self)
                let srcOff = f * sampleByteSize
                let dstOff = (f * chCount + c) * sampleByteSize
                if !isBigEndian {
                  for b in 0..<sampleByteSize {
                    dst[dstOff + b] = src[srcOff + b]
                  }
                } else {
                  for b in 0..<sampleByteSize {
                    dst[dstOff + b] = src[srcOff + (sampleByteSize - 1 - b)]
                  }
                }
              }
            }
          }
        }
        totalBytesToSend = totalBytes
      }
    }

    guard totalBytesToSend > 0 else { return false }

    let sendResult = audioBuffer.withUnsafeBytes { raw -> SendResult in
      guard let base = raw.baseAddress else { return .brokenPipe }
      return sendAll(socketFD, base, totalBytesToSend)
    }
    return handleSendResultLocked(sendResult)
  }

  private func handleSendResultLocked(_ sendResult: SendResult) -> Bool {
    switch sendResult {
    case .success:
      return false

    case .timedOut:
      // Transient 100ms SO_SNDTIMEO stall (EAGAIN/EWOULDBLOCK): drop this packet and close/reconnect
      // the stream socket so partial bytes never desync the receiver, WITHOUT terminating
      // the ReplayKit broadcast.
      closeSocketLocked()
      scheduleReconnectLocked()
      return false

    case .brokenPipe:
      // Only finish the broadcast if the host sent the explicit 0x01 stop byte or closed cleanly (EOF).
      var controlByte: UInt8 = 0
      let r = Darwin.recv(socketFD, &controlByte, 1, MSG_DONTWAIT)
      let isExplicitHostStopOrEOF = (r == 0) || (r == 1 && controlByte == Self.stopControlByte)
      closeSocketLocked()
      if isExplicitHostStopOrEOF {
        if !isFinished {
          isFinished = true
          return true
        }
      } else {
        scheduleReconnectLocked()
      }
      return false
    }
  }

  private func extractRotationDegrees(from sampleBuffer: CMSampleBuffer) -> UInt32 {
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

  private func buildSocketPath(containerURL: URL) -> String {
    // Normalize /private/var/ -> /var/ (saves 8 bytes) so the App Group socket path fits
    // within Darwin's 104-byte sockaddr_un.sun_path limit on all physical iOS devices.
    var basePath = containerURL.path
    if basePath.hasPrefix("/private/var/") {
      basePath = "/var/" + basePath.dropFirst("/private/var/".count)
    }
    return (basePath as NSString).appendingPathComponent(socketFileName)
  }

  private func connectToHostAppSocket() throws {
    guard let container = FileManager.default.containerURL(
      forSecurityApplicationGroupIdentifier: appGroupIdentifier
    ) else {
      throw NSError(
        domain: "NitroWebRTCScreen",
        code: Int(ENOENT),
        userInfo: [
          NSLocalizedDescriptionKey:
            "Unable to resolve App Group container '\(appGroupIdentifier)'. Verify App Group entitlements."
        ]
      )
    }

    let path = buildSocketPath(containerURL: container)
    var addr = sockaddr_un()
    addr.sun_family = sa_family_t(AF_UNIX)
    let pathBytes = path.utf8CString
    let maxLen = MemoryLayout.size(ofValue: addr.sun_path)
    guard pathBytes.count <= maxLen else {
      throw NSError(
        domain: "NitroWebRTCScreen",
        code: Int(ENAMETOOLONG),
        userInfo: [
          NSLocalizedDescriptionKey:
            "App Group Unix socket path exceeds Darwin's \(maxLen)-byte sun_path limit (\(pathBytes.count) bytes): \(path)"
        ]
      )
    }
    withUnsafeMutableBytes(of: &addr.sun_path) { raw in
      for i in 0..<pathBytes.count {
        raw[i] = UInt8(bitPattern: pathBytes[i])
      }
    }

    var lastErrno: Int32 = ECONNREFUSED
    for attempt in 0..<Self.maxConnectAttempts {
      sendLock.lock()
      let alreadyFinished = isFinished
      sendLock.unlock()
      if alreadyFinished { return }

      let fd = socket(AF_UNIX, SOCK_STREAM, 0)
      guard fd >= 0 else {
        throw NSError(
          domain: "NitroWebRTCScreen",
          code: Int(errno),
          userInfo: [NSLocalizedDescriptionKey: "Failed to create broadcast IPC socket."]
        )
      }

      // Prevent SIGPIPE from killing the Broadcast Upload Extension if the host disconnects.
      var noSigPipe: Int32 = 1
      setsockopt(fd, SOL_SOCKET, SO_NOSIGPIPE, &noSigPipe, socklen_t(MemoryLayout<Int32>.size))

      // Bound socket send wait so a stalled host never backs up ReplayKit buffers.
      var timeout = timeval(tv_sec: 0, tv_usec: 100_000)
      setsockopt(fd, SOL_SOCKET, SO_SNDTIMEO, &timeout, socklen_t(MemoryLayout<timeval>.size))

      let res = withUnsafePointer(to: &addr) { ptr in
        ptr.withMemoryRebound(to: sockaddr.self, capacity: 1) { sockPtr in
          Darwin.connect(fd, sockPtr, socklen_t(MemoryLayout<sockaddr_un>.size))
        }
      }
      if res == 0 {
        sendLock.lock()
        if isFinished {
          sendLock.unlock()
          Darwin.close(fd)
          return
        }
        attachSocketLocked(fd)
        sendLock.unlock()
        return
      }

      lastErrno = errno
      Darwin.close(fd)

      if attempt + 1 < Self.maxConnectAttempts &&
         (lastErrno == ENOENT || lastErrno == ECONNREFUSED || lastErrno == EAGAIN || lastErrno == EINTR) {
        usleep(Self.connectRetryIntervalUsecs)
        continue
      }
      break
    }

    throw NSError(
      domain: "NitroWebRTCScreen",
      code: Int(lastErrno),
      userInfo: [
        NSLocalizedDescriptionKey:
          "Could not connect to host app screen capture receiver (errno \(lastErrno))."
      ]
    )
  }

  private func attachSocketLocked(_ fd: Int32) {
    closeSocketLocked()
    socketFD = fd

    let source = DispatchSource.makeReadSource(fileDescriptor: fd, queue: controlQueue)
    source.setEventHandler { [weak self] in
      self?.handleHostControlEvent(fd: fd)
    }
    source.setCancelHandler { [weak self] in
      if let self {
        self.sendLock.lock()
        Darwin.close(fd)
        self.sendLock.unlock()
      } else {
        Darwin.close(fd)
      }
    }
    readSource = source
    source.resume()
  }

  private func scheduleReconnectLocked() {
    guard !isFinished, !isReconnecting else { return }
    isReconnecting = true
    controlQueue.async { [weak self] in
      self?.reconnectToHostSocket()
    }
  }

  private func reconnectToHostSocket() {
    defer {
      sendLock.lock()
      isReconnecting = false
      sendLock.unlock()
    }
    do {
      try connectToHostAppSocket()
    } catch {
      // Keep the broadcast alive on transient reconnect failure; subsequent frames will retry.
    }
  }

  private func handleHostControlEvent(fd: Int32) {
    var byte: UInt8 = 0
    let n = Darwin.recv(fd, &byte, 1, MSG_DONTWAIT)
    if n < 0 && (errno == EAGAIN || errno == EWOULDBLOCK || errno == EINTR) {
      return
    }

    let isExplicitHostStopOrEOF = (n == 0) || (n == 1 && byte == Self.stopControlByte)
    if !isExplicitHostStopOrEOF {
      if n < 0 {
        sendLock.lock()
        if socketFD == fd {
          closeSocketLocked()
          scheduleReconnectLocked()
        }
        sendLock.unlock()
      }
      return
    }

    var shouldFinishBroadcast = false
    sendLock.lock()
    // Ignore stale events from a socket we already closed during timeout reconnect.
    if socketFD == fd {
      closeSocketLocked()
      if !isFinished {
        isFinished = true
        shouldFinishBroadcast = true
      }
    }
    sendLock.unlock()

    if shouldFinishBroadcast {
      notifyBroadcastStoppedByHost()
    }
  }

  private func notifyBroadcastStoppedByHost() {
    finishBroadcastWithError(
      NSError(
        domain: "NitroWebRTCScreen",
        code: 0,
        userInfo: [NSLocalizedDescriptionKey: "Screen sharing stopped by app."]
      )
    )
  }

  private func closeSocketLocked() {
    let fd = socketFD
    socketFD = -1
    let source = readSource
    readSource = nil

    if fd >= 0 {
      shutdown(fd, SHUT_RDWR)
      if let source {
        source.cancel()
      } else {
        Darwin.close(fd)
      }
    } else {
      source?.cancel()
    }
  }

  private func sendAll(_ fd: Int32, _ ptr: UnsafeRawPointer, _ length: Int) -> SendResult {
    var sent = 0
    while sent < length {
      let n = Darwin.send(fd, ptr.advanced(by: sent), length - sent, 0)
      if n > 0 {
        sent += n
      } else if n < 0 && errno == EINTR {
        continue
      } else if n < 0 && (errno == EAGAIN || errno == EWOULDBLOCK) {
        return .timedOut
      } else {
        return .brokenPipe
      }
    }
    return .success
  }

  private func writeUInt32LE(_ bytes: inout [UInt8], offset: Int, value: UInt32) {
    bytes[offset] = UInt8(value & 0xFF)
    bytes[offset + 1] = UInt8((value >> 8) & 0xFF)
    bytes[offset + 2] = UInt8((value >> 16) & 0xFF)
    bytes[offset + 3] = UInt8((value >> 24) & 0xFF)
  }

  private func writeInt64LE(_ bytes: inout [UInt8], offset: Int, value: Int64) {
    let bits = UInt64(bitPattern: value)
    for i in 0..<8 {
      bytes[offset + i] = UInt8((bits >> UInt64(i * 8)) & 0xFF)
    }
  }

  private func postDarwinNotification(_ name: String) {
    let center = CFNotificationCenterGetDarwinNotifyCenter()
    CFNotificationCenterPostNotification(
      center,
      CFNotificationName(name as CFString),
      nil,
      nil,
      true
    )
  }
}
