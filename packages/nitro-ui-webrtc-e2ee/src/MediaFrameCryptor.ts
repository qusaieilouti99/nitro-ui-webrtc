import type { Int64 } from 'nitro-core'
import type { FrameCryptor } from './specs/FrameCryptor.nitro'

export interface RtpSenderLike {
  readonly id?: string
  readonly supportsNativeFrameEncryption: boolean
  setNativeFrameEncryptor(nativePointer: Int64): void
}

export interface RtpReceiverLike {
  readonly id?: string
  readonly supportsNativeFrameDecryption: boolean
  setNativeFrameDecryptor(nativePointer: Int64): void
}

export interface MediaCryptorAttachment {
  /** Detaches the cryptor from the underlying RtpSender or RtpReceiver (idempotent). */
  detach(): void
}

const retainedSenderCryptors = new WeakMap<RtpSenderLike, FrameCryptor>()
const retainedReceiverCryptors = new WeakMap<RtpReceiverLike, FrameCryptor>()

/**
 * Returns true if the linked Chromium WebRTC binary supports attaching
 * `nitro-ui-webrtc-e2ee` directly to native RTP senders and receivers.
 */
export function isNativeMediaEncryptionSupported(
  target: RtpSenderLike | RtpReceiverLike
): boolean {
  if ('supportsNativeFrameEncryption' in target) {
    return target.supportsNativeFrameEncryption
  }
  return target.supportsNativeFrameDecryption
}

/**
 * Attaches a `FrameCryptor` to a `PeerConnection` `RtpSender` so outbound encoded
 * audio/video frames are encrypted in C++20 SFrame AES-256-GCM before SRTP packetization.
 *
 * Retains a strong reference to `cryptor` until `detach()` is called so the native
 * media thread never sees a dangling pointer.
 */
export function attachFrameCryptor(
  sender: RtpSenderLike,
  cryptor: FrameCryptor
): MediaCryptorAttachment {
  if (!sender.supportsNativeFrameEncryption) {
    throw new Error(
      'Native RTP media frame encryption is not available in this Chromium WebRTC build. ' +
        'Link the custom Chromium binary built with engine/patches/ (NitroFrameCryptorBridge hooks), ' +
        'or use EncryptedDataChannel for E2EE messaging on stock Chromium builds.'
    )
  }

  retainedSenderCryptors.set(sender, cryptor)
  sender.setNativeFrameEncryptor(cryptor.getNativeEncryptorHandle())

  let detached = false
  return {
    detach() {
      if (detached) return
      detached = true
      sender.setNativeFrameEncryptor(0n)
      if (retainedSenderCryptors.get(sender) === cryptor) {
        retainedSenderCryptors.delete(sender)
      }
    },
  }
}

/**
 * Attaches a `FrameCryptor` to a `PeerConnection` `RtpReceiver` so inbound
 * audio/video frames are decrypted and authenticated in C++20 SFrame AES-256-GCM
 * after SRTP depacketization and before codec decoding.
 *
 * Retains a strong reference to `cryptor` until `detach()` is called so the native
 * media thread never sees a dangling pointer.
 */
export function attachFrameDecryptor(
  receiver: RtpReceiverLike,
  cryptor: FrameCryptor
): MediaCryptorAttachment {
  if (!receiver.supportsNativeFrameDecryption) {
    throw new Error(
      'Native RTP media frame decryption is not available in this Chromium WebRTC build. ' +
        'Link the custom Chromium binary built with engine/patches/ (NitroFrameCryptorBridge hooks), ' +
        'or use EncryptedDataChannel for E2EE messaging on stock Chromium builds.'
    )
  }

  retainedReceiverCryptors.set(receiver, cryptor)
  receiver.setNativeFrameDecryptor(cryptor.getNativeDecryptorHandle())

  let detached = false
  return {
    detach() {
      if (detached) return
      detached = true
      receiver.setNativeFrameDecryptor(0n)
      if (retainedReceiverCryptors.get(receiver) === cryptor) {
        retainedReceiverCryptors.delete(receiver)
      }
    },
  }
}
