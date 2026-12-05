internal import AVFoundation
internal import CoreMedia
internal import CoreVideo
internal import Foundation
internal import WebRTC

struct CameraFormatSelection {
  let format: AVCaptureDevice.Format
  let width: Int
  let height: Int
  let fps: Int
}

enum CameraCaptureHelper {
  static func findDevice(deviceId: String?, facing: CameraFacing) -> AVCaptureDevice? {
    let devices = RTCCameraVideoCapturer.captureDevices()
    if let deviceId, let exact = devices.first(where: { $0.uniqueID == deviceId }) {
      return exact
    }
    let desiredPosition: AVCaptureDevice.Position = (facing == .front) ? .front : .back
    if let match = devices.first(where: { $0.position == desiredPosition }) {
      return match
    }
    return devices.first
  }

  static func selectFormat(
    for device: AVCaptureDevice,
    targetWidth: Int,
    targetHeight: Int,
    targetFps: Int
  ) -> CameraFormatSelection? {
    let formats = RTCCameraVideoCapturer.supportedFormats(for: device)
    let desiredFps = Double(max(1, targetFps))

    var bestFormat: AVCaptureDevice.Format?
    var bestTier = Int.max
    var bestDiff = Int.max
    var bestMaxFps = 0.0
    var bestWidth = targetWidth
    var bestHeight = targetHeight

    for format in formats {
      let subType = CMFormatDescriptionGetMediaSubType(format.formatDescription)
      let isNV12 =
        subType == kCVPixelFormatType_420YpCbCr8BiPlanarFullRange ||
        subType == kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange

      let maxFps = format.videoSupportedFrameRateRanges
        .map { $0.maxFrameRate }
        .max() ?? 0.0
      let coversTargetFps = format.videoSupportedFrameRateRanges.contains {
        $0.minFrameRate <= desiredFps && $0.maxFrameRate >= desiredFps
      } || maxFps >= desiredFps

      // Prefer hardware-optimal 8-bit NV12 formats covering targetFps before falling back
      // to lower-FPS NV12 or HDR / 10-bit / non-NV12 pixel formats.
      let tier: Int
      if isNV12 && coversTargetFps {
        tier = 0
      } else if isNV12 {
        tier = 1
      } else if coversTargetFps {
        tier = 2
      } else {
        tier = 3
      }

      let dims = CMVideoFormatDescriptionGetDimensions(format.formatDescription)
      let width = Int(dims.width)
      let height = Int(dims.height)
      let diff = abs(width - targetWidth) + abs(height - targetHeight)

      let isBetter: Bool
      if tier != bestTier {
        isBetter = tier < bestTier
      } else if diff != bestDiff {
        isBetter = diff < bestDiff
      } else {
        isBetter = maxFps > bestMaxFps
      }

      if isBetter {
        bestTier = tier
        bestDiff = diff
        bestMaxFps = maxFps
        bestFormat = format
        bestWidth = width
        bestHeight = height
      }
    }

    guard let chosen = bestFormat else {
      return nil
    }

    var clampedFps = targetFps
    if let range = chosen.videoSupportedFrameRateRanges.max(by: { $0.maxFrameRate < $1.maxFrameRate }) {
      clampedFps = max(Int(range.minFrameRate), min(targetFps, Int(range.maxFrameRate)))
    }

    return CameraFormatSelection(
      format: chosen,
      width: bestWidth,
      height: bestHeight,
      fps: max(1, clampedFps)
    )
  }
}
