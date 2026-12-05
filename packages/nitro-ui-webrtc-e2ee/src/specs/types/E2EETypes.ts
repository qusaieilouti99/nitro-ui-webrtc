/**
 * Standard IETF RFC 9605 (SFrame 1.0) AEAD cipher suites.
 * - `AES_256_GCM_SHA512_128` (cipher suite `0x0005`, default): 32-byte key, 12-byte nonce, 16-byte tag, HKDF-SHA512.
 * - `AES_128_GCM_SHA256_128` (cipher suite `0x0004`): 16-byte key, 12-byte nonce, 16-byte tag, HKDF-SHA256.
 */
export type SFrameCipherSuite = 'AES_256_GCM_SHA512_128' | 'AES_128_GCM_SHA256_128'

export interface KeyProviderOptions {
  /** Domain-separation salt mixed into forward key ratcheting. */
  ratchetSalt: string
  /** Number of forward ratchet steps tried automatically when decrypting after key rotation. Defaults to 8 (max 64). */
  ratchetWindowSize?: number
  /** When true, all participants share a common room key ring under key `"__shared__"`. Defaults to false. */
  sharedKeyMode?: boolean
  /** IETF RFC 9605 SFrame 1.0 cipher suite. Defaults to `'AES_256_GCM_SHA512_128'` (`0x0005`). */
  cipherSuite?: SFrameCipherSuite
}

export interface FrameCryptorStats {
  encryptedFrames: number
  decryptedFrames: number
  decryptionFailures: number
  keyRatchets: number
}
