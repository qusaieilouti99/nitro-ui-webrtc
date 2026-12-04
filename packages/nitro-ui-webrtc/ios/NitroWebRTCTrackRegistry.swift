internal import Foundation
internal import WebRTC

/// Process-wide ObjC-discoverable weak registry bridging live Chromium `RTCVideoTrack`
/// instances from `NitroWebRTC` to `NitroWebRTCView` without coupling Swift-C++ headers.
@objc(NitroWebRTCTrackRegistry)
final class NitroWebRTCTrackRegistry: NSObject {
  private static let lock = NSLock()
  private static let tracks = NSMapTable<NSString, RTCVideoTrack>.strongToWeakObjects()

  static func register(_ track: RTCVideoTrack) {
    lock.lock()
    tracks.setObject(track, forKey: track.trackId as NSString)
    lock.unlock()
  }

  static func unregister(trackId: String) {
    lock.lock()
    tracks.removeObject(forKey: trackId as NSString)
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

  @objc(adjustVideoViews:)
  static func adjustVideoViews(_ delta: Int) {
    WebRTCEngine.shared.adjustVideoViews(delta)
  }
}
