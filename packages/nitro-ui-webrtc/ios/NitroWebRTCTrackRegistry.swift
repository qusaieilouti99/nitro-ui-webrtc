internal import Foundation
internal import WebRTC

/// Process-wide ObjC-discoverable weak registry bridging live Chromium `RTCVideoTrack`
/// instances and pluggable GPU video frame processors across NitroUI WebRTC packages
/// without coupling Swift-C++ headers.
@objc(NitroWebRTCTrackRegistry)
final class NitroWebRTCTrackRegistry: NSObject {
  typealias FrameProcessorBlock = @convention(block) (RTCVideoFrame) -> RTCVideoFrame

  private static let lock = NSLock()
  private static let tracks = NSMapTable<NSString, RTCVideoTrack>.strongToWeakObjects()
  private static var registrationCounts: [String: Int] = [:]
  private static var processors: [String: FrameProcessorBlock] = [:]
  private static var audioProcessors: [String: AudioProcessorBlock] = [:]

  typealias AudioProcessorBlock = @convention(block) (
    UnsafeMutablePointer<Int16>, Int32, Int32, Int32
  ) -> Void

  static func register(_ track: RTCVideoTrack) {
    lock.lock()
    let id = track.trackId
    tracks.setObject(track, forKey: id as NSString)
    registrationCounts[id, default: 0] += 1
    lock.unlock()
  }

  static func unregister(trackId: String) {
    lock.lock()
    let remaining = (registrationCounts[trackId] ?? 1) - 1
    if remaining <= 0 {
      registrationCounts.removeValue(forKey: trackId)
      tracks.removeObject(forKey: trackId as NSString)
      processors.removeValue(forKey: trackId)
    } else {
      registrationCounts[trackId] = remaining
    }
    lock.unlock()
  }

  @objc(registerTrack:)
  static func registerTrackObjC(_ track: AnyObject) {
    if let videoTrack = track as? RTCVideoTrack {
      register(videoTrack)
    }
  }

  @objc(unregisterTrackId:)
  static func unregisterTrackIdObjC(_ trackId: String) {
    unregister(trackId: trackId)
  }

  @objc(trackForId:)
  static func track(forId trackId: String) -> AnyObject? {
    lock.lock()
    defer { lock.unlock() }
    return tracks.object(forKey: trackId as NSString)
  }

  @objc(setFrameProcessorForTrackId:block:)
  static func setFrameProcessor(forTrackId trackId: String, block: AnyObject?) {
    lock.lock()
    if let block {
      processors[trackId] = unsafeBitCast(block, to: FrameProcessorBlock.self)
    } else {
      processors.removeValue(forKey: trackId)
    }
    lock.unlock()
  }

  static func processFrame(_ frame: RTCVideoFrame, trackId: String) -> RTCVideoFrame {
    lock.lock()
    let processor = processors[trackId] ?? processors["*"]
    lock.unlock()
    if let processor {
      return processor(frame)
    }
    return frame
  }

  @objc(setAudioProcessorForTrackId:block:)
  static func setAudioProcessor(forTrackId trackId: String, block: AnyObject?) {
    lock.lock()
    if let block {
      audioProcessors[trackId] = unsafeBitCast(block, to: AudioProcessorBlock.self)
    } else {
      audioProcessors.removeValue(forKey: trackId)
    }
    lock.unlock()
  }

  static func processAudioSamples(
    _ samples: UnsafeMutablePointer<Int16>,
    frameCount: Int32,
    sampleRate: Int32,
    channels: Int32,
    trackId: String
  ) {
    lock.lock()
    let proc = audioProcessors[trackId] ?? audioProcessors["*"]
    lock.unlock()
    proc?(samples, frameCount, sampleRate, channels)
  }

  @objc(adjustVideoViews:)
  static func adjustVideoViews(_ delta: Int) {
    WebRTCEngine.shared.adjustVideoViews(delta)
  }
}

/// Zero-overhead capturer delegate proxy that invokes any registered native video
/// frame processor before handing frames to Chromium's `RTCVideoSource`.
final class ProcessingCapturerDelegate: NSObject, RTCVideoCapturerDelegate {
  private let target: RTCVideoSource
  private let trackId: String

  init(target: RTCVideoSource, trackId: String) {
    self.target = target
    self.trackId = trackId
    super.init()
  }

  func capturer(_ capturer: RTCVideoCapturer, didCapture frame: RTCVideoFrame) {
    let processed = NitroWebRTCTrackRegistry.processFrame(frame, trackId: trackId)
    target.capturer(capturer, didCapture: processed)
  }
}
