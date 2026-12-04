import type { RtpCodecCapability, RtpEncodingParameters } from './specs/types/RtpTypes'

export type SimulcastPreset = 'low-bandwidth' | 'hd' | 'fhd' | 'svc-l3t3'

/**
 * Builds calibrated multi-layer simulcast or SVC `RtpEncodingParameters` ready to pass to
 * `PeerConnection.addTransceiver(videoTrack, { sendEncodings })` or `RtpSender.setParameters(...)`.
 */
export function createSimulcastEncodings(
  preset: SimulcastPreset = 'hd'
): RtpEncodingParameters[] {
  switch (preset) {
    case 'low-bandwidth':
      return [
        { rid: 'q', active: true, scaleResolutionDownBy: 4, maxBitrateBps: 120_000, maxFramerate: 15 },
        { rid: 'h', active: true, scaleResolutionDownBy: 2, maxBitrateBps: 350_000, maxFramerate: 24 },
        { rid: 'f', active: true, scaleResolutionDownBy: 1, maxBitrateBps: 900_000, maxFramerate: 30 },
      ]
    case 'fhd':
      return [
        { rid: 'q', active: true, scaleResolutionDownBy: 4, maxBitrateBps: 200_000, maxFramerate: 15 },
        { rid: 'h', active: true, scaleResolutionDownBy: 2, maxBitrateBps: 750_000, maxFramerate: 30 },
        { rid: 'f', active: true, scaleResolutionDownBy: 1, maxBitrateBps: 2_800_000, maxFramerate: 30 },
      ]
    case 'svc-l3t3':
      return [
        {
          rid: 'f',
          active: true,
          scaleResolutionDownBy: 1,
          maxBitrateBps: 1_800_000,
          maxFramerate: 30,
          scalabilityMode: 'L3T3_KEY',
        },
      ]
    case 'hd':
    default:
      return [
        { rid: 'q', active: true, scaleResolutionDownBy: 4, maxBitrateBps: 150_000, maxFramerate: 15 },
        { rid: 'h', active: true, scaleResolutionDownBy: 2, maxBitrateBps: 500_000, maxFramerate: 30 },
        { rid: 'f', active: true, scaleResolutionDownBy: 1, maxBitrateBps: 1_500_000, maxFramerate: 30 },
      ]
  }
}

/**
 * Reorders a capability list from `RtpTransceiver.getCapabilities(kind)` so codecs matching
 * `preferredMimeTypes` (case-insensitive, e.g. `['video/AV1', 'video/H264', 'video/VP9']`) appear first,
 * while preserving helper codecs (`rtx`, `red`, `ulpfec`) and remaining fallbacks.
 */
export function prioritizeCodecs(
  capabilities: readonly RtpCodecCapability[],
  preferredMimeTypes: readonly string[]
): RtpCodecCapability[] {
  const rank = new Map<string, number>()
  preferredMimeTypes.forEach((mime, idx) => {
    rank.set(mime.toLowerCase(), idx)
  })

  const prioritized: RtpCodecCapability[] = []
  const fallback: RtpCodecCapability[] = []

  for (const cap of capabilities) {
    if (rank.has(cap.mimeType.toLowerCase())) {
      prioritized.push(cap)
    } else {
      fallback.push(cap)
    }
  }

  prioritized.sort((a, b) => {
    const ra = rank.get(a.mimeType.toLowerCase()) ?? Number.MAX_SAFE_INTEGER
    const rb = rank.get(b.mimeType.toLowerCase()) ?? Number.MAX_SAFE_INTEGER
    return ra - rb
  })

  return [...prioritized, ...fallback]
}
