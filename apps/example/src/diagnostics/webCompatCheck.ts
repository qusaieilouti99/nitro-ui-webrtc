import { WebRTCDebug } from 'nitro-ui-webrtc'
import {
  RTCIceCandidate,
  RTCPeerConnection,
  RTCSessionDescription,
  mediaDevices,
  type RTCDataChannel,
} from 'nitro-ui-webrtc-web-compat'
import { describe, expect, now, patternBytes, sameBytes, until, type CheckResult, type StepState } from './sanityCheck'

/**
 * What the W3C check does, in order. Each step is named for the browser API it
 * exercises, written the way a web app would write it.
 */
export const W3C_STEPS = [
  'mediaDevices.enumerateDevices()',
  'RTCPeerConnection and RTCSessionDescription',
  'RTCIceCandidate, until connected',
  'RTCDataChannel, text and binary',
  'getStats(), close, count what is left',
] as const

/**
 * A browser-shaped loopback: two `RTCPeerConnection`s negotiated with
 * `on…` handlers and plain JSON, the way code written for a browser does it.
 * Nothing here touches the native API directly except the leak count at the end.
 */
export async function runWebCompatCheck(report: (step: number, state: StepState) => void): Promise<CheckResult> {
  const started = now()
  const before = WebRTCDebug.getStats()
  let failed = false

  const step = async (index: number, body: () => Promise<string>, always: boolean = false) => {
    if (failed && !always) {
      report(index, { status: 'skipped' })
      return
    }
    report(index, { status: 'running' })
    const t0 = now()
    try {
      const note = await body()
      report(index, { status: 'passed', ms: now() - t0, note })
    } catch (error) {
      failed = true
      report(index, { status: 'failed', ms: now() - t0, reason: describe(error) })
    }
  }

  let near: RTCPeerConnection | undefined
  let far: RTCPeerConnection | undefined
  let channel: RTCDataChannel | undefined
  let farChannel: RTCDataChannel | undefined
  let candidates = 0
  let plainCandidates = 0
  let textReply: string | undefined
  let binaryReply: ArrayBuffer | undefined

  const closeAll = () => {
    for (const thing of [channel, farChannel, near, far] as const) {
      try {
        thing?.close()
      } catch {
        // Already closed.
      }
    }
    channel = undefined
    farChannel = undefined
    near = undefined
    far = undefined
  }

  const left = { peerConnections: 0, dataChannels: 0 }

  try {
    await step(0, async () => {
      const devices = await mediaDevices.enumerateDevices()
      expect(Array.isArray(devices), 'enumerateDevices() did not resolve with a list.')
      const cameras = devices.filter((device) => device.kind === 'videoinput').length
      const microphones = devices.filter((device) => device.kind === 'audioinput').length
      const outputs = devices.length - cameras - microphones
      return `${cameras} cameras, ${microphones} microphones, ${outputs} outputs`
    })

    await step(1, async () => {
      const a = new RTCPeerConnection({ iceServers: [] })
      near = a
      const b = new RTCPeerConnection({ iceServers: [] })
      far = b

      // Candidates cross as JSON and are rebuilt on the other side, as they would over a signaling socket.
      const relay = (to: RTCPeerConnection) => (event: { candidate: RTCIceCandidate | null }) => {
        if (event.candidate === null) return
        candidates += 1
        if (!(event.candidate instanceof RTCIceCandidate)) plainCandidates += 1
        to.addIceCandidate(new RTCIceCandidate(event.candidate.toJSON())).catch(() => {})
      }
      a.onicecandidate = relay(b)
      b.onicecandidate = relay(a)
      b.ondatachannel = (event) => {
        const arrived = event.channel
        farChannel = arrived
        arrived.onmessage = (message) => {
          // Echo both kinds back unchanged.
          try {
            arrived.send(message.data)
          } catch {
            // Channel closed mid-flight.
          }
        }
      }
      const opened = a.createDataChannel('w3c-check', { ordered: true })
      channel = opened
      opened.onmessage = (message) => {
        if (typeof message.data === 'string') textReply = message.data
        else binaryReply = message.data
      }

      const offer = await a.createOffer()
      expect(offer instanceof RTCSessionDescription, 'createOffer() did not resolve with an RTCSessionDescription.')
      expect(offer.type === 'offer' && offer.sdp.includes('m=application'), 'The offer has no data section.')
      await a.setLocalDescription(offer)
      // Over JSON and back, the way a description is signaled.
      await b.setRemoteDescription(new RTCSessionDescription(offer.toJSON()))
      const answer = await b.createAnswer()
      expect(answer instanceof RTCSessionDescription && answer.type === 'answer', 'createAnswer() did not resolve with an answer.')
      await b.setLocalDescription(answer)
      await a.setRemoteDescription(new RTCSessionDescription(answer.toJSON()))
      expect(a.localDescription?.type === 'offer' && a.remoteDescription?.type === 'answer', 'The descriptions did not read back.')
      return `offer of ${offer.sdp.length} bytes, answer of ${answer.sdp.length}`
    })

    await step(2, async () => {
      const a = near!
      const b = far!
      await until(() => a.connectionState === 'connected' && b.connectionState === 'connected', 'both ends to connect', 10000)
      expect(candidates > 0, 'No ICE candidate was delivered to onicecandidate.')
      expect(plainCandidates === 0, `${plainCandidates} candidates were not RTCIceCandidate instances.`)
      return `${candidates} candidates exchanged as JSON`
    })

    await step(3, async () => {
      const opened = channel!
      await until(() => opened.readyState === 'open' && farChannel?.readyState === 'open', 'the channel to open', 5000)
      const t0 = now()
      opened.send('ping through the W3C API')
      await until(() => textReply !== undefined, 'the text echo', 5000)
      expect(textReply === 'ping through the W3C API', 'The text came back changed.')
      const payload = patternBytes(1024)
      opened.send(payload)
      await until(() => binaryReply !== undefined, 'the binary echo', 5000)
      expect(binaryReply !== undefined && sameBytes(binaryReply, payload), 'The bytes came back changed.')
      return `text and 1,024 bytes echoed in ${Math.max(1, Math.round(now() - t0))} ms`
    })

    await step(
      4,
      async () => {
        // Stats are only worth reading from a connection that came up.
        // Always close every peer connection and data channel even if getStats() rejects.
        let entries: number | undefined
        try {
          if (!failed && near !== undefined) {
            const stats = await near.getStats()
            expect(stats instanceof Map, 'getStats() did not resolve with a Map.')
            entries = stats.size
          }
        } finally {
          closeAll()
        }
        const count = () => {
          const stats = WebRTCDebug.getStats()
          left.peerConnections = Math.max(0, stats.activePeerConnections - before.activePeerConnections)
          left.dataChannels = Math.max(0, stats.activeDataChannels - before.activeDataChannels)
          return left.peerConnections === 0 && left.dataChannels === 0
        }
        try {
          await until(count, 'native handles to be released', 3000)
        } catch {
          throw new Error(
            `${left.peerConnections} peer connections and ${left.dataChannels} data channels are still alive after close().`
          )
        }
        return entries !== undefined ? `${entries} stats entries read, nothing left behind` : 'nothing left behind'
      },
      true
    )
  } finally {
    closeAll()
  }

  return { passed: !failed, totalMs: now() - started, left }
}
