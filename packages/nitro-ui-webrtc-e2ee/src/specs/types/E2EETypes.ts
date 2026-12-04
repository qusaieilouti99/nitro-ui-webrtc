export interface KeyProviderOptions {
  /** Domain-separation salt mixed into HKDF-SHA256 key derivation and ratcheting. */
  ratchetSalt: string
  /** Number of forward ratchet steps tried automatically when decrypting after key rotation. Defaults to 8. */
  ratchetWindowSize?: number
  /** When true, all participants share a common room key ring under key `"__shared__"`. Defaults to false. */
  sharedKeyMode?: boolean
}

export interface FrameCryptorStats {
  encryptedFrames: number
  decryptedFrames: number
  decryptionFailures: number
  keyRatchets: number
}
