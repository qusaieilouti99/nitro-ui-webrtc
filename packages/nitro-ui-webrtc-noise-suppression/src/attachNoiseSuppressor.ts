import type { NoiseSuppressor } from './specs/NoiseSuppressor.nitro'

/** Structural match for `AudioSession` from `nitro-ui-webrtc`. */
export interface AudioBridgeHost {
  isNativeAudioProcessingSupported(): boolean
  setNativeAudioBridge(handle: bigint): void
}

/** Handle returned by {@link attachNoiseSuppressor} for deterministic cleanup. */
export interface NoiseSuppressorAttachment {
  readonly suppressor: NoiseSuppressor
  /** Detaches the `NitroAudioBridge` (`NWA1`) from Chromium's audio pipeline. Idempotent. */
  detach(): void
}

/**
 * Returns `true` when the linked Chromium binary exposes `NitroAudioBridge` (`NWA1`)
 * post-AEC capture processing hooks.
 */
export function isNativeNoiseSuppressionSupported(host: AudioBridgeHost): boolean {
  return host.isNativeAudioProcessingSupported()
}

/**
 * Attaches a {@link NoiseSuppressor} to Chromium's post-AEC audio processing pipeline via
 * `NitroAudioBridge` (`NWA1`).
 *
 * Tip: When neural noise suppression is active, pass `audio: { echoCancellation: true, noiseSuppression: false }`
 * to `MediaDevices.getUserMedia()` so Chromium's classic DSP suppressor does not double-process speech.
 */
export function attachNoiseSuppressor(
  host: AudioBridgeHost,
  suppressor: NoiseSuppressor
): NoiseSuppressorAttachment {
  if (!host.isNativeAudioProcessingSupported()) {
    throw new Error(
      'Native noise suppression requires a Chromium WebRTC engine with NitroAudioBridge (NWA1) hooks enabled.'
    )
  }
  if (!suppressor.isReady) {
    throw new Error(
      'NoiseSuppressor backend is unavailable. Link libdeep_filter (DeepFilterNet3) or check NoiseSuppressor.backend.'
    )
  }
  const handle = suppressor.getNativeAudioBridgeHandle()
  if (handle === 0n) {
    throw new Error('NoiseSuppressor has been disposed and cannot be attached.')
  }
  host.setNativeAudioBridge(handle)

  let detached = false
  return {
    suppressor,
    detach() {
      if (detached) return
      detached = true
      host.setNativeAudioBridge(0n)
    },
  }
}
