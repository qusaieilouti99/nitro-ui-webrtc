import { useEffect, useRef, useState } from 'react'
import type { PeerConnection } from '../specs/PeerConnection.nitro'
import type { RTCStatsReport } from '../specs/types/RtpTypes'

export interface ConnectionQualitySummary {
  bytesSent: number
  bytesReceived: number
  sendBitrateKbps: number
  receiveBitrateKbps: number
  packetsLost: number
  currentRoundTripTimeMs: number | undefined
  report: RTCStatsReport | undefined
}

const EMPTY_SUMMARY: ConnectionQualitySummary = {
  bytesSent: 0,
  bytesReceived: 0,
  sendBitrateKbps: 0,
  receiveBitrateKbps: 0,
  packetsLost: 0,
  currentRoundTripTimeMs: undefined,
  report: undefined,
}

interface PreviousSample {
  timestampMs: number
  bytesSent: number
  bytesReceived: number
}

interface TimerGlobals {
  setInterval: (callback: () => void, ms: number) => unknown
  clearInterval: (handle: unknown) => void
}

const timerGlobals = globalThis as unknown as TimerGlobals

export function useConnectionStats(
  peerConnection: PeerConnection | undefined,
  intervalMs: number = 1000
): ConnectionQualitySummary {
  const [summary, setSummary] = useState<ConnectionQualitySummary>(EMPTY_SUMMARY)
  const inFlightRef = useRef<boolean>(false)
  const prevSampleRef = useRef<PreviousSample | undefined>(undefined)

  useEffect(() => {
    inFlightRef.current = false
    prevSampleRef.current = undefined

    if (peerConnection === undefined) {
      setSummary(EMPTY_SUMMARY)
      return
    }

    let cancelled = false
    const poll = () => {
      if (cancelled || inFlightRef.current) return
      inFlightRef.current = true

      peerConnection
        .getStats()
        .then((report) => {
          if (cancelled) return
          let bytesSent = 0
          let bytesReceived = 0
          let packetsLost = 0
          let nominatedRttMs: number | undefined = undefined
          let fallbackRttMs: number | undefined = undefined

          for (const entry of report.entries) {
            if (entry.type === 'outbound-rtp') {
              const sent = entry.values.bytesSent
              if (typeof sent === 'number') bytesSent += sent
            } else if (entry.type === 'inbound-rtp') {
              const recv = entry.values.bytesReceived
              if (typeof recv === 'number') bytesReceived += recv
              const lost = entry.values.packetsLost
              if (typeof lost === 'number') packetsLost += lost
            } else if (entry.type === 'candidate-pair') {
              const state = entry.values.state
              const rtt = entry.values.currentRoundTripTime
              if (state === 'succeeded' && typeof rtt === 'number') {
                const rounded = Math.round(rtt * 1000)
                if (entry.values.nominated === true) {
                  nominatedRttMs = rounded
                } else if (entry.values.nominated === undefined && fallbackRttMs === undefined) {
                  fallbackRttMs = rounded
                }
              }
            }
          }

          const sampleTimestampMs = report.timestampMs > 0 ? report.timestampMs : Date.now()
          const prev = prevSampleRef.current
          let sendBitrateKbps = 0
          let receiveBitrateKbps = 0
          if (prev !== undefined) {
            const elapsedMs = sampleTimestampMs - prev.timestampMs
            if (elapsedMs > 0) {
              const deltaSent = Math.max(0, bytesSent - prev.bytesSent)
              const deltaRecv = Math.max(0, bytesReceived - prev.bytesReceived)
              sendBitrateKbps = Math.round((deltaSent * 8) / elapsedMs)
              receiveBitrateKbps = Math.round((deltaRecv * 8) / elapsedMs)
            }
          }
          prevSampleRef.current = {
            timestampMs: sampleTimestampMs,
            bytesSent,
            bytesReceived,
          }

          setSummary({
            bytesSent,
            bytesReceived,
            sendBitrateKbps,
            receiveBitrateKbps,
            packetsLost,
            currentRoundTripTimeMs:
              nominatedRttMs !== undefined ? nominatedRttMs : fallbackRttMs,
            report,
          })
        })
        .catch(() => {})
        .finally(() => {
          if (!cancelled) {
            inFlightRef.current = false
          }
        })
    }

    poll()
    const handle = timerGlobals.setInterval(poll, intervalMs)
    return () => {
      cancelled = true
      inFlightRef.current = false
      timerGlobals.clearInterval(handle)
    }
  }, [peerConnection, intervalMs])

  return summary
}
