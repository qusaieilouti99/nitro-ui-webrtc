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

  replaceTrack(track?: MediaStreamTrack): Promise<void>
  getParameters(): RtpSendParameters
  setParameters(parameters: RtpSendParameters): Promise<void>
  getStats(): Promise<RTCStatsReport>

  /**
   * Low-level native extension point for attaching a C++ `webrtc::FrameEncryptorInterface*`
   * pointer (E2EE / SFrame / custom encoded frame transforms). Pass `0n` to detach.
   */
  setNativeFrameEncryptor(nativePointer: Int64): void
}
