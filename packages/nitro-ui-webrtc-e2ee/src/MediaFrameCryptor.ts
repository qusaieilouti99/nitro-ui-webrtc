import type { Int64 } from 'nitro-core'
import type { FrameCryptor } from './specs/FrameCryptor.nitro'

export interface RtpSenderLike {
  readonly id?: string
  readonly supportsNativeFrameEncryption: boolean
  readonly supportsNativeFrameTransform?: boolean
  setNativeFrameEncryptor(nativePointer: Int64): void
  setNativeFrameTransformer?(handle: Int64): void
}

export interface RtpReceiverLike {
  readonly id?: string
  readonly supportsNativeFrameDecryption: boolean
  readonly supportsNativeFrameTransform?: boolean
  setNativeFrameDecryptor(nativePointer: Int64): void
  setNativeFrameTransformer?(handle: Int64): void
}

export interface MediaCryptorAttachment {
  /** Detaches the cryptor from the underlying RtpSender or RtpReceiver (idempotent). */
  detach(): void
}

// Strong retention keyed by unique per-attachment Symbol tokens so two PeerConnections
// sharing the same local track (and thus identical RtpSender.id) never collide or evict
// each other's cryptor, while still keeping cryptors strongly retained across ephemeral
// HybridRtpSender / HybridRtpReceiver wrapper GCs until detach().
const retainedSenderCryptors = new Map<symbol, FrameCryptor>()
const retainedReceiverCryptors = new Map<symbol, FrameCryptor>()
// Tracks the active attachment token per live sender/receiver object so re-attaching on
// the same object replaces cleanly without leaking or letting a stale handle clobber the
// newer attachment on detach().
const activeSenderTokens = new WeakMap<RtpSenderLike, symbol>()
const activeReceiverTokens = new WeakMap<RtpReceiverLike, symbol>()
// Brief 250ms grace retention on detach for v1 Chromium binaries without native retain/release.
const detachingGraceRefs = new Set<object>()
const DETACH_GRACE_PERIOD_MS = 250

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
  if (target.supportsNativeFrameTransform === true) {
    return true
  }
  if ('supportsNativeFrameEncryption' in target) {
    return target.supportsNativeFrameEncryption === true
  }
  return target.supportsNativeFrameDecryption === true
}

/**
 * Attaches a `FrameCryptor` to a `PeerConnection` `RtpSender` so outbound encoded
 * audio/video frames are encrypted in C++20 SFrame AES-256-GCM before SRTP packetization.
 *
 * Prefers Chromium M159+ `webrtc::FrameTransformerInterface` (`setNativeFrameTransformer`)
 * when available for exact codec/keyframe metadata, falling back to `setNativeFrameEncryptor`
 * on older Chromium M150 binaries.
 *
 * Strongly retains `cryptor` until `detach()` is called (plus a 250ms grace period for
 * v1 Chromium binaries), so ephemeral `RtpSender` wrapper GC never leaves a dangling pointer.
 */
