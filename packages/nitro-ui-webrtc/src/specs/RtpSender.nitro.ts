import { Android, iOS, type HybridObject, type Int64 } from 'nitro-core'
import type { MediaStreamTrack } from './MediaStreamTrack.nitro'
import type { RTCStatsReport, RtpSendParameters } from './types/RtpTypes'

export * from '#nitro/RtpSender'

/** Controls encoding and transmission of a single outbound media track. */
@iOS({ language: 'swift', implementation: { className: 'HybridRtpSender' } })
@Android({ language: 'kotlin', implementation: { className: 'HybridRtpSender' } })
export declare class RtpSender extends HybridObject {
  readonly id: string
  readonly track?: MediaStreamTrack

  /**
   * True when the linked Chromium WebRTC binary exposes ABI-stable
   * `NitroFrameCryptorBridge` hooks for native RTP media packet encryption.
   * Always check this before attaching `nitro-ui-webrtc-e2ee` to media tracks.
   */
  readonly supportsNativeFrameEncryption: boolean

  replaceTrack(track?: MediaStreamTrack): Promise<void>
  getParameters(): RtpSendParameters
  setParameters(parameters: RtpSendParameters): Promise<void>
  getStats(): Promise<RTCStatsReport>

  /**
   * Low-level native extension point for attaching a C++ `NitroFrameCryptorBridge*`
   * or `webrtc::FrameEncryptorInterface*` pointer. Pass `0n` to detach.
   * For `nitro-ui-webrtc-e2ee`, prefer `attachFrameCryptor(sender, cryptor)`.
   */
  setNativeFrameEncryptor(nativePointer: Int64): void
}
