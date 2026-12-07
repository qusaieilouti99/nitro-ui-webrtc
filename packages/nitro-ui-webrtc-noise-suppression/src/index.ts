export { NoiseSuppressor } from './specs/NoiseSuppressor.nitro'
export { NoiseSuppressionBackend } from './specs/types/NoiseSuppressionTypes'
export type {
  NoiseSuppressionConfig,
  NoiseSuppressionStats,
} from './specs/types/NoiseSuppressionTypes'
export {
  attachNoiseSuppressor,
  isNativeNoiseSuppressionSupported,
  type AudioBridgeHost,
  type NoiseSuppressorAttachment,
} from './attachNoiseSuppressor'
