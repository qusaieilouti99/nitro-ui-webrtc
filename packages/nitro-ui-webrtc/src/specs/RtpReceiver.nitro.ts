import { Android, iOS, type HybridObject, type Int64 } from 'nitro-core'
import type { MediaStreamTrack } from './MediaStreamTrack.nitro'
import type { RTCStatsReport } from './types/RtpTypes'

export * from '#nitro/RtpReceiver'

/** Controls reception and decoding of a single inbound media track. */
@iOS({ language: 'swift', implementation: { className: 'HybridRtpReceiver' } })
@Android({ language: 'kotlin', implementation: { className: 'HybridRtpReceiver' } })
export declare class RtpReceiver extends HybridObject {
  readonly id: string
  readonly track?: MediaStreamTrack

  /**
   * True when the linked Chromium WebRTC binary exposes ABI-stable
   * `NitroFrameCryptorBridge` hooks for native RTP media packet decryption.
   * Always check this before attaching `nitro-ui-webrtc-e2ee` to media tracks.
   */
  readonly supportsNativeFrameDecryption: boolean

  /**
   * True when the linked Chromium WebRTC binary exposes ABI-stable
   * `NitroEncodedFrameTransformerBridge` (`webrtc::FrameTransformerInterface`) hooks
   * (Chromium M159+) for codec-aware native encoded frame transformation.
   */
  readonly supportsNativeFrameTransform: boolean

  /**
   * True when the owning `PeerConnection` was created with `requireFrameEncryption: true`.
   * Chromium's `require_frame_encryption` gate checks `FrameDecryptorInterface` (not
   * `FrameTransformerInterface`), so E2EE helpers use `setNativeFrameDecryptor` when true.
   */
  readonly requiresFrameEncryption: boolean

  getStats(): Promise<RTCStatsReport>

  /**
   * Low-level native extension point for attaching a C++ `NitroFrameCryptorBridge*`
   * or `webrtc::FrameDecryptorInterface*` pointer. Pass `0n` to detach.
   * For `nitro-ui-webrtc-e2ee`, prefer `attachFrameDecryptor(receiver, cryptor)`.
   */
  setNativeFrameDecryptor(nativePointer: Int64): void

  /**
   * Low-level native extension point for attaching a registered opaque
   * `NitroEncodedFrameTransformerBridge` handle (`webrtc::FrameTransformerInterface`).
   * Pass `0n` to detach. For `nitro-ui-webrtc-e2ee`, prefer `attachFrameDecryptor(receiver, cryptor)`.
   */
  setNativeFrameTransformer(handle: Int64): void
}
