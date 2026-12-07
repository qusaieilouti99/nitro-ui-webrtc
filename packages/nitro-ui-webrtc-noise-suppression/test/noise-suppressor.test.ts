import { describe, expect, it } from 'bun:test'
import {
  attachNoiseSuppressor,
  isNativeNoiseSuppressionSupported,
  type AudioBridgeHost,
} from '../src/attachNoiseSuppressor'
import type { NoiseSuppressor } from '../src/specs/NoiseSuppressor.nitro'

function makeHost(supported: boolean) {
  const attachedHandles: bigint[] = []
  const host: AudioBridgeHost = {
    isNativeAudioProcessingSupported: () => supported,
    setNativeAudioBridge: (handle) => {
      attachedHandles.push(handle)
    },
  }
  return { host, attachedHandles }
}

function makeSuppressor(opts: { isReady?: boolean; handle?: bigint } = {}) {
  return {
    isReady: opts.isReady ?? true,
    getNativeAudioBridgeHandle: () => opts.handle ?? 0x30000001n,
  } as unknown as NoiseSuppressor
}

describe('nitro-ui-webrtc-noise-suppression attachment helpers', () => {
  it('reports native audio processing support from the host', () => {
    expect(isNativeNoiseSuppressionSupported(makeHost(true).host)).toBe(true)
    expect(isNativeNoiseSuppressionSupported(makeHost(false).host)).toBe(false)
  })

  it('attaches an opaque NWA1 handle and detaches idempotently', () => {
    const { host, attachedHandles } = makeHost(true)
    const suppressor = makeSuppressor({ handle: 0x30000007n })

    const attachment = attachNoiseSuppressor(host, suppressor)
    expect(attachment.suppressor).toBe(suppressor)
    expect(attachedHandles).toEqual([0x30000007n])

    attachment.detach()
    attachment.detach()
    expect(attachedHandles).toEqual([0x30000007n, 0n])
  })

  it('throws cleanly when the engine lacks NWA1 hooks', () => {
    const { host } = makeHost(false)
    expect(() => attachNoiseSuppressor(host, makeSuppressor())).toThrow(/NitroAudioBridge/)
  })

  it('throws cleanly when the neural backend is unavailable or disposed', () => {
    const { host } = makeHost(true)
    expect(() => attachNoiseSuppressor(host, makeSuppressor({ isReady: false }))).toThrow(
      /unavailable/i
    )
    expect(() => attachNoiseSuppressor(host, makeSuppressor({ handle: 0n }))).toThrow(/disposed/i)
  })
})
