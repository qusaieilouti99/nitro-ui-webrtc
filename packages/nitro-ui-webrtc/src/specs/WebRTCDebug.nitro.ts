import { Android, iOS, type HybridObject } from 'nitro-core'
import type { WebRTCDebugStats } from './types/DebugTypes'

export * from '#nitro/WebRTCDebug'

/** Diagnostics & live resource-leak counter for active WebRTC native objects. */
@iOS({ language: 'swift', implementation: { className: 'HybridWebRTCDebug' } })
@Android({ language: 'kotlin', implementation: { className: 'HybridWebRTCDebug' } })
export declare class WebRTCDebug extends HybridObject {
  static getStats(): WebRTCDebugStats
}
