import { MediaStream } from './MediaStream'
import { MediaStreamTrack } from './MediaStreamTrack'
import { RTCDataChannel } from './RTCDataChannel'
import { RTCIceCandidate } from './RTCIceCandidate'
import { RTCPeerConnection } from './RTCPeerConnection'
import { RTCRtpReceiver, RTCRtpSender, RTCRtpTransceiver } from './RTCRtpTransceiver'
import { RTCSessionDescription } from './RTCSessionDescription'
import { mediaDevices } from './mediaDevices'

/**
 * Registers W3C WebRTC globals (`RTCPeerConnection`, `RTCRtpSender`, `RTCRtpReceiver`,
 * `RTCRtpTransceiver`, `MediaStream`, `navigator.mediaDevices`, etc.) on `globalThis` so
 * existing browser/Node WebRTC SDKs (OpenAI Realtime, Gemini Live, `mediasoup-client`,
 * Cloudflare Calls, LiveKit JS, PeerJS) run natively on NitroUI.
 */
export function registerWebRTCGlobals(): void {
  const g = globalThis as Record<string, unknown>
  g.RTCPeerConnection = RTCPeerConnection
  g.RTCSessionDescription = RTCSessionDescription
  g.RTCIceCandidate = RTCIceCandidate
  g.RTCDataChannel = RTCDataChannel
  g.RTCRtpSender = RTCRtpSender
  g.RTCRtpReceiver = RTCRtpReceiver
  g.RTCRtpTransceiver = RTCRtpTransceiver
  g.MediaStream = MediaStream
  g.MediaStreamTrack = MediaStreamTrack

  const existingNavigator = g.navigator as Record<string, unknown> | undefined
  if (existingNavigator === undefined) {
    g.navigator = { mediaDevices }
  } else {
    existingNavigator.mediaDevices = mediaDevices
  }
}
