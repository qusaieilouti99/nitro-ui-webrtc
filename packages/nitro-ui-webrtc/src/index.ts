export { AudioSession } from './specs/AudioSession.nitro'
export { AudioTrack } from './specs/AudioTrack.nitro'
export { DataChannel } from './specs/DataChannel.nitro'
export { MediaDevices } from './specs/MediaDevices.nitro'
export { MediaStreamTrack } from './specs/MediaStreamTrack.nitro'
export { PeerConnection } from './specs/PeerConnection.nitro'
export { RtpReceiver } from './specs/RtpReceiver.nitro'
export { RtpSender } from './specs/RtpSender.nitro'
export { RtpTransceiver } from './specs/RtpTransceiver.nitro'
export { VideoTrack } from './specs/VideoTrack.nitro'
export { WebRTCDebug } from './specs/WebRTCDebug.nitro'

export {
  NativeRTCVideoView,
  RTCVideoView,
  type AndroidRenderMode,
  type RTCVideoViewProps,
  type VideoDimensions,
  type VideoFit,
  type VideoTrackLike,
} from 'nitro-ui-webrtc-view'

export {
  useAudioLevel,
  useAudioRoute,
  useConnectionStats,
  usePeerConnectionState,
  useUserMedia,
  type ConnectionQualitySummary,
  type PeerConnectionSnapshot,
  type UseAudioRouteResult,
  type UseUserMediaOptions,
  type UseUserMediaResult,
} from './hooks/index'

export type {
  AudioRoute,
  AudioRouteKind,
  AudioSessionConfig,
  AudioSessionMode,
} from './specs/types/AudioSessionTypes'
export type { DataChannelInit, DataChannelState } from './specs/types/DataChannelTypes'
export type { WebRTCDebugStats } from './specs/types/DebugTypes'
export type { ListenerSubscription } from './specs/types/ListenerSubscription'
export type {
  AudioConstraints,
  AudioLevelInfo,
  CameraFacing,
  MediaDeviceInfo,
  MediaDeviceKind,
  MediaKind,
  MediaPermissions,
  PermissionState,
  TrackReadyState,
  UserMediaConstraints,
  VideoConstraints,
  VideoTrackSettings,
} from './specs/types/MediaTypes'
export type {
  AnswerOptions,
  IceCandidate,
  IceConnectionState,
  IceGatheringState,
  OfferOptions,
  PeerConnectionState,
  SdpType,
  SessionDescription,
  SignalingState,
} from './specs/types/PeerConnectionTypes'
export type {
  BundlePolicy,
  ContinualGatheringPolicy,
  IceServer,
  IceTransportPolicy,
  RTCConfiguration,
  RtcpMuxPolicy,
} from './specs/types/RTCConfiguration'
export {
  createSimulcastEncodings,
  prioritizeCodecs,
  type SimulcastPreset,
} from './simulcast'

export type {
  DegradationPreference,
  RTCStatsEntry,
  RTCStatsReport,
  RtpCodecCapability,
  RtpEncodingParameters,
  RtpSendParameters,
  RtpTransceiverInit,
  StatsValue,
  TransceiverDirection,
} from './specs/types/RtpTypes'
export type { TrackEvent } from './specs/types/TrackEvent'
export type { UserMediaResult } from './specs/types/UserMediaResult'
