import type { FrameCryptor } from './specs/FrameCryptor.nitro'

export interface DataChannelLike {
  readonly label: string
  readonly readyState: string
  sendText(text: string): boolean
  sendBinary(data: ArrayBuffer): boolean
  addOnTextMessageListener(listener: (text: string) => void): { remove: () => void }
  addOnBinaryMessageListener(listener: (data: ArrayBuffer) => void): { remove: () => void }
}

export interface EncryptedMessageEvent {
  /** True if the incoming packet arrived as an SFrame AES-256-GCM binary frame. */
  wireEncrypted: boolean
  /** True if the payload was successfully authenticated and decrypted (or arrived as plaintext). */
  verified: boolean
  /** Decrypted UTF-8 text payload when verified. */
  text?: string
  /** First 20 wire bytes formatted as hex so UIs can visualize ciphertext vs plaintext. */
  wireHexPreview: string
  /** Total bytes received on the wire. */
  wireBytes: number
  /** Error description if AES-256-GCM authentication or key lookup failed. */
  error?: string
}

function encodeUtf8(text: string): ArrayBuffer {
  const bytes: number[] = []
  for (let i = 0; i < text.length; i++) {
    let code = text.charCodeAt(i)
    if (code < 0x80) {
      bytes.push(code)
    } else if (code < 0x800) {
      bytes.push(0xc0 | (code >> 6), 0x80 | (code & 0x3f))
    } else {
      bytes.push(0xe0 | (code >> 12), 0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f))
    }
  }
  const buf = new ArrayBuffer(bytes.length)
  new Uint8Array(buf).set(bytes)
  return buf
}

function decodeUtf8(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer)
  let out = ''
  let i = 0
  while (i < bytes.length) {
    const b0 = bytes[i++]
    if (b0 < 0x80) {
      out += String.fromCharCode(b0)
    } else if ((b0 & 0xe0) === 0xc0 && i < bytes.length) {
      const b1 = bytes[i++]
      out += String.fromCharCode(((b0 & 0x1f) << 6) | (b1 & 0x3f))
    } else if ((b0 & 0xf0) === 0xe0 && i + 1 < bytes.length) {
      const b1 = bytes[i++]
      const b2 = bytes[i++]
      out += String.fromCharCode(((b0 & 0x0f) << 12) | ((b1 & 0x3f) << 6) | (b2 & 0x3f))
    } else {
      out += '?'
    }
  }
  return out
}

function toHexPreview(buffer: ArrayBuffer, maxBytes: number = 20): string {
  const bytes = new Uint8Array(buffer)
  const limit = Math.min(bytes.length, maxBytes)
  const parts: string[] = []
  for (let i = 0; i < limit; i++) {
    parts.push(bytes[i].toString(16).padStart(2, '0'))
  }
  return bytes.length > maxBytes ? `${parts.join(' ')} …` : parts.join(' ')
}

/**
 * High-level E2EE DataChannel wrapper combining any `nitro-ui-webrtc` `DataChannel`
 * with the shared C++20 `FrameCryptor` (SFrame + AES-256-GCM + HKDF auto-ratcheting).
 *
 * Supports live toggling of `enabled` mid-call so peers can switch between plaintext
 * and authenticated AES-256-GCM seamlessly.
 */
export class EncryptedDataChannel {
  private readonly channel: DataChannelLike
  private readonly cryptor: FrameCryptor
  private counter = 1
  private _enabled = true

  constructor(channel: DataChannelLike, cryptor: FrameCryptor, enabled: boolean = true) {
    this.channel = channel
    this.cryptor = cryptor
    this._enabled = enabled
    this.cryptor.enabled = enabled
  }

  get enabled(): boolean {
    return this._enabled
  }

  set enabled(value: boolean) {
    this._enabled = value
    this.cryptor.enabled = value
  }

  /** Sends text encrypted with C++20 SFrame AES-256-GCM when enabled, or plaintext when disabled. */
  sendText(text: string): { sent: boolean; wireHexPreview: string; wireBytes: number; encrypted: boolean } {
    if (!this._enabled) {
      const raw = encodeUtf8(text)
      const sent = this.channel.sendText(text)
      return {
        sent,
        wireHexPreview: toHexPreview(raw),
        wireBytes: raw.byteLength,
        encrypted: false,
      }
    }
    const plain = encodeUtf8(text)
    const encrypted = this.cryptor.encryptFrame(plain, this.counter++)
    const wireHexPreview = toHexPreview(encrypted)
    const wireBytes = encrypted.byteLength
    const sent = this.channel.sendBinary(encrypted)
    return {
      sent,
      wireHexPreview,
      wireBytes,
      encrypted: true,
    }
  }

  addOnMessageListener(listener: (event: EncryptedMessageEvent) => void): { remove: () => void } {
    const textSub = this.channel.addOnTextMessageListener((text) => {
      const raw = encodeUtf8(text)
      listener({
        wireEncrypted: false,
        verified: true,
        text,
        wireHexPreview: toHexPreview(raw),
        wireBytes: raw.byteLength,
      })
    })

    const binSub = this.channel.addOnBinaryMessageListener((data) => {
      const hex = toHexPreview(data)
      if (!this._enabled) {
        listener({
          wireEncrypted: true,
          verified: false,
          wireHexPreview: hex,
          wireBytes: data.byteLength,
          error: 'Received E2EE SFrame ciphertext while local E2EE is OFF',
        })
        return
      }
      try {
        const plain = this.cryptor.decryptFrame(data)
        listener({
          wireEncrypted: true,
          verified: true,
          text: decodeUtf8(plain),
          wireHexPreview: hex,
          wireBytes: data.byteLength,
        })
      } catch (err) {
        listener({
          wireEncrypted: true,
          verified: false,
          wireHexPreview: hex,
          wireBytes: data.byteLength,
          error: err instanceof Error ? err.message : String(err),
        })
      }
    })

    return {
      remove: () => {
        textSub.remove()
        binSub.remove()
      },
    }
  }
}
