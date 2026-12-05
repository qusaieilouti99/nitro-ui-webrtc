import { describe, expect, it } from 'bun:test'
import {
  _getRetainedMediaCryptorCount,
  attachFrameCryptor,
  attachFrameDecryptor,
  isNativeMediaEncryptionSupported,
  type RtpReceiverLike,
  type RtpSenderLike,
} from '../src/MediaFrameCryptor'
import type { FrameCryptor } from '../src/specs/FrameCryptor.nitro'

function createFakeCryptor(handle: bigint): FrameCryptor {
  return {
    getNativeEncryptorHandle: () => handle,
    getNativeDecryptorHandle: () => handle,
  } as unknown as FrameCryptor
}

describe('MediaFrameCryptor', () => {
  it('refuses cleanly without touching native pointers when stock Chromium lacks bridge hooks', () => {
    let called = false
    const sender: RtpSenderLike = {
      supportsNativeFrameEncryption: false,
      setNativeFrameEncryptor() {
        called = true
      },
    }
    const receiver: RtpReceiverLike = {
      supportsNativeFrameDecryption: false,
      setNativeFrameDecryptor() {
        called = true
      },
    }
    const cryptor = createFakeCryptor(0x1234n)

    expect(isNativeMediaEncryptionSupported(sender)).toBe(false)
    expect(isNativeMediaEncryptionSupported(receiver)).toBe(false)
    expect(() => attachFrameCryptor(sender, cryptor)).toThrow(/NitroFrameCryptorBridge/)
    expect(() => attachFrameDecryptor(receiver, cryptor)).toThrow(/NitroFrameCryptorBridge/)
    expect(called).toBe(false)
  })

  it('attaches and detaches idempotently when bridge hooks are supported', () => {
    const senderPointers: bigint[] = []
    const receiverPointers: bigint[] = []

    const sender: RtpSenderLike = {
      id: 'sender-video-1',
      supportsNativeFrameEncryption: true,
      setNativeFrameEncryptor(ptr) {
        senderPointers.push(ptr)
      },
    }
    const receiver: RtpReceiverLike = {
      id: 'receiver-video-1',
      supportsNativeFrameDecryption: true,
      setNativeFrameDecryptor(ptr) {
        receiverPointers.push(ptr)
      },
    }

    const cryptor = createFakeCryptor(0xdeadbeefn)
    expect(isNativeMediaEncryptionSupported(sender)).toBe(true)
    expect(isNativeMediaEncryptionSupported(receiver)).toBe(true)

    const before = _getRetainedMediaCryptorCount()
    const sHandle = attachFrameCryptor(sender, cryptor)
    const rHandle = attachFrameDecryptor(receiver, cryptor)
    expect(senderPointers).toEqual([0xdeadbeefn])
    expect(receiverPointers).toEqual([0xdeadbeefn])
    expect(_getRetainedMediaCryptorCount()).toEqual({
      senders: before.senders + 1,
      receivers: before.receivers + 1,
    })

    sHandle.detach()
    sHandle.detach() // idempotent
    rHandle.detach()
    rHandle.detach() // idempotent

    expect(senderPointers).toEqual([0xdeadbeefn, 0n])
    expect(receiverPointers).toEqual([0xdeadbeefn, 0n])
    expect(_getRetainedMediaCryptorCount()).toEqual(before)
  })

  it('retains cryptors strongly across ephemeral sender/receiver wrappers and survives detach after close', () => {
    const before = _getRetainedMediaCryptorCount()
    let closed = false

    const makeEphemeralSender = (): RtpSenderLike => ({
      id: 'ephemeral-sender-1',
      supportsNativeFrameEncryption: true,
      setNativeFrameEncryptor(ptr) {
        if (closed && ptr === 0n) {
          throw new Error('RtpSender has been disposed')
        }
      },
    })

    const cryptor1 = createFakeCryptor(0x1111n)
    const cryptor2 = createFakeCryptor(0x2222n)

    const h1 = attachFrameCryptor(makeEphemeralSender(), cryptor1)
    expect(_getRetainedMediaCryptorCount().senders).toBe(before.senders + 1)

    // Re-attaching a new cryptor on a fresh wrapper with the same sender id replaces without leaking.
    const h2 = attachFrameCryptor(makeEphemeralSender(), cryptor2)
    expect(_getRetainedMediaCryptorCount().senders).toBe(before.senders + 1)

    // Detaching stale handle must not evict the newer cryptor, and detaching after close must not throw.
    closed = true
    expect(() => h1.detach()).not.toThrow()
    expect(_getRetainedMediaCryptorCount().senders).toBe(before.senders + 1)
    expect(() => h2.detach()).not.toThrow()
    expect(_getRetainedMediaCryptorCount().senders).toBe(before.senders)
  })

  it('forwards opaque native bridge handle tokens and detaches cleanly with 0n', () => {
    const senderTokens: bigint[] = []
    const receiverTokens: bigint[] = []

    const sender: RtpSenderLike = {
      id: 'sender-opaque-1',
      supportsNativeFrameEncryption: true,
      setNativeFrameEncryptor(token) {
        senderTokens.push(token)
      },
    }
    const receiver: RtpReceiverLike = {
      id: 'receiver-opaque-1',
      supportsNativeFrameDecryption: true,
      setNativeFrameDecryptor(token) {
        receiverTokens.push(token)
      },
    }

    // Opaque registry handle tokens (never raw heap pointers)
    const opaqueToken = 1n
    const cryptor = createFakeCryptor(opaqueToken)
    const sAttachment = attachFrameCryptor(sender, cryptor)
    const rAttachment = attachFrameDecryptor(receiver, cryptor)

    expect(senderTokens).toEqual([1n])
    expect(receiverTokens).toEqual([1n])

    sAttachment.detach()
    rAttachment.detach()

    expect(senderTokens).toEqual([1n, 0n])
    expect(receiverTokens).toEqual([1n, 0n])
  })
})
