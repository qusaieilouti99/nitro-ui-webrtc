import { describe, expect, test } from 'bun:test'
import {
  EncryptedDataChannel,
  type DataChannelLike,
  type EncryptedMessageEvent,
} from '../src/EncryptedDataChannel'
import type { FrameCryptor } from '../src/specs/FrameCryptor.nitro'

function createMockChannelPair(): [DataChannelLike, DataChannelLike] {
  const aText = new Set<(text: string) => void>()
  const aBin = new Set<(data: ArrayBuffer) => void>()
  const bText = new Set<(text: string) => void>()
  const bBin = new Set<(data: ArrayBuffer) => void>()

  const chanA: DataChannelLike = {
    label: 'e2ee-test',
    readyState: 'open',
    sendText(text) {
      for (const fn of bText) fn(text)
      return true
    },
    sendBinary(data) {
      for (const fn of bBin) fn(data.slice(0))
      return true
    },
    addOnTextMessageListener(fn) {
      aText.add(fn)
      return { remove: () => aText.delete(fn) }
    },
    addOnBinaryMessageListener(fn) {
      aBin.add(fn)
      return { remove: () => aBin.delete(fn) }
    },
  }

  const chanB: DataChannelLike = {
    label: 'e2ee-test',
    readyState: 'open',
    sendText(text) {
      for (const fn of aText) fn(text)
      return true
    },
    sendBinary(data) {
      for (const fn of aBin) fn(data.slice(0))
      return true
    },
    addOnTextMessageListener(fn) {
      bText.add(fn)
      return { remove: () => bText.delete(fn) }
    },
    addOnBinaryMessageListener(fn) {
      bBin.add(fn)
      return { remove: () => bBin.delete(fn) }
    },
  }

  return [chanA, chanB]
}

function createMockCryptor(secretByte: number): FrameCryptor {
  return {
    participantId: 'room-demo',
    enabled: true,
    keyIndex: 0,
    encryptFrame(plaintext: ArrayBuffer, frameCounter: number): ArrayBuffer {
      const src = new Uint8Array(plaintext)
      const out = new Uint8Array(src.byteLength + 2)
      out[0] = secretByte
      out[1] = frameCounter & 0xff
      for (let i = 0; i < src.byteLength; i++) {
        out[i + 2] = src[i] ^ secretByte
      }
      return out.buffer
    },
    decryptFrame(ciphertext: ArrayBuffer): ArrayBuffer {
      const src = new Uint8Array(ciphertext)
      if (src.byteLength < 2 || src[0] !== secretByte) {
        throw new Error('AES-256-GCM authentication tag mismatch')
      }
      const out = new Uint8Array(src.byteLength - 2)
      for (let i = 0; i < out.byteLength; i++) {
        out[i] = src[i + 2] ^ secretByte
      }
      return out.buffer
    },
  } as unknown as FrameCryptor
}

describe('EncryptedDataChannel', () => {
  test('encrypts and verifies messages when both peers have E2EE enabled', () => {
    const [chA, chB] = createMockChannelPair()
    const a = new EncryptedDataChannel(chA, createMockCryptor(0x5a), true)
    const b = new EncryptedDataChannel(chB, createMockCryptor(0x5a), true)

    const received: EncryptedMessageEvent[] = []
    b.addOnMessageListener((evt) => received.push(evt))

    const tx = a.sendText('hello nitro-ui')
    expect(tx.sent).toBe(true)
    expect(tx.encrypted).toBe(true)
    expect(received.length).toBe(1)
    expect(received[0].wireEncrypted).toBe(true)
    expect(received[0].verified).toBe(true)
    expect(received[0].text).toBe('hello nitro-ui')
  })

  test('handles mid-call E2EE toggle OFF/ON and detects mismatched keys', () => {
    const [chA, chB] = createMockChannelPair()
    const a = new EncryptedDataChannel(chA, createMockCryptor(0x5a), true)
    const b = new EncryptedDataChannel(chB, createMockCryptor(0x5a), false)

    const receivedB: EncryptedMessageEvent[] = []
    b.addOnMessageListener((evt) => receivedB.push(evt))

    // A sends encrypted while B has E2EE OFF -> B sees locked ciphertext
    a.sendText('secret')
    expect(receivedB[0].wireEncrypted).toBe(true)
    expect(receivedB[0].verified).toBe(false)
    expect(receivedB[0].error).toContain('E2EE is OFF')

    // A toggles OFF -> sends plaintext
    a.enabled = false
    a.sendText('plain')
    expect(receivedB[1].wireEncrypted).toBe(false)
    expect(receivedB[1].verified).toBe(true)
    expect(receivedB[1].text).toBe('plain')

    // Mismatched key -> fails auth
    const [chC, chD] = createMockChannelPair()
    const c = new EncryptedDataChannel(chC, createMockCryptor(0xaa), true)
    const d = new EncryptedDataChannel(chD, createMockCryptor(0xbb), true)
    const receivedD: EncryptedMessageEvent[] = []
    d.addOnMessageListener((evt) => receivedD.push(evt))
    c.sendText('tampered')
    expect(receivedD[0].wireEncrypted).toBe(true)
    expect(receivedD[0].verified).toBe(false)
    expect(receivedD[0].error).toContain('authentication tag mismatch')
  })
})
