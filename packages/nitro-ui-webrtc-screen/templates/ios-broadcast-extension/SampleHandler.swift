import CoreMedia
import CoreVideo
import Foundation
import ReplayKit

/// Drop-in ReplayKit Broadcast Upload Extension template for system-wide iOS screen sharing
/// with `nitro-ui-webrtc-screen`.
///
/// Setup in Xcode:
/// 1. File -> New -> Target -> Broadcast Upload Extension (uncheck "Include UI Extension").
/// 2. Enable the same App Group (e.g. `group.com.yourcompany.yourapp`) on BOTH your main app
///    and this Broadcast Upload Extension target.
/// 3. Pass the extension's bundle identifier to `ScreenCapture.startCapture({ iosBroadcastExtensionBundleId })`.
/// 4. Replace `appGroupIdentifier` below with your App Group ID.
final class SampleHandler: RPBroadcastSampleHandler {
  private let appGroupIdentifier = "group.com.example.nitrouiwebrtc"
  private let socketFileName = "nitro_ui_webrtc_broadcast.sock"

  private var socketFD: Int32 = -1

  override func broadcastStarted(withSetupInfo setupInfo: [String: NSObject]?) {
    connectToHostAppSocket()
    postDarwinNotification("com.nitroui.webrtc.broadcastStarted")
  }

  override func broadcastPaused() {
    postDarwinNotification("com.nitroui.webrtc.broadcastPaused")
  }

  override func broadcastResumed() {
    postDarwinNotification("com.nitroui.webrtc.broadcastResumed")
  }

  override func broadcastFinished() {
    closeSocket()
    postDarwinNotification("com.nitroui.webrtc.broadcastFinished")
  }

  override func processSampleBuffer(
    _ sampleBuffer: CMSampleBuffer,
    with sampleBufferType: RPSampleBufferType
  ) {
    guard sampleBufferType == .video,
          socketFD >= 0,
          let pixelBuffer = CMSampleBufferGetImageBuffer(sampleBuffer) else {
      return
    }

    CVPixelBufferLockBaseAddress(pixelBuffer, .readOnly)
    defer { CVPixelBufferUnlockBaseAddress(pixelBuffer, .readOnly) }

    let width = UInt32(CVPixelBufferGetWidth(pixelBuffer))
    let height = UInt32(CVPixelBufferGetHeight(pixelBuffer))
    let timestampNs = Int64(CMTimeGetSeconds(CMSampleBufferGetPresentationTimeStamp(sampleBuffer)) * 1_000_000_000)

    // Serialize lightweight 20-byte header + NV12 Y/UV planes into the App Group Unix domain socket.
    guard CVPixelBufferGetPlaneCount(pixelBuffer) >= 2,
          let yBase = CVPixelBufferGetBaseAddressOfPlane(pixelBuffer, 0),
          let uvBase = CVPixelBufferGetBaseAddressOfPlane(pixelBuffer, 1) else {
      return
    }

    let yStride = UInt32(CVPixelBufferGetBytesPerRowOfPlane(pixelBuffer, 0))
    let uvStride = UInt32(CVPixelBufferGetBytesPerRowOfPlane(pixelBuffer, 1))
    let ySize = Int(yStride) * Int(height)
    let uvSize = Int(uvStride) * Int((height + 1) / 2)

    var header = FrameHeader(
      width: width,
      height: height,
      yStride: yStride,
      uvStride: uvStride,
      timestampNs: timestampNs
    )
    _ = withUnsafeBytes(of: &header) { sendAll(socketFD, $0.baseAddress!, $0.count) }
    _ = sendAll(socketFD, yBase, ySize)
    _ = sendAll(socketFD, uvBase, uvSize)
  }

  private struct FrameHeader {
    var width: UInt32
    var height: UInt32
    var yStride: UInt32
    var uvStride: UInt32
    var timestampNs: Int64
  }

  private func connectToHostAppSocket() {
    guard let container = FileManager.default.containerURL(
      forSecurityApplicationGroupIdentifier: appGroupIdentifier
    ) else {
      return
    }
    let path = container.appendingPathComponent(socketFileName).path
    let fd = socket(AF_UNIX, SOCK_STREAM, 0)
    guard fd >= 0 else { return }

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
    if socketFD >= 0 {
      close(socketFD)
      socketFD = -1
    }
  }

  private func sendAll(_ fd: Int32, _ ptr: UnsafeRawPointer, _ length: Int) -> Bool {
    var sent = 0
    while sent < length {
      let n = Darwin.send(fd, ptr.advanced(by: sent), length - sent, 0)
      if n <= 0 { return false }
      sent += n
    }
    return true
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
