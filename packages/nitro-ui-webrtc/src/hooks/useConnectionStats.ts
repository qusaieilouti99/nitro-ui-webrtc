import { useEffect, useState } from 'react'
import type { PeerConnection } from '../specs/PeerConnection.nitro'
import type { RTCStatsReport } from '../specs/types/RtpTypes'

export interface ConnectionQualitySummary {
  bytesSent: number
  bytesReceived: number
  packetsLost: number
  currentRoundTripTimeMs: number | undefined
  report: RTCStatsReport | undefined
}

const EMPTY_SUMMARY: ConnectionQualitySummary = {
  bytesSent: 0,
  bytesReceived: 0,
  packetsLost: 0,
  currentRoundTripTimeMs: undefined,
  report: undefined,
}

export function useConnectionStats(
  peerConnection: PeerConnection | undefined,
  intervalMs: number = 1000
): ConnectionQualitySummary {
  const [summary, setSummary] = useState<ConnectionQualitySummary>(EMPTY_SUMMARY)

  useEffect(() => {
    if (peerConnection === undefined) {
      setSummary(EMPTY_SUMMARY)
      return
    }

    let cancelled = false
    const poll = () => {
      peerConnection
        .getStats()
        .then((report) => {
          if (cancelled) return
          let bytesSent = 0
          let bytesReceived = 0
          let packetsLost = 0
          let rttMs: number | undefined = undefined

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
                rttMs = Math.round(rtt * 1000)
              }
            }
          }

          setSummary({
            bytesSent,
            bytesReceived,
            packetsLost,
            currentRoundTripTimeMs: rttMs,
            report,
          })
        })
        .catch(() => {})
    }

    poll()
    const handle = setInterval(poll, intervalMs)
    return () => {
      cancelled = true
      clearInterval(handle)
    }
  }, [peerConnection, intervalMs])

  return summary
}
