import { Android, iOS, type HybridObject } from 'nitro-core'
import type { KeyProviderOptions } from './types/E2EETypes'

export * from '#nitro/KeyProvider'

/**
 * Shared C++20 key ring managing per-participant and room-shared E2EE keys
 * with HKDF-SHA256 key derivation and forward-secret key ratcheting.
 */
@iOS({
  language: 'c++',
  implementation: {
    className: 'HybridKeyProvider',
    include: '<NitroWebRTCE2EE/HybridKeyProvider.hpp>',
  },
})
@Android({
  language: 'c++',
  implementation: {
    className: 'HybridKeyProvider',
    include: '<NitroWebRTCE2EE/HybridKeyProvider.hpp>',
  },
})
export declare class KeyProvider extends HybridObject {
  public constructor(options: KeyProviderOptions)

  setSharedKey(key: ArrayBuffer, keyIndex: number): void
  setKey(participantId: string, key: ArrayBuffer, keyIndex: number): void
  ratchetSharedKey(keyIndex: number): ArrayBuffer
  ratchetKey(participantId: string, keyIndex: number): ArrayBuffer
  exportSharedKey(keyIndex?: number): ArrayBuffer | undefined
  exportKey(participantId: string, keyIndex: number): ArrayBuffer | undefined
  hasKey(participantId: string, keyIndex: number): boolean
  clearKeys(): void
}
