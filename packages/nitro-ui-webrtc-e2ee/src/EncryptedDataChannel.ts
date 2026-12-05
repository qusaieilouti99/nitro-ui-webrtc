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
  /**
   * True if the payload was authenticated and decrypted with AES-256-GCM, or arrived as
   * plaintext while local E2EE is explicitly disabled (`enabled === false`).
   * Plaintext arriving while `enabled === true` is ALWAYS reported with `verified: false`.
   */
  verified: boolean
  /** Decrypted UTF-8 text payload when verified. */
  text?: string
  /** Decrypted binary payload when verified (present on decrypted binary/SFrame frames). */
  data?: ArrayBuffer
  /** First 20 wire bytes formatted as hex so UIs can visualize ciphertext vs plaintext. */
  wireHexPreview: string
  /** Total bytes received on the wire. */
  wireBytes: number
  /** Error description if AES-256-GCM authentication, key lookup, or policy check failed. */
  error?: string
}

export interface SendTextResult {
  sent: boolean
  wireHexPreview: string
  wireBytes: number
  encrypted: boolean
}

export type SendBinaryResult = SendTextResult

export interface FrameCryptorPair {
  encryptor: FrameCryptor
  decryptor: FrameCryptor
}

export type FrameCryptorInput = FrameCryptor | FrameCryptorPair

export interface EncryptedDataChannelOptions {
  /** Initial E2EE enabled state. Defaults to `true`. */
  enabled?: boolean
}

function isFrameCryptorPair(input: FrameCryptorInput): input is FrameCryptorPair {
  return (
    typeof input === 'object' &&
    input !== null &&
    'encryptor' in input &&
    'decryptor' in input
  )
}

type TextEncoderLike = { encode(input: string): Uint8Array }
type TextDecoderLike = { decode(input: Uint8Array): string }

const cachedEncoder: TextEncoderLike | undefined =
  typeof (globalThis as { TextEncoder?: new () => TextEncoderLike }).TextEncoder === 'function'
    ? new (globalThis as unknown as { TextEncoder: new () => TextEncoderLike }).TextEncoder()
    : undefined

const cachedDecoder: TextDecoderLike | undefined =
  typeof (globalThis as { TextDecoder?: new () => TextDecoderLike }).TextDecoder === 'function'
    ? new (globalThis as unknown as { TextDecoder: new () => TextDecoderLike }).TextDecoder()
    : undefined

function encodeUtf8Fallback(text: string): Uint8Array {
  const bytes: number[] = []
  for (let i = 0; i < text.length; i++) {
    let code = text.charCodeAt(i)
    if (code >= 0xd800 && code <= 0xdbff && i + 1 < text.length) {
      const low = text.charCodeAt(i + 1)
      if (low >= 0xdc00 && low <= 0xdfff) {
        code = 0x10000 + ((code - 0xd800) << 10) + (low - 0xdc00)
        i++
      } else {
        code = 0xfffd
      }
    } else if (code >= 0xd800 && code <= 0xdfff) {
      code = 0xfffd
    }

    if (code < 0x80) {
      bytes.push(code)
    } else if (code < 0x800) {
      bytes.push(0xc0 | (code >> 6), 0x80 | (code & 0x3f))
    } else if (code < 0x10000) {
      bytes.push(0xe0 | (code >> 12), 0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f))
    } else {
      bytes.push(
        0xf0 | (code >> 18),
        0x80 | ((code >> 12) & 0x3f),
        0x80 | ((code >> 6) & 0x3f),
        0x80 | (code & 0x3f)
      )
    }
  }
  return new Uint8Array(bytes)
}

