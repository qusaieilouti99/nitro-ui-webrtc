# `nitro-ui-webrtc-e2ee`

**Shared C++20 End-to-End Encryption plugin for [`nitro-ui-webrtc`](../nitro-ui-webrtc/README.md).**

Compiled from a single zero-dependency C++20 codebase for both iOS and Android via Nitro v1 C++ `HybridObject`s:

- **AES-256-GCM** authenticated encryption (16-byte authentication tag, 1-bit tamper rejection)
- **HKDF-SHA256** key derivation and forward-secret automatic key ratcheting
- **SFrame-inspired packet framing** (key ID + frame counter header), plus H.264 Annex-B framing for native video RTP streams

> **Security & interoperability scope:** The C++20 AES-256-GCM and SHA-256 primitives in this package are hand-written and have not undergone a third-party security audit, and key derivation uses custom HKDF labels (not wire-interoperable with RFC 9605 or other SFrame libraries). If you need audited primitives or Signal/MLS wire interoperability, swap in your own native cryptor via [`docs/PLUGINS.md`](../../docs/PLUGINS.md) without recompiling Chromium.

---

## Platform Support Today

| Mode | API | Thread | iOS (`nitro-ui-webrtc` default) | Android (`nitro-ui-webrtc` default) |
|---|---|---|---|---|
| **DataChannel E2EE** | `new EncryptedDataChannel(dc, cryptor)` | Synchronous C++20 on JS thread | Ready out of the box | Ready out of the box |
| **Raw Buffer E2EE** | `cryptor.encryptFrame` / `decryptFrame` | Synchronous C++20 on JS thread | Ready out of the box | Ready out of the box |
| **Native RTP Media E2EE (Audio & Video)** | `attachFrameCryptor` / `attachFrameDecryptor` | Chromium C++ media worker thread | **Ready out of the box** (H.264 + Opus verified live on iPhone 15; both peers must link E2EE hooks) | **Requires custom Android E2EE AAR** (current Maven AAR returns `false` from `isNativeMediaEncryptionSupported()`) |

Always check `isNativeMediaEncryptionSupported(sender)` / `isNativeMediaEncryptionSupported(receiver)` before attaching. On builds without `NitroFrameCryptorBridge`, `attachFrameCryptor` throws a descriptive error instead of crashing.

---

## Installation

```bash
bun add nitro-ui-webrtc nitro-ui-webrtc-e2ee
bun run nitro-ui prepare
```

---

## Key Separation Rule (Critical for AES-GCM Safety)

`SFrameCrypto` computes the 12-byte AES-GCM nonce as `baseSalt XOR frameCounter` without mixing in a participant ID, and each `EncryptedDataChannel` / `FrameCryptor` starts its counter at `1`.

**Never reuse the same derived key across two independent senders or directions.** Always assign:
- A distinct 32-byte key per direction (`caller -> callee` vs `callee -> caller`), so Peer A's `'local'` key equals Peer B's `'remote'` key, and Peer A's `'remote'` key equals Peer B's `'local'` key.
- A distinct `ratchetSalt` per purpose (for example `'room-chat-v1'` for DataChannels and `'room-media-v1'` for RTP media).

---

## 1. End-to-End Encrypted DataChannel (iOS & Android)

Use one `EncryptedDataChannel` wrapper for sending (outbound key) and a second wrapper on the same `DataChannel` for receiving (inbound key). You do **not** need `requireFrameEncryption: true` for DataChannels.

