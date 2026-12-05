import { describe, expect, test } from 'bun:test'
import { createSimulcastEncodings, prioritizeCodecs } from '../src/simulcast'
import type { RtpCodecCapability } from '../src/specs/types/RtpTypes'

describe('simulcast & codec preferences', () => {
  test('createSimulcastEncodings builds calibrated 3-layer HD and SVC L3T3 presets', () => {
    const hd = createSimulcastEncodings('hd')
    expect(hd.length).toBe(3)
    expect(hd.map((e) => e.rid)).toEqual(['q', 'h', 'f'])
    expect(hd[0].scaleResolutionDownBy).toBe(4)
    expect(hd[2].maxBitrateBps).toBe(1_500_000)

    const svc = createSimulcastEncodings('svc-l3t3')
    expect(svc.length).toBe(1)
    expect(svc[0].scalabilityMode).toBe('L3T3_KEY')
  })

  test('prioritizeCodecs keeps RTX/RED/ULPFEC right after preferred video codecs', () => {
    const caps: RtpCodecCapability[] = [
      { mimeType: 'video/VP8', clockRate: 90000 },
      { mimeType: 'video/rtx', clockRate: 90000 },
      { mimeType: 'video/H264', clockRate: 90000, sdpFmtpLine: 'profile-level-id=42e01f' },
      { mimeType: 'video/red', clockRate: 90000 },
      { mimeType: 'video/AV1', clockRate: 90000 },
      { mimeType: 'video/VP9', clockRate: 90000 },
      { mimeType: 'video/ulpfec', clockRate: 90000 },
    ]
    const sorted = prioritizeCodecs(caps, ['video/av1', 'video/h264'])
    expect(sorted.map((c) => c.mimeType)).toEqual([
      'video/AV1',
      'video/H264',
      'video/rtx',
      'video/red',
      'video/ulpfec',
      'video/VP8',
      'video/VP9',
    ])
  })

  test('prioritizeCodecs ranks same-MIME codecs using preferredFmtpSubstrings', () => {
    const caps: RtpCodecCapability[] = [
      { mimeType: 'video/H264', clockRate: 90000, sdpFmtpLine: 'profile-level-id=640c1f;packetization-mode=1' },
      { mimeType: 'video/H264', clockRate: 90000, sdpFmtpLine: 'profile-level-id=42001f;packetization-mode=1' },
      { mimeType: 'video/H264', clockRate: 90000, sdpFmtpLine: 'profile-level-id=42e01f;packetization-mode=1' },
      { mimeType: 'video/rtx', clockRate: 90000 },
      { mimeType: 'video/VP8', clockRate: 90000 },
    ]

    const sorted = prioritizeCodecs(caps, ['video/H264'], {
      preferredFmtpSubstrings: ['profile-level-id=42e01f', 'profile-level-id=42001f'],
    })

    expect(sorted.map((c) => c.sdpFmtpLine ?? c.mimeType)).toEqual([
      'profile-level-id=42e01f;packetization-mode=1',
      'profile-level-id=42001f;packetization-mode=1',
      'profile-level-id=640c1f;packetization-mode=1',
      'video/rtx',
      'video/VP8',
    ])
  })
})
