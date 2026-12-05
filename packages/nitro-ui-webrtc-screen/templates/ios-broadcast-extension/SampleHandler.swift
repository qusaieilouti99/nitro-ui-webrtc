import CoreMedia
import CoreVideo
import Darwin
import Foundation
import ImageIO
import ReplayKit

/// Drop-in ReplayKit Broadcast Upload Extension template for system-wide iOS screen sharing
/// with `nitro-ui-webrtc-screen`.
///
/// Setup in Xcode:
/// 1. File -> New -> Target -> Broadcast Upload Extension (uncheck "Include UI Extension").
/// 2. Enable the same App Group (e.g. `group.com.yourcompany.yourapp`) on BOTH your main app
///    and this Broadcast Upload Extension target.
/// 3. Pass both identifiers to `ScreenCapture.startCapture({ appGroupId, broadcastExtensionBundleId })`.
/// 4. Replace `appGroupIdentifier` below with your App Group ID.
final class SampleHandler: RPBroadcastSampleHandler {
  private let appGroupIdentifier = "group.com.example.nitrouiwebrtc"
  private let socketFileName = "nitro-webrtc-screen.sock"

  private static let headerByteCount = 28

  private var socketFD: Int32 = -1
  // Non-blocking drop-if-busy gate so ReplayKit never queues frames and hits the 50 MB jetsam limit.
  private let sendLock = NSLock()
  private var frameBuffer = [UInt8]()

  override func broadcastStarted(withSetupInfo setupInfo: [String: NSObject]?) {
    connectToHostAppSocket()
    postDarwinNotification("com.nitroui.webrtc.broadcast.started")
  }

  override func broadcastPaused() {
    postDarwinNotification("com.nitroui.webrtc.broadcast.paused")
  }

  override func broadcastResumed() {
    postDarwinNotification("com.nitroui.webrtc.broadcast.resumed")
  }

  override func broadcastFinished() {
    closeSocket()
    postDarwinNotification("com.nitroui.webrtc.broadcast.finished")
  }

  override func processSampleBuffer(
    _ sampleBuffer: CMSampleBuffer,
    with sampleBufferType: RPSampleBufferType
  ) {
    guard sampleBufferType == .video,
          let pixelBuffer = CMSampleBufferGetImageBuffer(sampleBuffer) else {
      return
    }

    // Drop frame immediately if a previous frame is still being transmitted over IPC.
    guard sendLock.try() else { return }
    defer { sendLock.unlock() }

    guard socketFD >= 0 else { return }

    CVPixelBufferLockBaseAddress(pixelBuffer, .readOnly)
    defer { CVPixelBufferUnlockBaseAddress(pixelBuffer, .readOnly) }

    let width = CVPixelBufferGetWidth(pixelBuffer)
    let height = CVPixelBufferGetHeight(pixelBuffer)
    guard width > 0, height > 0 else { return }

    let pixelFormat = CVPixelBufferGetPixelFormatType(pixelBuffer)
    let rotation = extractRotationDegrees(from: sampleBuffer)
    let timestampSec = CMTimeGetSeconds(CMSampleBufferGetPresentationTimeStamp(sampleBuffer))
    let timestampNs = timestampSec.isFinite ? Int64(timestampSec * 1_000_000_000) : 0

    let isNV12 = (
      pixelFormat == kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange ||
      pixelFormat == kCVPixelFormatType_420YpCbCr8BiPlanarFullRange
    )
    let isBGRA = (pixelFormat == kCVPixelFormatType_32BGRA)
    guard isNV12 || isBGRA else { return }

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

    guard packedOk else { return }

    let sent = frameBuffer.withUnsafeBytes { raw -> Bool in
      guard let base = raw.baseAddress else { return false }
      return sendAll(socketFD, base, totalBytes)
    }
    if !sent {
      closeSocketLocked()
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

  private func connectToHostAppSocket() {
    sendLock.lock()
    defer { sendLock.unlock() }

    guard let container = FileManager.default.containerURL(
      forSecurityApplicationGroupIdentifier: appGroupIdentifier
    ) else {
      return
    }
    let path = container.appendingPathComponent(socketFileName).path
    let fd = socket(AF_UNIX, SOCK_STREAM, 0)
    guard fd >= 0 else { return }

    // Prevent SIGPIPE from killing the Broadcast Upload Extension if the host disconnects.
    var noSigPipe: Int32 = 1
    setsockopt(fd, SOL_SOCKET, SO_NOSIGPIPE, &noSigPipe, socklen_t(MemoryLayout<Int32>.size))

    // Bound socket send wait so a stalled host never backs up ReplayKit buffers.
    var timeout = timeval(tv_sec: 0, tv_usec: 100_000)
    setsockopt(fd, SOL_SOCKET, SO_SNDTIMEO, &timeout, socklen_t(MemoryLayout<timeval>.size))

    var addr = sockaddr_un()
    addr.sun_family = sa_family_t(AF_UNIX)
    let pathBytes = path.utf8CString
    let maxLen = MemoryLayout.size(ofValue: addr.sun_path)
    guard pathBytes.count <= maxLen else {
      close(fd)
      return
    }
    withUnsafeMutableBytes(of: &addr.sun_path) { raw in
      for i in 0..<pathBytes.count {
        raw[i] = UInt8(bitPattern: pathBytes[i])
      }
    }

    let res = withUnsafePointer(to: &addr) { ptr in
      ptr.withMemoryRebound(to: sockaddr.self, capacity: 1) { sockPtr in
        connect(fd, sockPtr, socklen_t(MemoryLayout<sockaddr_un>.size))
      }
    }
    if res == 0 {
      socketFD = fd
    } else {
      close(fd)
    }
  }

  private func closeSocket() {
    sendLock.lock()
    closeSocketLocked()
    frameBuffer.removeAll(keepingCapacity: false)
    sendLock.unlock()
  }

  private func closeSocketLocked() {
    if socketFD >= 0 {
      shutdown(socketFD, SHUT_RDWR)
      close(socketFD)
      socketFD = -1
    }
  }

  private func sendAll(_ fd: Int32, _ ptr: UnsafeRawPointer, _ length: Int) -> Bool {
    var sent = 0
    while sent < length {
      let n = Darwin.send(fd, ptr.advanced(by: sent), length - sent, 0)
      if n > 0 {
        sent += n
      } else if n < 0 && errno == EINTR {
        continue
      } else {
        return false
      }
    }
    return true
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
