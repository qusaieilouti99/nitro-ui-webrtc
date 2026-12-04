import { describe, expect, it } from 'bun:test'
import {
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
      supportsNativeFrameEncryption: true,
      setNativeFrameEncryptor(ptr) {
        senderPointers.push(ptr)
      },
    }
    const receiver: RtpReceiverLike = {
      supportsNativeFrameDecryption: true,
      setNativeFrameDecryptor(ptr) {
        receiverPointers.push(ptr)
      },
    }

    const cryptor = createFakeCryptor(0xdeadbeefn)
    expect(isNativeMediaEncryptionSupported(sender)).toBe(true)
    expect(isNativeMediaEncryptionSupported(receiver)).toBe(true)

    const sHandle = attachFrameCryptor(sender, cryptor)
    const rHandle = attachFrameDecryptor(receiver, cryptor)
    expect(senderPointers).toEqual([0xdeadbeefn])
    expect(receiverPointers).toEqual([0xdeadbeefn])

    sHandle.detach()
    sHandle.detach() // idempotent
    rHandle.detach()
    rHandle.detach() // idempotent

    expect(senderPointers).toEqual([0xdeadbeefn, 0n])
    expect(receiverPointers).toEqual([0xdeadbeefn, 0n])
  })
})