```ts
import { PeerConnection, type DataChannel } from 'nitro-ui-webrtc'
import { EncryptedDataChannel, FrameCryptor, KeyProvider } from 'nitro-ui-webrtc-e2ee'

// Peer A passes (keyAtoB, keyBtoA); Peer B passes (keyBtoA, keyAtoB)
function wireSecureChat(
  rawChannel: DataChannel,
  outboundKey32Bytes: ArrayBuffer,
  inboundKey32Bytes: ArrayBuffer
) {
  const keys = new KeyProvider({
    sharedKeyMode: false,
    ratchetWindowSize: 16,
    ratchetSalt: 'my-app-chat-v1',
  })
  keys.setKey('local', outboundKey32Bytes, 0)
  keys.setKey('remote', inboundKey32Bytes, 0)

  const outbox = new EncryptedDataChannel(rawChannel, new FrameCryptor('local', keys), true)
  const inbox = new EncryptedDataChannel(rawChannel, new FrameCryptor('remote', keys), true)

  const msgSub = inbox.addOnMessageListener((event) => {
    if (event.wireEncrypted && event.verified) {
      console.log('Verified AES-256-GCM:', event.text, 'Wire hex:', event.wireHexPreview)
    } else if (!event.wireEncrypted) {
      console.log('Plaintext:', event.text)
    } else {
      console.warn('Rejected (tampered or wrong key):', event.error)
    }
  })

  const stateSub = rawChannel.addOnStateChangeListener((state) => {
    if (state === 'open') {
      outbox.sendText('Hello over AES-256-GCM')

      // Forward-secret key rotation: receiver auto-ratchets up to ratchetWindowSize steps
      keys.ratchetKey('local', 0)
      outbox.sendText('Sent under ratcheted key epoch 1')
    }
  })

  return {
    outbox,
    cleanup() {
      msgSub.remove()
      stateSub.remove()
    },
  }
}
```

---

## 2. Native RTP Audio & Video Encryption

Attach `FrameCryptor` instances to each outbound `RtpSender` and inbound `RtpReceiver`.

**Lifetime rule:** Keep every returned `MediaCryptorAttachment` handle (or the `sender`/`receiver`) strongly referenced for the life of the call, and call `attachment.detach()` on all of them **before** calling `pc.close()`. Because Chromium's native media thread holds a raw bridge pointer, letting both the sender and handle be garbage-collected while media is still flowing risks a dangling pointer.

```ts
import { MediaDevices, PeerConnection } from 'nitro-ui-webrtc'
import {
  FrameCryptor,
  KeyProvider,
  attachFrameCryptor,
  attachFrameDecryptor,
  isNativeMediaEncryptionSupported,
  type MediaCryptorAttachment,
} from 'nitro-ui-webrtc-e2ee'

// Peer A passes (mediaKeyAtoB, mediaKeyBtoA); Peer B passes (mediaKeyBtoA, mediaKeyAtoB)
async function startEncryptedMedia(
  pc: PeerConnection,
  outboundKey32Bytes: ArrayBuffer,
  inboundKey32Bytes: ArrayBuffer
) {
  const mediaKeys = new KeyProvider({
    sharedKeyMode: false,
    ratchetWindowSize: 16,
    ratchetSalt: 'my-app-media-v1',
  })
  mediaKeys.setKey('local', outboundKey32Bytes, 0)
  mediaKeys.setKey('remote', inboundKey32Bytes, 0)

  const outboundCryptor = new FrameCryptor('local', mediaKeys)
  const inboundCryptor = new FrameCryptor('remote', mediaKeys)
  const attachments: MediaCryptorAttachment[] = []

  const media = await MediaDevices.getUserMedia({ enableVideo: true, enableAudio: true })
  for (const track of [media.videoTrack, media.audioTrack]) {
    if (!track) continue
    const sender = pc.addTrack(track, ['local-stream'])
    if (isNativeMediaEncryptionSupported(sender)) {
      attachments.push(attachFrameCryptor(sender, outboundCryptor))
    }
  }

  const trackSub = pc.addOnTrackListener((event) => {
    if (isNativeMediaEncryptionSupported(event.receiver)) {
      attachments.push(attachFrameDecryptor(event.receiver, inboundCryptor))
    }
  })

  return {
    outboundCryptor,
    inboundCryptor,
    rotateOutboundKey() {
      mediaKeys.ratchetKey('local', 0)
    },
    cleanup() {
      trackSub.remove()
      // Always detach before closing PeerConnection
      for (const attachment of attachments) {
        attachment.detach()
      }
      media.videoTrack?.stop()
      media.audioTrack?.stop()
      pc.close()
    },
  }
}
```

