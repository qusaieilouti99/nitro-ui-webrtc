import { Android, iOS, type HybridObject } from 'nitro-core'
import type { DataChannel } from './DataChannel.nitro'
import type { MediaStreamTrack } from './MediaStreamTrack.nitro'
import type { RtpReceiver } from './RtpReceiver.nitro'
import type { RtpSender } from './RtpSender.nitro'
import type { RtpTransceiver } from './RtpTransceiver.nitro'
import type { DataChannelInit } from './types/DataChannelTypes'
import type { ListenerSubscription } from './types/ListenerSubscription'
import type { MediaKind } from './types/MediaTypes'
import type {
  AnswerOptions,
  IceCandidate,
  IceConnectionState,
  IceGatheringState,
  OfferOptions,
  PeerConnectionState,
  SessionDescription,
  SignalingState,
} from './types/PeerConnectionTypes'
import type { RTCConfiguration } from './types/RTCConfiguration'
import type { RTCStatsReport, RtpTransceiverInit } from './types/RtpTypes'
import type { TrackEvent } from './types/TrackEvent'

export * from '#nitro/PeerConnection'

/**
 * Unified Plan WebRTC peer connection backed directly by upstream Chromium libwebrtc.
 *
 * Threading contract:
 * - State getters (`connectionState`, `iceConnectionState`, etc.) are O(1) synchronous cached reads.
 * - Signaling/stats methods return Promises executed off NitroUI's main/UI thread.
 * - Early ICE candidates and remote tracks are buffered until the first listener attaches.
 */
@iOS({ language: 'swift', implementation: { className: 'HybridPeerConnection' } })
@Android({ language: 'kotlin', implementation: { className: 'HybridPeerConnection' } })
export declare class PeerConnection extends HybridObject {
  public constructor(configuration: RTCConfiguration)

  readonly connectionState: PeerConnectionState
  readonly iceConnectionState: IceConnectionState
  readonly iceGatheringState: IceGatheringState
  readonly signalingState: SignalingState
  readonly localDescription?: SessionDescription
  readonly remoteDescription?: SessionDescription

  createOffer(options?: OfferOptions): Promise<SessionDescription>
  createAnswer(options?: AnswerOptions): Promise<SessionDescription>
  setLocalDescription(description?: SessionDescription): Promise<void>
  setRemoteDescription(description: SessionDescription): Promise<void>
  addIceCandidate(candidate: IceCandidate): Promise<void>
  setConfiguration(configuration: RTCConfiguration): void
  restartIce(): void
  getStats(track?: MediaStreamTrack): Promise<RTCStatsReport>

  addTrack(track: MediaStreamTrack, streamIds?: string[]): RtpSender
  removeTrack(sender: RtpSender): void
  addTransceiver(
    trackOrKind: MediaStreamTrack | MediaKind,
    options?: RtpTransceiverInit
  ): RtpTransceiver
  getSenders(): RtpSender[]
  getReceivers(): RtpReceiver[]
  getTransceivers(): RtpTransceiver[]

  createDataChannel(label: string, options?: DataChannelInit): DataChannel

  addOnIceCandidateListener(
    listener: (candidate?: IceCandidate) => void
  ): ListenerSubscription
  addOnTrackListener(listener: (event: TrackEvent) => void): ListenerSubscription
  addOnDataChannelListener(listener: (channel: DataChannel) => void): ListenerSubscription
  addOnNegotiationNeededListener(listener: () => void): ListenerSubscription
  addOnConnectionStateChangeListener(
    listener: (state: PeerConnectionState) => void
  ): ListenerSubscription
  addOnIceConnectionStateChangeListener(
    listener: (state: IceConnectionState) => void
  ): ListenerSubscription
  addOnIceGatheringStateChangeListener(
    listener: (state: IceGatheringState) => void
  ): ListenerSubscription
  addOnSignalingStateChangeListener(
    listener: (state: SignalingState) => void
  ): ListenerSubscription

  close(): void
}
