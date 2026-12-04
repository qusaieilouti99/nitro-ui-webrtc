internal import AVFoundation
internal import CoreMedia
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
    var bestFormat: AVCaptureDevice.Format?
    var bestDiff = Int.max
    var bestWidth = targetWidth
    var bestHeight = targetHeight

    for format in formats {
      let dims = CMVideoFormatDescriptionGetDimensions(format.formatDescription)
      let width = Int(dims.width)
      let height = Int(dims.height)
      let diff = abs(width - targetWidth) + abs(height - targetHeight)
      if diff < bestDiff {
        bestDiff = diff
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