### Coordinated Mid-Call Toggling

Setting `outboundCryptor.enabled = false` passes outbound frames through unencrypted, **but a remote `inboundCryptor` with `enabled = true` drops plaintext frames**. If your app supports toggling media encryption mid-call, coordinate both peers over a control DataChannel (enable the receiver's decryptor *before* enabling the sender's encryptor, and keep the receiver's decryptor enabled for a short grace window after disabling the sender so in-flight encrypted frames are not handed to the decoder). See `apps/example/src/call/CallEnd.ts` for a working implementation.

### How H.264 & Other Video Codecs Are Framed

Chromium's H.264 packetizer (`RtpPacketizerH264`) and decoder tracker (`H264SpsPpsTracker`) expect Annex-B NAL start codes (`00 00 00 01`) and drop keyframes until `SPS`/`PPS` parameter sets have been seen.

- **H.264 video (default on iOS):** When encrypting an Annex-B frame, `HybridFrameCryptor` leaves leading non-VCL parameter/metadata NALs (`SPS = 7`, `PPS = 8`, `SEI = 6`, `AUD = 9`, which contain zero image pixels) in the clear so Chromium initializes on Frame #1, encrypts and authenticates the full original frame with AES-256-GCM, applies ITU-T RBSP emulation prevention (`00 00 03`), and wraps the ciphertext in an Annex-B NAL (`00 00 00 01 <0x65|0x41> 0xEE`). On decrypt, the exact original H.264 bitstream is restored.
- **Opus audio:** Encrypted directly as SFrame-formatted AES-256-GCM packets.
- **AV1 / VP8 / VP9 video:** `HybridFrameCryptor` writes raw SFrame payloads. If you negotiate non-H.264 video codecs with native media E2EE, pass `requireFrameEncryption: true` to `new PeerConnection(...)` on **both** peers so Chromium switches to generic frame packetization (note: `requireFrameEncryption: true` blocks media until an encryptor/decryptor is attached on every sender/receiver).

---

## 3. Low-Level Buffer API

```ts
const ciphertext = cryptor.encryptFrame(plaintextArrayBuffer, 1)
const plaintext = cryptor.decryptFrame(ciphertext) // Throws on 1-bit tamper or wrong key
const stats = cryptor.getStats() // { encryptedFrames, decryptedFrames, decryptionFailures, keyRatchets }
```

---

## API Reference

| Export | Summary |
|---|---|
| `KeyProvider` | Stores per-participant (`sharedKeyMode: false`, recommended) or shared (`sharedKeyMode: true`) 32-byte keys, derives AES-256-GCM + salt material via HKDF-SHA256 (`ratchetSalt` required), and advances keys with `ratchetKey(participantId, keyIndex)` / `ratchetSharedKey(keyIndex)`. |
| `FrameCryptor` | Shared C++20 encryptor/decryptor (`participantId`, `enabled`, `keyIndex`, `encryptFrame`, `decryptFrame`, `getStats`, `resetStats`, `getNativeEncryptorHandle`, `getNativeDecryptorHandle`). |
| `EncryptedDataChannel` | Wraps a `DataChannel` for AES-256-GCM text messaging with `enabled` toggling and hex wire preview. Use separate outbound and inbound wrappers with distinct keys. |
| `attachFrameCryptor(sender, cryptor)` | Verifies native support, retains `cryptor` via a `WeakMap` + handle closure, attaches it to `RtpSender`, and returns `{ detach() }`. Keep the handle alive until `detach()`. |
| `attachFrameDecryptor(receiver, cryptor)` | Verifies native support, retains `cryptor` via a `WeakMap` + handle closure, attaches it to `RtpReceiver`, and returns `{ detach() }`. Keep the handle alive until `detach()`. |
| `isNativeMediaEncryptionSupported(target)` | Returns `true` if the linked Chromium binary exposes `NitroFrameCryptorBridge` hooks on that `RtpSender` or `RtpReceiver`. |

## License

MIT © [Qusai Eilouti](https://github.com/qusaieilouti99)
