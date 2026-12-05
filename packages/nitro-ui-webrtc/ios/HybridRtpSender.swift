internal import Foundation
internal import NitroModules
internal import WebRTC

final class HybridRtpSender: HybridRtpSenderSpec {
  let nativeSender: RTCRtpSender
  private weak var peerConnection: RTCPeerConnection?

  init(nativeSender: RTCRtpSender, peerConnection: RTCPeerConnection?) throws {
    self.nativeSender = nativeSender
    self.peerConnection = peerConnection
    try super.init()
  }

  var id: String {
    return nativeSender.senderId
  }

  var track: (any HybridMediaStreamTrackSpec)? {
    guard let nativeTrack = nativeSender.track else {
      return nil
    }
    return try? WebRTCConverters.wrapTrack(nativeTrack)
  }

  var supportsNativeFrameEncryption: Bool {
    return nativeSender.responds(to: NSSelectorFromString("setNativeFrameEncryptorPointer:"))
  }

  func replaceTrack(track: (any HybridMediaStreamTrackSpec)?) throws -> any Promise<Void> {
    return Promise_void.parallel(WebRTCEngine.shared.signalingQueue) { [weak self] in
      guard let self else { throw RuntimeError("RtpSender was deallocated.") }
      if let videoTrack = track as? HybridVideoTrack {
        self.nativeSender.track = videoTrack.nativeVideoTrack
      } else if let audioTrack = track as? HybridAudioTrack {
        self.nativeSender.track = audioTrack.nativeAudioTrack
      } else if track == nil {
        self.nativeSender.track = nil
      } else {
        throw RuntimeError("Unsupported MediaStreamTrack implementation passed to replaceTrack().")
      }
    }
  }

  func getParameters() throws -> RtpSendParameters {
    return WebRTCConverters.toSendParameters(nativeSender.parameters)
  }

  func setParameters(parameters: RtpSendParameters) throws -> any Promise<Void> {
    return Promise_void.parallel(WebRTCEngine.shared.signalingQueue) { [weak self] in
      guard let self else { throw RuntimeError("RtpSender was deallocated.") }
      let native = self.nativeSender.parameters
      WebRTCConverters.applySendParameters(parameters, to: native)
      self.nativeSender.parameters = native
    }
  }

  func getStats() throws -> any Promise<RTCStatsReport> {
    let promise = Promise___NitroWebRTC__RTCStatsReport.pending()
    guard let pc = peerConnection else {
      promise.reject(error: RuntimeError("PeerConnection is no longer active."))
      return promise
    }
    pc.statistics(for: nativeSender) { report in
      promise.resolve(result: WebRTCConverters.toStatsReport(report))
    }
    return promise
  }

  func setNativeFrameEncryptor(nativePointer: Int64) throws {
    // Extension point: when compiled against our custom upstream Chromium build
    // (engine/patches/apply-ios-frame-cryptor-hooks.py), RTCRtpSender exposes
    // `setNativeFrameEncryptorPointer:` via Objective-C runtime selector.
    // `nativePointer` is an opaque handle token issued by `NitroWebRTCTrackRegistry`
    // (never an arbitrary raw pointer from JS).
    let selector = NSSelectorFromString("setNativeFrameEncryptorPointer:")
    if nativePointer == 0 {
      if nativeSender.responds(to: selector) {
        _ = nativeSender.perform(selector, with: NSNumber(value: 0))
      }
      return
    }
    guard nativeSender.responds(to: selector) else {
      throw RuntimeError(
        "Native FrameEncryptor attachment requires the Chromium build with ios-frame-cryptor-hooks.patch enabled."
      )
    }
    let attached = try NitroWebRTCTrackRegistry.withRetainedCryptorBridge(token: nativePointer) { verifiedPtr in
      _ = nativeSender.perform(selector, with: NSNumber(value: verifiedPtr))
    }
    if attached == nil {
      throw RuntimeError(
        "Invalid or unregistered FrameCryptor handle. Obtain a handle from FrameCryptor or register your custom native bridge via nitro_webrtc_register_frame_cryptor_bridge()."
      )
    }
  }
}
