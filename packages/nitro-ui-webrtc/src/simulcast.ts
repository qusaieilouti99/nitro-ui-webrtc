import type { RtpCodecCapability, RtpEncodingParameters } from './specs/types/RtpTypes'

export type SimulcastPreset = 'low-bandwidth' | 'hd' | 'fhd' | 'svc-l3t3'

export interface PrioritizeCodecsOptions {
  /**
   * Optional case-insensitive `sdpFmtpLine` substrings ranked in preference order when multiple
   * codecs share the same MIME type (for example `['profile-level-id=42e01f']`).
   */
  preferredFmtpSubstrings?: readonly string[]
}

const VIDEO_HELPER_MIME_TYPES = new Set(['video/rtx', 'video/red', 'video/ulpfec'])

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

function fmtpRank(
  cap: RtpCodecCapability,
  loweredFmtpSubstrings: readonly string[]
): number {
  if (loweredFmtpSubstrings.length === 0 || cap.sdpFmtpLine === undefined) {
    return Number.MAX_SAFE_INTEGER
  }
  const line = cap.sdpFmtpLine.toLowerCase()
  for (let i = 0; i < loweredFmtpSubstrings.length; i += 1) {
    if (line.includes(loweredFmtpSubstrings[i])) {
      return i
    }
  }
  return Number.MAX_SAFE_INTEGER
}

/**
 * Reorders a capability list from `RtpTransceiver.getCapabilities(kind)` so codecs matching
 * `preferredMimeTypes` (case-insensitive, e.g. `['video/AV1', 'video/H264', 'video/VP9']`) appear
 * first, keeping RTP helper codecs (`video/rtx`, `video/red`, `video/ulpfec`) right after preferred
 * video codecs instead of demoting them behind non-preferred codecs.
 *
 * Optionally accepts `preferredFmtpSubstrings` (as an array or `{ preferredFmtpSubstrings }`) to
 * rank multiple variants of the same codec (such as H.264 `profile-level-id`).
 */
export function prioritizeCodecs(
  capabilities: readonly RtpCodecCapability[],
  preferredMimeTypes: readonly string[],
  optionsOrFmtp?: readonly string[] | PrioritizeCodecsOptions
): RtpCodecCapability[] {
  const rank = new Map<string, number>()
  preferredMimeTypes.forEach((mime, idx) => {
    rank.set(mime.toLowerCase(), idx)
  })

  const rawFmtp: readonly string[] | undefined =
    optionsOrFmtp === undefined
      ? undefined
      : Array.isArray(optionsOrFmtp)
        ? (optionsOrFmtp as readonly string[])
        : (optionsOrFmtp as PrioritizeCodecsOptions).preferredFmtpSubstrings
  const loweredFmtp = rawFmtp === undefined ? [] : rawFmtp.map((s) => s.toLowerCase())

  const prioritized: Array<{ cap: RtpCodecCapability; index: number }> = []
  const videoHelpers: RtpCodecCapability[] = []
  const fallback: RtpCodecCapability[] = []

  let hasPreferredVideo = false
  for (const mime of preferredMimeTypes) {
    if (mime.toLowerCase().startsWith('video/')) {
      hasPreferredVideo = true
      break
    }
  }

  capabilities.forEach((cap, index) => {
    const lowerMime = cap.mimeType.toLowerCase()
    if (rank.has(lowerMime)) {
      prioritized.push({ cap, index })
    } else if (hasPreferredVideo && VIDEO_HELPER_MIME_TYPES.has(lowerMime)) {
      videoHelpers.push(cap)
    } else {
      fallback.push(cap)
    }
  })

  prioritized.sort((a, b) => {
    const ra = rank.get(a.cap.mimeType.toLowerCase()) ?? Number.MAX_SAFE_INTEGER
    const rb = rank.get(b.cap.mimeType.toLowerCase()) ?? Number.MAX_SAFE_INTEGER
    if (ra !== rb) return ra - rb
    const fa = fmtpRank(a.cap, loweredFmtp)
    const fb = fmtpRank(b.cap, loweredFmtp)
    if (fa !== fb) return fa - fb
    return a.index - b.index
  })

  return [...prioritized.map((entry) => entry.cap), ...videoHelpers, ...fallback]
}
