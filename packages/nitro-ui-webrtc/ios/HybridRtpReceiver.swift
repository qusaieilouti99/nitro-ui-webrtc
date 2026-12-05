internal import Foundation
internal import NitroModules
internal import WebRTC

final class HybridRtpReceiver: HybridRtpReceiverSpec {
  let nativeReceiver: RTCRtpReceiver
  private weak var peerConnection: RTCPeerConnection?
  private let stateLock = NSLock()
  private weak var ownerPeerConnection: HybridPeerConnection?
  private var _requiresFrameEncryption: Bool

  init(
    nativeReceiver: RTCRtpReceiver,
    peerConnection: RTCPeerConnection?,
    ownerPeerConnection: HybridPeerConnection? = nil
  ) throws {
    self.nativeReceiver = nativeReceiver
    self.peerConnection = peerConnection
    self.ownerPeerConnection = ownerPeerConnection
    self._requiresFrameEncryption = ownerPeerConnection?.requiresFrameEncryption ?? false
    try super.init()
  }

  func attachOwnerPeerConnection(_ owner: HybridPeerConnection) {
    stateLock.lock()
    if ownerPeerConnection == nil {
      ownerPeerConnection = owner
    }
    _requiresFrameEncryption = owner.requiresFrameEncryption
    stateLock.unlock()
  }

  var id: String {
    return nativeReceiver.receiverId
  }

  var track: (any HybridMediaStreamTrackSpec)? {
    guard let nativeTrack = nativeReceiver.track else {
      return nil
    }
    return try? WebRTCConverters.wrapTrack(nativeTrack)
  }

  var supportsNativeFrameDecryption: Bool {
    return nativeReceiver.responds(to: NSSelectorFromString("setNativeFrameDecryptorPointer:"))
  }

  var supportsNativeFrameTransform: Bool {
    return nativeReceiver.responds(to: NSSelectorFromString("setNativeFrameTransformerPointer:"))
  }

  var requiresFrameEncryption: Bool {
    stateLock.lock()
    defer { stateLock.unlock() }
    return ownerPeerConnection?.requiresFrameEncryption ?? _requiresFrameEncryption
  }

  func getStats() throws -> any Promise<RTCStatsReport> {
    let promise = Promise___NitroWebRTC__RTCStatsReport.pending()
    guard let pc = peerConnection else {
      promise.reject(error: RuntimeError("PeerConnection is no longer active."))
      return promise
    }
    pc.statistics(for: nativeReceiver) { report in
      promise.resolve(result: WebRTCConverters.toStatsReport(report))
    }
    return promise
  }

  func setNativeFrameDecryptor(nativePointer: Int64) throws {
    let selector = NSSelectorFromString("setNativeFrameDecryptorPointer:")
    if nativePointer == 0 {
      if nativeReceiver.responds(to: selector) {
        _ = nativeReceiver.perform(selector, with: NSNumber(value: 0))
      }
      return
    }
    guard nativeReceiver.responds(to: selector) else {
      throw RuntimeError(
        "Native FrameDecryptor attachment requires the Chromium build with ios-frame-cryptor-hooks.patch enabled."
      )
    }
    let attached = try NitroWebRTCTrackRegistry.withRetainedCryptorBridge(token: nativePointer) { verifiedPtr in
      _ = nativeReceiver.perform(selector, with: NSNumber(value: verifiedPtr))
    }
    if attached == nil {
      throw RuntimeError(
        "Invalid or unregistered FrameCryptor handle. Obtain a handle from FrameCryptor or register your custom native bridge via nitro_webrtc_register_frame_cryptor_bridge()."
      )
    }
  }

  func setNativeFrameTransformer(handle: Int64) throws {
    let selector = NSSelectorFromString("setNativeFrameTransformerPointer:")
    if handle == 0 {
      if nativeReceiver.responds(to: selector) {
        _ = nativeReceiver.perform(selector, with: NSNumber(value: 0))
      }
      return
    }
    guard nativeReceiver.responds(to: selector) else {
      throw RuntimeError(
        "Native FrameTransformer attachment requires a Chromium M159+ build with NitroEncodedFrameTransformerBridge hooks enabled."
      )
    }
    let attached = try NitroWebRTCTrackRegistry.withRetainedTransformerBridge(token: handle) { verifiedPtr in
      _ = nativeReceiver.perform(selector, with: NSNumber(value: verifiedPtr))
    }
    if attached == nil {
      throw RuntimeError(
        "Invalid or unregistered FrameTransformer handle. Obtain a handle from FrameCryptor or register your custom native bridge via nitro_webrtc_register_frame_transformer_bridge()."
      )
    }
  }
}