function decodeUtf8Fallback(bytes: Uint8Array): string {
  let out = ''
  let i = 0
  while (i < bytes.length) {
    const b0 = bytes[i++]
    if (b0 < 0x80) {
      out += String.fromCharCode(b0)
    } else if ((b0 & 0xe0) === 0xc0 && i < bytes.length) {
      const b1 = bytes[i++]
      const cp = ((b0 & 0x1f) << 6) | (b1 & 0x3f)
      out += (b1 & 0xc0) === 0x80 && cp >= 0x80 ? String.fromCharCode(cp) : '\ufffd'
    } else if ((b0 & 0xf0) === 0xe0 && i + 1 < bytes.length) {
      const b1 = bytes[i++]
      const b2 = bytes[i++]
      const cp = ((b0 & 0x0f) << 12) | ((b1 & 0x3f) << 6) | (b2 & 0x3f)
      const valid =
        (b1 & 0xc0) === 0x80 &&
        (b2 & 0xc0) === 0x80 &&
        cp >= 0x800 &&
        !(cp >= 0xd800 && cp <= 0xdfff)
      out += valid ? String.fromCharCode(cp) : '\ufffd'
    } else if ((b0 & 0xf8) === 0xf0 && i + 2 < bytes.length) {
      const b1 = bytes[i++]
      const b2 = bytes[i++]
      const b3 = bytes[i++]
      const cp = ((b0 & 0x07) << 18) | ((b1 & 0x3f) << 12) | ((b2 & 0x3f) << 6) | (b3 & 0x3f)
      const valid =
        (b1 & 0xc0) === 0x80 &&
        (b2 & 0xc0) === 0x80 &&
        (b3 & 0xc0) === 0x80 &&
        cp >= 0x10000 &&
        cp <= 0x10ffff
      if (valid) {
        const offset = cp - 0x10000
        out += String.fromCharCode(0xd800 | (offset >> 10), 0xdc00 | (offset & 0x3ff))
      } else {
        out += '\ufffd'
      }
    } else {
      out += '\ufffd'
    }
  }
  return out
}

export function encodeUtf8(text: string): ArrayBuffer {
  const bytes = cachedEncoder ? cachedEncoder.encode(text) : encodeUtf8Fallback(text)
  if (bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength) {
    return bytes.buffer as ArrayBuffer
  }
  const copy = new Uint8Array(bytes.byteLength)
  copy.set(bytes)
  return copy.buffer
}

export function decodeUtf8(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer)
  return cachedDecoder ? cachedDecoder.decode(bytes) : decodeUtf8Fallback(bytes)
}