export function attachFrameCryptor(
  sender: RtpSenderLike,
  cryptor: FrameCryptor
): MediaCryptorAttachment {
  const useFrameTransformer =
    sender.supportsNativeFrameTransform === true &&
    typeof sender.setNativeFrameTransformer === 'function'

  if (!useFrameTransformer && !sender.supportsNativeFrameEncryption) {
    throw new Error(
      'Native RTP media frame encryption is not available in this Chromium WebRTC build. ' +
        'Link the nitro-ui-webrtc-xcframework Chromium engine binary (NitroEncodedFrameTransformerBridge / NitroFrameCryptorBridge hooks), ' +
        'or use EncryptedDataChannel for E2EE messaging on stock Chromium builds.'
    )
  }

  if (useFrameTransformer) {
    const handle = cryptor.getNativeEncryptorTransformerHandle()
    sender.setNativeFrameTransformer!(handle)
  } else {
    const handle = cryptor.getNativeEncryptorHandle()
    sender.setNativeFrameEncryptor(handle)
  }

  const previousToken = activeSenderTokens.get(sender)
  if (previousToken !== undefined) {
    const previous = retainedSenderCryptors.get(previousToken)
    retainedSenderCryptors.delete(previousToken)
    if (previous && previous !== cryptor) {
      retainForGracePeriod(previous)
    }
  }

  const token = Symbol('nitro-webrtc-sender-cryptor')
  activeSenderTokens.set(sender, token)
  retainedSenderCryptors.set(token, cryptor)

  let detached = false
  return {
    detach() {
      if (detached) return
      detached = true
      if (activeSenderTokens.get(sender) === token) {
        activeSenderTokens.delete(sender)
        try {
          if (useFrameTransformer) {
            sender.setNativeFrameTransformer!(0n)
          } else {
            sender.setNativeFrameEncryptor(0n)
          }
        } catch {
          // Safe to call detach() after PeerConnection.close() or sender disposal.
        }
      }
      if (retainedSenderCryptors.delete(token)) {
        retainForGracePeriod(cryptor)
      }
    },
  }
}

/**
 * Attaches a `FrameCryptor` to a `PeerConnection` `RtpReceiver` so inbound
 * audio/video frames are decrypted and authenticated in C++20 SFrame AES-256-GCM
 * after SRTP depacketization and before codec decoding.
 *
 * Prefers Chromium M159+ `webrtc::FrameTransformerInterface` (`setNativeFrameTransformer`)
 * when available for exact codec/SSRC metadata, falling back to `setNativeFrameDecryptor`
 * on older Chromium M150 binaries.
 *
 * Strongly retains `cryptor` until `detach()` is called (plus a 250ms grace period for
 * v1 Chromium binaries), so ephemeral `RtpReceiver` wrapper GC never leaves a dangling pointer.
 */
export function attachFrameDecryptor(
  receiver: RtpReceiverLike,
  cryptor: FrameCryptor
): MediaCryptorAttachment {
  const useFrameTransformer =
    receiver.supportsNativeFrameTransform === true &&
    typeof receiver.setNativeFrameTransformer === 'function'

  if (!useFrameTransformer && !receiver.supportsNativeFrameDecryption) {
    throw new Error(
      'Native RTP media frame decryption is not available in this Chromium WebRTC build. ' +
        'Link the nitro-ui-webrtc-xcframework Chromium engine binary (NitroEncodedFrameTransformerBridge / NitroFrameCryptorBridge hooks), ' +
        'or use EncryptedDataChannel for E2EE messaging on stock Chromium builds.'
    )
  }

  if (useFrameTransformer) {
    const handle = cryptor.getNativeDecryptorTransformerHandle()
    receiver.setNativeFrameTransformer!(handle)
  } else {
    const handle = cryptor.getNativeDecryptorHandle()
    receiver.setNativeFrameDecryptor(handle)
  }

  const previousToken = activeReceiverTokens.get(receiver)
  if (previousToken !== undefined) {
    const previous = retainedReceiverCryptors.get(previousToken)
    retainedReceiverCryptors.delete(previousToken)
    if (previous && previous !== cryptor) {
      retainForGracePeriod(previous)
    }
  }

  const token = Symbol('nitro-webrtc-receiver-cryptor')
  activeReceiverTokens.set(receiver, token)
  retainedReceiverCryptors.set(token, cryptor)

  let detached = false
  return {
    detach() {
      if (detached) return
      detached = true
      if (activeReceiverTokens.get(receiver) === token) {
        activeReceiverTokens.delete(receiver)
        try {
          if (useFrameTransformer) {
            receiver.setNativeFrameTransformer!(0n)
          } else {
            receiver.setNativeFrameDecryptor(0n)
          }
        } catch {
          // Safe to call detach() after PeerConnection.close() or receiver disposal.
        }
      }
      if (retainedReceiverCryptors.delete(token)) {
        retainForGracePeriod(cryptor)
      }
    },
  }
}
