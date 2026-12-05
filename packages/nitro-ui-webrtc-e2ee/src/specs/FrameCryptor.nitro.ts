import { Android, iOS, type HybridObject, type Int64 } from 'nitro-core'
import type { KeyProvider } from './KeyProvider.nitro'
import type { FrameCryptorStats } from './types/E2EETypes'

export * from '#nitro/FrameCryptor'

/**
 * Shared C++20 SFrame / AES-256-GCM frame encryptor & decryptor.
 * Runs identically on iOS and Android with zero GC overhead and zero platform bridging.
 */
@iOS({
  language: 'c++',
  implementation: {
    className: 'HybridFrameCryptor',
    include: '<NitroWebRTCE2EE/HybridFrameCryptor.hpp>',
  },
})
@Android({
  language: 'c++',
  implementation: {
    className: 'HybridFrameCryptor',
    include: '<NitroWebRTCE2EE/HybridFrameCryptor.hpp>',
  },
})
export declare class FrameCryptor extends HybridObject {
  public constructor(participantId: string, keyProvider: KeyProvider)

  readonly participantId: string
  enabled: boolean
  keyIndex: number

  /** Encrypts a frame buffer using SFrame framing + AES-256-GCM (16-byte authentication tag). */
  encryptFrame(plaintext: ArrayBuffer, frameCounter: number): ArrayBuffer

  /** Decrypts and authenticates an SFrame AES-256-GCM frame buffer. Throws on tampering or wrong key. */
  decryptFrame(ciphertext: ArrayBuffer): ArrayBuffer

  /**
   * Asynchronous off-UI-thread variant of `encryptFrame` for large DataChannel payloads so
   * NitroUI's single Main/UI thread never blocks during encryption.
   */
  encryptFrameAsync(plaintext: ArrayBuffer, frameCounter: number): Promise<ArrayBuffer>

  /**
   * Asynchronous off-UI-thread variant of `decryptFrame` for large DataChannel payloads so
   * NitroUI's single Main/UI thread never blocks during decryption or ratchet search.
   */
  decryptFrameAsync(ciphertext: ArrayBuffer): Promise<ArrayBuffer>

  /** Native C++ pointer handle for attaching to `RtpSender.setNativeFrameEncryptor(...)`. */
  getNativeEncryptorHandle(): Int64

  /** Native C++ pointer handle for attaching to `RtpReceiver.setNativeFrameDecryptor(...)`. */
  getNativeDecryptorHandle(): Int64

  /**
   * Opaque native handle for attaching outbound SFrame encryption to
   * `RtpSender.setNativeFrameTransformer(...)` (Chromium M159+ `FrameTransformerInterface`).
   */
  getNativeEncryptorTransformerHandle(): Int64

  /**
   * Opaque native handle for attaching inbound SFrame decryption to
   * `RtpReceiver.setNativeFrameTransformer(...)` (Chromium M159+ `FrameTransformerInterface`).
   */
  getNativeDecryptorTransformerHandle(): Int64

  getStats(): FrameCryptorStats
  resetStats(): void
}
