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

function createFakeCryptor(
  handle: bigint,
  encryptTransformerHandle: bigint = handle + 0x1000n,
  decryptTransformerHandle: bigint = handle + 0x2000n
): FrameCryptor {
  return {
    getNativeEncryptorHandle: () => handle,
    getNativeDecryptorHandle: () => handle,
    getNativeEncryptorTransformerHandle: () => encryptTransformerHandle,
    getNativeDecryptorTransformerHandle: () => decryptTransformerHandle,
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

  it('retains cryptors strongly per attachment, replaces cleanly on same sender, and survives detach after close', () => {
    const before = _getRetainedMediaCryptorCount()
    let closed = false
    const calls: bigint[] = []

    const sender: RtpSenderLike = {
      id: 'ephemeral-sender-1',
      supportsNativeFrameEncryption: true,
      setNativeFrameEncryptor(ptr) {
        calls.push(ptr)
        if (closed && ptr === 0n) {
          throw new Error('RtpSender has been disposed')
        }
      },
    }

    const cryptor1 = createFakeCryptor(0x1111n)
    const cryptor2 = createFakeCryptor(0x2222n)

    const h1 = attachFrameCryptor(sender, cryptor1)
    expect(_getRetainedMediaCryptorCount().senders).toBe(before.senders + 1)

    // Re-attaching a new cryptor on the same sender replaces without leaking.
    const h2 = attachFrameCryptor(sender, cryptor2)
    expect(_getRetainedMediaCryptorCount().senders).toBe(before.senders + 1)

    // Detaching stale handle must neither clobber the active encryptor nor evict the newer cryptor.
    expect(() => h1.detach()).not.toThrow()
    expect(calls).toEqual([0x1111n, 0x2222n])
    expect(_getRetainedMediaCryptorCount().senders).toBe(before.senders + 1)

    // Detaching after close must not throw and still releases retention.
    closed = true
    expect(() => h2.detach()).not.toThrow()
    expect(calls).toEqual([0x1111n, 0x2222n, 0n])
    expect(_getRetainedMediaCryptorCount().senders).toBe(before.senders)
  })

  it('does not collide when two PeerConnections share a track with identical sender/receiver IDs', () => {
    const before = _getRetainedMediaCryptorCount()
    const pc1SenderCalls: bigint[] = []
    const pc2SenderCalls: bigint[] = []
    const pc1ReceiverCalls: bigint[] = []
    const pc2ReceiverCalls: bigint[] = []

    const pc1Sender: RtpSenderLike = {
      id: 'shared-camera-track-1',
      supportsNativeFrameEncryption: true,
      setNativeFrameEncryptor(ptr) {
        pc1SenderCalls.push(ptr)
      },
    }
    const pc2Sender: RtpSenderLike = {
      id: 'shared-camera-track-1',
      supportsNativeFrameEncryption: true,
      setNativeFrameEncryptor(ptr) {
        pc2SenderCalls.push(ptr)
      },
    }

    const pc1Receiver: RtpReceiverLike = {
      id: 'shared-remote-track-1',
      supportsNativeFrameDecryption: true,
      setNativeFrameDecryptor(ptr) {
        pc1ReceiverCalls.push(ptr)
      },
    }
    const pc2Receiver: RtpReceiverLike = {
      id: 'shared-remote-track-1',
      supportsNativeFrameDecryption: true,
      setNativeFrameDecryptor(ptr) {
        pc2ReceiverCalls.push(ptr)
      },
    }

    const cryptorA = createFakeCryptor(0xa001n)
    const cryptorB = createFakeCryptor(0xb002n)

    const s1 = attachFrameCryptor(pc1Sender, cryptorA)
    const s2 = attachFrameCryptor(pc2Sender, cryptorB)
    const r1 = attachFrameDecryptor(pc1Receiver, cryptorA)
    const r2 = attachFrameDecryptor(pc2Receiver, cryptorB)

    // Both PeerConnections retain their cryptors independently despite identical IDs.
    expect(_getRetainedMediaCryptorCount()).toEqual({
      senders: before.senders + 2,
      receivers: before.receivers + 2,
    })

    // Detaching pc1 leaves pc2's cryptors strongly retained and untouched.
    s1.detach()
    r1.detach()
    expect(pc1SenderCalls).toEqual([0xa001n, 0n])
    expect(pc2SenderCalls).toEqual([0xb002n])
    expect(pc1ReceiverCalls).toEqual([0xa001n, 0n])
    expect(pc2ReceiverCalls).toEqual([0xb002n])
    expect(_getRetainedMediaCryptorCount()).toEqual({
      senders: before.senders + 1,
      receivers: before.receivers + 1,
    })

    s2.detach()
    r2.detach()
    expect(pc2SenderCalls).toEqual([0xb002n, 0n])
    expect(pc2ReceiverCalls).toEqual([0xb002n, 0n])
    expect(_getRetainedMediaCryptorCount()).toEqual(before)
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

  it('prefers Chromium M159 FrameTransformerInterface when supported and detaches with 0n', () => {
    const legacySenderCalls: bigint[] = []
    const legacyReceiverCalls: bigint[] = []
    const transformerSenderCalls: bigint[] = []
    const transformerReceiverCalls: bigint[] = []

    const sender: RtpSenderLike = {
      id: 'sender-m159-1',
      supportsNativeFrameEncryption: true,
      supportsNativeFrameTransform: true,
      setNativeFrameEncryptor(ptr) {
        legacySenderCalls.push(ptr)
      },
      setNativeFrameTransformer(handle) {
        transformerSenderCalls.push(handle)
      },
    }
    const receiver: RtpReceiverLike = {
      id: 'receiver-m159-1',
      supportsNativeFrameDecryption: false,
      supportsNativeFrameTransform: true,
      setNativeFrameDecryptor(ptr) {
        legacyReceiverCalls.push(ptr)
      },
      setNativeFrameTransformer(handle) {
        transformerReceiverCalls.push(handle)
      },
    }

    expect(isNativeMediaEncryptionSupported(sender)).toBe(true)
    expect(isNativeMediaEncryptionSupported(receiver)).toBe(true)

    const before = _getRetainedMediaCryptorCount()
    const cryptor = createFakeCryptor(10n, 101n, 202n)
    const sAttachment = attachFrameCryptor(sender, cryptor)
    const rAttachment = attachFrameDecryptor(receiver, cryptor)

    expect(transformerSenderCalls).toEqual([101n])
    expect(transformerReceiverCalls).toEqual([202n])
    expect(legacySenderCalls).toEqual([])
    expect(legacyReceiverCalls).toEqual([])
    expect(_getRetainedMediaCryptorCount()).toEqual({
      senders: before.senders + 1,
      receivers: before.receivers + 1,
    })

    sAttachment.detach()
    sAttachment.detach() // idempotent
    rAttachment.detach()
    rAttachment.detach() // idempotent

    expect(transformerSenderCalls).toEqual([101n, 0n])
    expect(transformerReceiverCalls).toEqual([202n, 0n])
    expect(legacySenderCalls).toEqual([])
    expect(legacyReceiverCalls).toEqual([])
    expect(_getRetainedMediaCryptorCount()).toEqual(before)
  })

  it('falls back to legacy FrameEncryptor/FrameDecryptor when supportsNativeFrameTransform is false', () => {
    const legacySenderCalls: bigint[] = []
    const legacyReceiverCalls: bigint[] = []
    const transformerSenderCalls: bigint[] = []
    const transformerReceiverCalls: bigint[] = []

    const sender: RtpSenderLike = {
      id: 'sender-m150-fallback',
      supportsNativeFrameEncryption: true,
      supportsNativeFrameTransform: false,
      setNativeFrameEncryptor(ptr) {
        legacySenderCalls.push(ptr)
      },
      setNativeFrameTransformer(handle) {
        transformerSenderCalls.push(handle)
      },
    }
    const receiver: RtpReceiverLike = {
      id: 'receiver-m150-fallback',
      supportsNativeFrameDecryption: true,
      supportsNativeFrameTransform: false,
      setNativeFrameDecryptor(ptr) {
        legacyReceiverCalls.push(ptr)
      },
      setNativeFrameTransformer(handle) {
        transformerReceiverCalls.push(handle)
      },
    }

    expect(isNativeMediaEncryptionSupported(sender)).toBe(true)
    expect(isNativeMediaEncryptionSupported(receiver)).toBe(true)

    const cryptor = createFakeCryptor(42n, 1042n, 2042n)
    const sAttachment = attachFrameCryptor(sender, cryptor)
    const rAttachment = attachFrameDecryptor(receiver, cryptor)

    expect(legacySenderCalls).toEqual([42n])
    expect(legacyReceiverCalls).toEqual([42n])
    expect(transformerSenderCalls).toEqual([])
    expect(transformerReceiverCalls).toEqual([])

    sAttachment.detach()
    rAttachment.detach()

    expect(legacySenderCalls).toEqual([42n, 0n])
    expect(legacyReceiverCalls).toEqual([42n, 0n])
    expect(transformerSenderCalls).toEqual([])
    expect(transformerReceiverCalls).toEqual([])
  })

  it('uses FrameEncryptor/FrameDecryptor (not FrameTransformer) when requiresFrameEncryption is true', () => {
    const legacySenderCalls: bigint[] = []
    const legacyReceiverCalls: bigint[] = []
    const transformerSenderCalls: bigint[] = []
    const transformerReceiverCalls: bigint[] = []

    const sender: RtpSenderLike = {
      id: 'sender-require-enc',
      supportsNativeFrameEncryption: true,
      supportsNativeFrameTransform: true,
      requiresFrameEncryption: true,
      setNativeFrameEncryptor(ptr) {
        legacySenderCalls.push(ptr)
      },
      setNativeFrameTransformer(handle) {
        transformerSenderCalls.push(handle)
      },
    }
    const receiver: RtpReceiverLike = {
      id: 'receiver-require-enc',
      supportsNativeFrameDecryption: true,
      supportsNativeFrameTransform: true,
      requiresFrameEncryption: true,
      setNativeFrameDecryptor(ptr) {
        legacyReceiverCalls.push(ptr)
      },
      setNativeFrameTransformer(handle) {
        transformerReceiverCalls.push(handle)
      },
    }

    expect(isNativeMediaEncryptionSupported(sender)).toBe(true)
    expect(isNativeMediaEncryptionSupported(receiver)).toBe(true)

    const cryptor = createFakeCryptor(77n, 1077n, 2077n)
    const sAttachment = attachFrameCryptor(sender, cryptor)
    const rAttachment = attachFrameDecryptor(receiver, cryptor)

    expect(legacySenderCalls).toEqual([77n])
    expect(legacyReceiverCalls).toEqual([77n])
    expect(transformerSenderCalls).toEqual([])
    expect(transformerReceiverCalls).toEqual([])

    sAttachment.detach()
    rAttachment.detach()

    expect(legacySenderCalls).toEqual([77n, 0n])
    expect(legacyReceiverCalls).toEqual([77n, 0n])
    expect(transformerSenderCalls).toEqual([])
    expect(transformerReceiverCalls).toEqual([])
  })
})