function utf8ByteLengthAndPreview(
  text: string,
  maxBytes: number = 20
): { wireBytes: number; wireHexPreview: string } {
  let wireBytes = 0
  const preview: number[] = []
  const pushByte = (b: number) => {
    if (preview.length < maxBytes) {
      preview.push(b)
    }
    wireBytes++
  }

  for (let i = 0; i < text.length; i++) {
    let code = text.charCodeAt(i)
    if (code >= 0xd800 && code <= 0xdbff && i + 1 < text.length) {
      const low = text.charCodeAt(i + 1)
      if (low >= 0xdc00 && low <= 0xdfff) {
        code = 0x10000 + ((code - 0xd800) << 10) + (low - 0xdc00)
        i++
      } else {
        code = 0xfffd
      }
    } else if (code >= 0xd800 && code <= 0xdfff) {
      code = 0xfffd
    }

    if (code < 0x80) {
      pushByte(code)
    } else if (code < 0x800) {
      pushByte(0xc0 | (code >> 6))
      pushByte(0x80 | (code & 0x3f))
    } else if (code < 0x10000) {
      pushByte(0xe0 | (code >> 12))
      pushByte(0x80 | ((code >> 6) & 0x3f))
      pushByte(0x80 | (code & 0x3f))
    } else {
      pushByte(0xf0 | (code >> 18))
      pushByte(0x80 | ((code >> 12) & 0x3f))
      pushByte(0x80 | ((code >> 6) & 0x3f))
      pushByte(0x80 | (code & 0x3f))
    }
  }

  const hex = preview.map((b) => b.toString(16).padStart(2, '0')).join(' ')
  return {
    wireBytes,
    wireHexPreview: wireBytes > maxBytes ? `${hex} …` : hex,
  }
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
 * Accepts either a single `FrameCryptor` (shared-key / unidirectional) or a bidirectional
 * `{ encryptor, decryptor }` pair so per-direction SFrame keys never require double-wrapping
 * a `DataChannel`.
 *
 * Supports live toggling of `enabled` mid-call so peers can switch between plaintext
 * and authenticated AES-256-GCM while rejecting unencrypted plaintext downgrade attacks
 * whenever local E2EE is enabled.
 */
export class EncryptedDataChannel {
  private readonly channel: DataChannelLike
  private readonly encryptor: FrameCryptor
  private readonly decryptor: FrameCryptor
  private counter = 1
  private _enabled = true

  constructor(
    channel: DataChannelLike,
    cryptorOrPair: FrameCryptorInput,
    options: boolean | EncryptedDataChannelOptions = true
  ) {
    this.channel = channel
    if (isFrameCryptorPair(cryptorOrPair)) {
      this.encryptor = cryptorOrPair.encryptor
      this.decryptor = cryptorOrPair.decryptor
    } else {
      this.encryptor = cryptorOrPair
      this.decryptor = cryptorOrPair
    }
    const initialEnabled =
      typeof options === 'boolean' ? options : (options.enabled ?? true)
    this._enabled = initialEnabled
    this.encryptor.enabled = initialEnabled
    if (this.decryptor !== this.encryptor) {
      this.decryptor.enabled = initialEnabled
    }
  }

  get enabled(): boolean {
    return this._enabled
  }

  set enabled(value: boolean) {
    this._enabled = value
    this.encryptor.enabled = value
    if (this.decryptor !== this.encryptor) {
      this.decryptor.enabled = value
    }
  }

  /** Sends text encrypted with C++20 SFrame AES-256-GCM when enabled, or plaintext when disabled. */
  sendText(text: string): SendTextResult {
    if (!this._enabled) {
      const { wireBytes, wireHexPreview } = utf8ByteLengthAndPreview(text)
      const sent = this.channel.sendText(text)
      return {
        sent,
        wireHexPreview,
        wireBytes,
        encrypted: false,
      }
    }
    const plain = encodeUtf8(text)
    const encrypted = this.encryptor.encryptFrame(plain, this.counter++)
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

  /** Sends binary data encrypted with C++20 SFrame when enabled, or raw binary when disabled. */
  sendBinary(data: ArrayBuffer): SendBinaryResult {
    if (!this._enabled) {
      const wireHexPreview = toHexPreview(data)
      const wireBytes = data.byteLength
      const sent = this.channel.sendBinary(data)
      return {
        sent,
        wireHexPreview,
        wireBytes,
        encrypted: false,
      }
    }
    const encrypted = this.encryptor.encryptFrame(data, this.counter++)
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

  /**
   * Asynchronous off-UI-thread variant of `sendText` using `FrameCryptor.encryptFrameAsync`
   * so large DataChannel payloads never block NitroUI's Main/UI thread.
   */
  async sendTextAsync(text: string): Promise<SendTextResult> {
    if (!this._enabled) {
      const { wireBytes, wireHexPreview } = utf8ByteLengthAndPreview(text)
      const sent = this.channel.sendText(text)
      return {
        sent,
        wireHexPreview,
        wireBytes,
        encrypted: false,
      }
    }
    const plain = encodeUtf8(text)
    const encrypted = await this.encryptor.encryptFrameAsync(plain, this.counter++)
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

  /**
   * Asynchronous off-UI-thread variant of `sendBinary` using `FrameCryptor.encryptFrameAsync`
   * so large binary payloads never block NitroUI's Main/UI thread.
   */
  async sendBinaryAsync(data: ArrayBuffer): Promise<SendBinaryResult> {
    if (!this._enabled) {
      const wireHexPreview = toHexPreview(data)
      const wireBytes = data.byteLength
      const sent = this.channel.sendBinary(data)
      return {
        sent,
        wireHexPreview,
        wireBytes,
        encrypted: false,
      }
    }
    const encrypted = await this.encryptor.encryptFrameAsync(data, this.counter++)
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
      const { wireBytes, wireHexPreview } = utf8ByteLengthAndPreview(text)
      if (this._enabled) {
        listener({
          wireEncrypted: false,
          verified: false,
          wireHexPreview,
          wireBytes,
          error: 'Received unencrypted plaintext message while E2EE is ON',
        })
        return
      }
      listener({
        wireEncrypted: false,
        verified: true,
        text,
        wireHexPreview,
        wireBytes,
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
      let plain: ArrayBuffer
      let text: string
      try {
        plain = this.decryptor.decryptFrame(data)
        text = decodeUtf8(plain)
      } catch (err) {
        listener({
          wireEncrypted: true,
          verified: false,
          wireHexPreview: hex,
          wireBytes: data.byteLength,
          error: err instanceof Error ? err.message : String(err),
        })
        return
      }
      listener({
        wireEncrypted: true,
        verified: true,
        text,
        data: plain,
        wireHexPreview: hex,
        wireBytes: data.byteLength,
      })
    })

    return {
      remove: () => {
        textSub.remove()
        binSub.remove()
      },
    }
  }
}
