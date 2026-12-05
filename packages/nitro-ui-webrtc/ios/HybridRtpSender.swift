internal import Foundation
internal import NitroModules
internal import WebRTC

final class HybridRtpSender: HybridRtpSenderSpec {
  let nativeSender: RTCRtpSender
  private weak var peerConnection: RTCPeerConnection?
  private let stateLock = NSLock()
  private weak var ownerPeerConnection: HybridPeerConnection?
  private var _requiresFrameEncryption: Bool
  /// Strongly retains the canonical `HybridMediaStreamTrackSpec` wrapper while attached
  /// so a local camera capturer stays alive even if JS drops its own track reference.
  private var retainedTrack: (any HybridMediaStreamTrackSpec)?

  init(
    nativeSender: RTCRtpSender,
    peerConnection: RTCPeerConnection?,
    ownerPeerConnection: HybridPeerConnection? = nil,
    initialTrack: (any HybridMediaStreamTrackSpec)? = nil
  ) throws {
    self.nativeSender = nativeSender
    self.peerConnection = peerConnection
    self.ownerPeerConnection = ownerPeerConnection
    self._requiresFrameEncryption = ownerPeerConnection?.requiresFrameEncryption ?? false
    self.retainedTrack = initialTrack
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

  func setRetainedTrack(_ track: (any HybridMediaStreamTrackSpec)?) {
    stateLock.lock()
    retainedTrack = track
    stateLock.unlock()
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

  var supportsNativeFrameTransform: Bool {
    return nativeSender.responds(to: NSSelectorFromString("setNativeFrameTransformerPointer:"))
  }

  var requiresFrameEncryption: Bool {
    stateLock.lock()
    defer { stateLock.unlock() }
    return ownerPeerConnection?.requiresFrameEncryption ?? _requiresFrameEncryption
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
      self.stateLock.lock()
      self.retainedTrack = track
      let owner = self.ownerPeerConnection
      self.stateLock.unlock()
      if track != nil {
        owner?.retainSender(self)
      } else {
        owner?.releaseRetainedSender(id: self.id)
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
    // (qusaieilouti99/nitro-ui-webrtc-xcframework), RTCRtpSender exposes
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

  func setNativeFrameTransformer(handle: Int64) throws {
    let selector = NSSelectorFromString("setNativeFrameTransformerPointer:")
    if handle == 0 {
      if nativeSender.responds(to: selector) {
        _ = nativeSender.perform(selector, with: NSNumber(value: 0))
      }
      return
    }
    guard nativeSender.responds(to: selector) else {
      throw RuntimeError(
        "Native FrameTransformer attachment requires a Chromium M159+ build with NitroEncodedFrameTransformerBridge hooks enabled."
      )
    }
    let attached = try NitroWebRTCTrackRegistry.withRetainedTransformerBridge(token: handle) { verifiedPtr in
      _ = nativeSender.perform(selector, with: NSNumber(value: verifiedPtr))
    }
    if attached == nil {
      throw RuntimeError(
        "Invalid or unregistered FrameTransformer handle. Obtain a handle from FrameCryptor or register your custom native bridge via nitro_webrtc_register_frame_transformer_bridge()."
      )
    }
  }
}
