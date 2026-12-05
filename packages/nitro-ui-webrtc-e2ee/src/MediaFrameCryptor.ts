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

// Strong retention keyed by stable target ID (or unique attachment token) so ephemeral
// HybridRtpSender / HybridRtpReceiver wrapper GCs never drop the native cryptor prematurely.
const retainedSenderCryptors = new Map<string, FrameCryptor>()
const retainedReceiverCryptors = new Map<string, FrameCryptor>()
// Brief 250ms grace retention on detach for v1 Chromium binaries without native retain/release.
const detachingGraceRefs = new Set<object>()
const DETACH_GRACE_PERIOD_MS = 250
let nextAnonymousAttachmentId = 1

function retainForGracePeriod(cryptor: FrameCryptor): void {
  const schedule = (
    globalThis as unknown as {
      setTimeout?: (fn: () => void, ms: number) => { unref?: () => void } | number
    }
  ).setTimeout
  if (typeof schedule !== 'function') {
    return
  }
  const token = { cryptor }
  detachingGraceRefs.add(token)
  const timer = schedule(() => {
    detachingGraceRefs.delete(token)
  }, DETACH_GRACE_PERIOD_MS)
  if (timer && typeof timer === 'object') {
    timer.unref?.()
  }
}

function makeRetentionKey(prefix: 'sender' | 'receiver', id?: string): string {
  if (id && id.length > 0) {
    return `${prefix}:${id}`
  }
  return `${prefix}:anon:${nextAnonymousAttachmentId++}`
}

/** @internal Exposed for unit tests to verify strong retention lifecycle. */
export function _getRetainedMediaCryptorCount(): { senders: number; receivers: number } {
  return {
    senders: retainedSenderCryptors.size,
    receivers: retainedReceiverCryptors.size,
  }
}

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
 * Strongly retains `cryptor` until `detach()` is called (plus a 250ms grace period for
 * v1 Chromium binaries), so ephemeral `RtpSender` wrapper GC never leaves a dangling pointer.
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

  const key = makeRetentionKey('sender', sender.id)
  const previous = retainedSenderCryptors.get(key)
  if (previous && previous !== cryptor) {
    retainForGracePeriod(previous)
  }
  retainedSenderCryptors.set(key, cryptor)
  sender.setNativeFrameEncryptor(cryptor.getNativeEncryptorHandle())

  let detached = false
  return {
    detach() {
      if (detached) return
      detached = true
      try {
        sender.setNativeFrameEncryptor(0n)
      } catch {
        // Safe to call detach() after PeerConnection.close() or sender disposal.
      }
      if (retainedSenderCryptors.get(key) === cryptor) {
        retainedSenderCryptors.delete(key)
      }
      retainForGracePeriod(cryptor)
    },
  }
}

/**
 * Attaches a `FrameCryptor` to a `PeerConnection` `RtpReceiver` so inbound
 * audio/video frames are decrypted and authenticated in C++20 SFrame AES-256-GCM
 * after SRTP depacketization and before codec decoding.
 *
 * Strongly retains `cryptor` until `detach()` is called (plus a 250ms grace period for
 * v1 Chromium binaries), so ephemeral `RtpReceiver` wrapper GC never leaves a dangling pointer.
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

  const key = makeRetentionKey('receiver', receiver.id)
  const previous = retainedReceiverCryptors.get(key)
  if (previous && previous !== cryptor) {
    retainForGracePeriod(previous)
  }
  retainedReceiverCryptors.set(key, cryptor)
  receiver.setNativeFrameDecryptor(cryptor.getNativeDecryptorHandle())

  let detached = false
  return {
    detach() {
      if (detached) return
      detached = true
      try {
        receiver.setNativeFrameDecryptor(0n)
      } catch {
        // Safe to call detach() after PeerConnection.close() or receiver disposal.
      }
      if (retainedReceiverCryptors.get(key) === cryptor) {
        retainedReceiverCryptors.delete(key)
      }
      retainForGracePeriod(cryptor)
    },
  }
}
