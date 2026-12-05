import { describe, expect, test } from 'bun:test'
import {
  EncryptedDataChannel,
  decodeUtf8,
  encodeUtf8,
  type DataChannelLike,
  type EncryptedMessageEvent,
} from '../src/EncryptedDataChannel'
import type { FrameCryptor } from '../src/specs/FrameCryptor.nitro'
import type { KeyProviderOptions, SFrameCipherSuite } from '../src/index'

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
  const encrypt = (plaintext: ArrayBuffer, frameCounter: number): ArrayBuffer => {
    const src = new Uint8Array(plaintext)
    const out = new Uint8Array(src.byteLength + 2)
    out[0] = secretByte
    out[1] = frameCounter & 0xff
    for (let i = 0; i < src.byteLength; i++) {
      out[i + 2] = src[i] ^ secretByte
    }
    return out.buffer
  }

  const decrypt = (ciphertext: ArrayBuffer): ArrayBuffer => {
    const src = new Uint8Array(ciphertext)
    if (src.byteLength < 2 || src[0] !== secretByte) {
      throw new Error('AES-256-GCM authentication tag mismatch')
    }
    const out = new Uint8Array(src.byteLength - 2)
    for (let i = 0; i < out.byteLength; i++) {
      out[i] = src[i + 2] ^ secretByte
    }
    return out.buffer
  }

  return {
    participantId: 'room-demo',
    enabled: true,
    keyIndex: 0,
    encryptFrame: encrypt,
    decryptFrame: decrypt,
    encryptFrameAsync: async (plaintext: ArrayBuffer, frameCounter: number) =>
      encrypt(plaintext, frameCounter),
    decryptFrameAsync: async (ciphertext: ArrayBuffer) => decrypt(ciphertext),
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

  test('round-trips UTF-16 surrogate pairs and emojis in both sync and async modes', async () => {
    const [chA, chB] = createMockChannelPair()
    const a = new EncryptedDataChannel(chA, createMockCryptor(0x42), true)
    const b = new EncryptedDataChannel(chB, createMockCryptor(0x42), true)

    const received: EncryptedMessageEvent[] = []
    b.addOnMessageListener((evt) => received.push(evt))

    const emojiMessage = 'E2EE 🔐🚀👨‍👩‍👧‍👦 café 日本語 𝄞'
    expect(decodeUtf8(encodeUtf8(emojiMessage))).toBe(emojiMessage)

    const syncTx = a.sendText(emojiMessage)
    expect(syncTx.sent).toBe(true)
    expect(syncTx.encrypted).toBe(true)
    expect(received[0].verified).toBe(true)
    expect(received[0].text).toBe(emojiMessage)

    const asyncTx = await a.sendTextAsync(emojiMessage)
    expect(asyncTx.sent).toBe(true)
    expect(asyncTx.encrypted).toBe(true)
    expect(received[1].verified).toBe(true)
    expect(received[1].text).toBe(emojiMessage)
  })

  test('rejects unencrypted plaintext downgrade when local E2EE is ON', () => {
    const [chA, chB] = createMockChannelPair()
    const b = new EncryptedDataChannel(chB, createMockCryptor(0x5a), true)

    const receivedB: EncryptedMessageEvent[] = []
    b.addOnMessageListener((evt) => receivedB.push(evt))

    // Attacker or misconfigured peer injects raw plaintext while B has E2EE ON.
    chA.sendText('spoofed plaintext')
    expect(receivedB.length).toBe(1)
    expect(receivedB[0].wireEncrypted).toBe(false)
    expect(receivedB[0].verified).toBe(false)
    expect(receivedB[0].text).toBeUndefined()
    expect(receivedB[0].error).toContain('E2EE is ON')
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

    // A toggles OFF -> sends plaintext (accepted as verified only because B has E2EE OFF)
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

  test('supports bidirectional { encryptor, decryptor } pair for text & binary without double-wrapping', async () => {
    const [chA, chB] = createMockChannelPair()
    const cryptorAtoB_enc = createMockCryptor(0x31)
    const cryptorAtoB_dec = createMockCryptor(0x31)
    const cryptorBtoA_enc = createMockCryptor(0x74)
    const cryptorBtoA_dec = createMockCryptor(0x74)

    const peerA = new EncryptedDataChannel(chA, {
      encryptor: cryptorAtoB_enc,
      decryptor: cryptorBtoA_dec,
    })
    const peerB = new EncryptedDataChannel(
      chB,
      {
        encryptor: cryptorBtoA_enc,
        decryptor: cryptorAtoB_dec,
      },
      { enabled: true }
    )

    const receivedAtA: EncryptedMessageEvent[] = []
    const receivedAtB: EncryptedMessageEvent[] = []
    peerA.addOnMessageListener((evt) => receivedAtA.push(evt))
    peerB.addOnMessageListener((evt) => receivedAtB.push(evt))

    // Bidirectional sync + async text
    const txA = peerA.sendText('from A to B')
    expect(txA.sent).toBe(true)
    expect(txA.encrypted).toBe(true)
    expect(receivedAtB.length).toBe(1)
    expect(receivedAtB[0].verified).toBe(true)
    expect(receivedAtB[0].text).toBe('from A to B')

    const txB = await peerB.sendTextAsync('from B to A 🔐')
    expect(txB.sent).toBe(true)
    expect(txB.encrypted).toBe(true)
    expect(receivedAtA.length).toBe(1)
    expect(receivedAtA[0].verified).toBe(true)
    expect(receivedAtA[0].text).toBe('from B to A 🔐')

    // Bidirectional sync + async binary
    const binA = new Uint8Array([0x00, 0x01, 0xfe, 0xff, 0x42])
    const binTxA = peerA.sendBinary(binA.buffer)
    expect(binTxA.sent).toBe(true)
    expect(binTxA.encrypted).toBe(true)
    expect(receivedAtB.length).toBe(2)
    expect(receivedAtB[1].verified).toBe(true)
    expect(new Uint8Array(receivedAtB[1].data!)).toEqual(binA)

    const binB = new Uint8Array([0xde, 0xad, 0xbe, 0xef, 0x00, 0x99])
    const binTxB = await peerB.sendBinaryAsync(binB.buffer)
    expect(binTxB.sent).toBe(true)
    expect(binTxB.encrypted).toBe(true)
    expect(receivedAtA.length).toBe(2)
    expect(receivedAtA[1].verified).toBe(true)
    expect(new Uint8Array(receivedAtA[1].data!)).toEqual(binB)

    // Toggling enabled stays strictly local and NEVER mutates underlying cryptors
    peerA.enabled = false
    expect(peerA.enabled).toBe(false)
    expect(cryptorAtoB_enc.enabled).toBe(true)
    expect(cryptorBtoA_dec.enabled).toBe(true)
    peerA.enabled = true
    expect(peerA.enabled).toBe(true)
    expect(cryptorAtoB_enc.enabled).toBe(true)
    expect(cryptorBtoA_dec.enabled).toBe(true)

    // Options object `{ enabled: false }` leaves underlying cryptors untouched (protects shared RTP media E2EE)
    const [chC] = createMockChannelPair()
    const encC = createMockCryptor(0x11)
    const decC = createMockCryptor(0x22)
    const peerC = new EncryptedDataChannel(chC, { encryptor: encC, decryptor: decC }, { enabled: false })
    expect(peerC.enabled).toBe(false)
    expect(encC.enabled).toBe(true)
    expect(decC.enabled).toBe(true)

    // Raw binary send while disabled passes through unencrypted
    const rawBinRes = peerC.sendBinary(binA.buffer)
    expect(rawBinRes.encrypted).toBe(false)
    expect(rawBinRes.wireBytes).toBe(binA.byteLength)
    const rawBinAsyncRes = await peerC.sendBinaryAsync(binB.buffer)
    expect(rawBinAsyncRes.encrypted).toBe(false)
    expect(rawBinAsyncRes.wireBytes).toBe(binB.byteLength)
  })

  test('never mutates shared FrameCryptor.enabled on construction or toggling (RTP media safety)', () => {
    const [chA] = createMockChannelPair()
    const sharedMediaCryptor = createMockCryptor(0x99)
    expect(sharedMediaCryptor.enabled).toBe(true)

    // Creating a disabled EncryptedDataChannel must NOT disable RTP media encryption on sharedMediaCryptor
    const dc = new EncryptedDataChannel(chA, sharedMediaCryptor, { enabled: false })
    expect(dc.enabled).toBe(false)
    expect(sharedMediaCryptor.enabled).toBe(true)

    // Toggling DataChannel E2EE ON then OFF must leave sharedMediaCryptor.enabled === true
    dc.enabled = true
    expect(dc.enabled).toBe(true)
    expect(sharedMediaCryptor.enabled).toBe(true)

    dc.enabled = false
    expect(dc.enabled).toBe(false)
    expect(sharedMediaCryptor.enabled).toBe(true)

    // Boolean constructor overload with false also leaves sharedMediaCryptor.enabled === true
    const dcBool = new EncryptedDataChannel(chA, sharedMediaCryptor, false)
    expect(dcBool.enabled).toBe(false)
    expect(sharedMediaCryptor.enabled).toBe(true)

    // Conversely, toggling dc.enabled = true must NOT forcibly enable a disabled cryptor
    sharedMediaCryptor.enabled = false
    dcBool.enabled = true
    expect(dcBool.enabled).toBe(true)
    expect(sharedMediaCryptor.enabled).toBe(false)
  })

  test('exports RFC 9605 SFrame 1.0 cipher suite types for KeyProviderOptions', () => {
    const defaultSuite: SFrameCipherSuite = 'AES_256_GCM_SHA512_128'
    const aes128Suite: SFrameCipherSuite = 'AES_128_GCM_SHA256_128'
    const optsDefault: KeyProviderOptions = {
      ratchetSalt: 'rfc9605-chat-v1',
      cipherSuite: defaultSuite,
    }
    const opts128: KeyProviderOptions = {
      ratchetSalt: 'rfc9605-chat-v1',
      cipherSuite: aes128Suite,
    }
    expect(optsDefault.cipherSuite).toBe('AES_256_GCM_SHA512_128')
    expect(opts128.cipherSuite).toBe('AES_128_GCM_SHA256_128')
  })
})
