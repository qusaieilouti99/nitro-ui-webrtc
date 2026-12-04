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

  getStats(): Promise<RTCStatsReport>

  /**
   * Low-level native extension point for attaching a C++ `webrtc::FrameDecryptorInterface*`
   * pointer (E2EE / SFrame / custom encoded frame transforms). Pass `0n` to detach.
   */
  setNativeFrameDecryptor(nativePointer: Int64): void
}
