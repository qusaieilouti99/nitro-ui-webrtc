import type { ConnectionQualitySummary } from 'nitro-ui-webrtc/hooks'

/** The handful of numbers a person watching a call cares about, pulled out of a stats report. */
export interface CallFigures {
  /** `H264`, `VP8`, … for the video this phone sends. */
  videoCodec: string | undefined
  audioCodec: string | undefined
  sent: { width: number; height: number; fps: number | undefined } | undefined
  received: { width: number; height: number; fps: number | undefined } | undefined
  roundTripMs: number | undefined
  sendKbps: number
  receiveKbps: number
  packetsLost: number
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined
}

function count(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

/** `video/H264` becomes `H264`. */
function codecName(mimeType: string | undefined): string | undefined {
  return mimeType === undefined ? undefined : mimeType.slice(mimeType.indexOf('/') + 1)
}

export function readFigures(summary: ConnectionQualitySummary): CallFigures {
  const figures: CallFigures = {
    videoCodec: undefined,
    audioCodec: undefined,
    sent: undefined,
    received: undefined,
    roundTripMs: summary.currentRoundTripTimeMs,
    sendKbps: summary.sendBitrateKbps,
    receiveKbps: summary.receiveBitrateKbps,
    packetsLost: summary.packetsLost,
  }
  const entries = summary.report?.entries
  if (entries === undefined) return figures

  const codecs = new Map<string, string>()
  for (const entry of entries) {
    if (entry.type !== 'codec') continue
    const name = codecName(text(entry.values.mimeType))
    if (name !== undefined) codecs.set(entry.id, name)
  }
  for (const entry of entries) {
    if (entry.type !== 'outbound-rtp' && entry.type !== 'inbound-rtp') continue
    const kind = text(entry.values.kind) ?? text(entry.values.mediaType)
    const codecId = text(entry.values.codecId)
    const codec = codecId !== undefined ? codecs.get(codecId) : undefined
    if (kind === 'audio') {
      if (entry.type === 'outbound-rtp' && codec !== undefined) figures.audioCodec = codec
      continue
    }
    if (kind !== 'video') continue
    const width = count(entry.values.frameWidth)
    const height = count(entry.values.frameHeight)
    const picture = width !== undefined && height !== undefined ? { width, height, fps: count(entry.values.framesPerSecond) } : undefined
    if (entry.type === 'outbound-rtp') {
      if (codec !== undefined) figures.videoCodec = codec
      // Simulcast lists a layer per entry. The largest one is the picture being sent.
      if (picture !== undefined && (figures.sent === undefined || picture.width > figures.sent.width)) figures.sent = picture
    } else {
      if (figures.videoCodec === undefined && codec !== undefined) figures.videoCodec = codec
      if (picture !== undefined) figures.received = picture
    }
  }
  return figures
}

/** 1380 becomes `1.4 Mbps`, 640 stays `640 kbps`. */
export function bitrate(kbps: number): string {
  return kbps >= 1000 ? `${(kbps / 1000).toFixed(1)} Mbps` : `${Math.round(kbps)} kbps`
}

/** 12345 becomes 12,345. */
export function grouped(value: number): string {
  return String(Math.round(value)).replace(/\B(?=(\d{3})+(?!\d))/g, ',')
}

/** 75 becomes `1:15`. */
export function clock(seconds: number): string {
  const minutes = Math.floor(seconds / 60)
  const rest = seconds % 60
  return `${minutes}:${rest < 10 ? '0' : ''}${rest}`
}
