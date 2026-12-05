# `nitro-ui-webrtc-e2ee`

**Shared C++20 End-to-End Encryption plugin for [`nitro-ui-webrtc`](../nitro-ui-webrtc/README.md).**

Compiled from a single zero-dependency C++20 codebase for both iOS and Android via Nitro v1 C++ `HybridObject`s:

- **Hardware-accelerated + constant-time AES-256-GCM** authenticated encryption (16-byte tag, 1-bit tamper rejection):
  - **ARMv8 Cryptography Extensions** (`vaeseq_u8` / `vaesmcq_u8` / `vmull_p64`) on Apple `arm64` (compile-time) and Android `arm64-v8a` (runtime-detected via `getauxval(AT_HWCAP)`).
  - **100% constant-time portable fallback** using zero-lookup bitsliced AES-256 and branchless GF(2^128) GHASH on x86_64 / ARMv7 / CPUs without crypto extensions.
  - Pre-expanded AES-256 round keys and GHASH subkey `H = AES_K(0^128)` cached once per key epoch (zero per-frame key expansion), with `memset_s` / `explicit_bzero` key zeroization on destruction.
- **HKDF-SHA256** key derivation (RFC 5869 verified) and forward-secret automatic key ratcheting with a 2-epoch grace window for in-flight packets, monotonic generation tracking, and ratchet-flood DoS rate limiting.
- **SFrame-inspired packet framing** (key ID + 52-bit CSPRNG-prefixed monotonic frame counter), 128-bit sliding-window replay protection per `(keyId, mediaType, epoch)`, and authenticated H.264 Annex-B framing for native video RTP streams.
- **Off-UI-thread async APIs** (`encryptFrameAsync`, `decryptFrameAsync`, `EncryptedDataChannel.sendTextAsync`) so large DataChannel payloads never block NitroUI's Main/UI thread.

> **Security & interoperability scope:** The C++20 AES-256-GCM and HKDF-SHA256 primitives are verified against official NIST SP 800-38D (TC13–16) and RFC 5869 (TC1–3) test vectors, but have not undergone a formal third-party audit, and key derivation uses custom HKDF labels (not wire-interoperable with RFC 9605 or other SFrame libraries). If you need audited primitives or Signal/MLS wire interoperability, swap in your own native cryptor via [`docs/PLUGINS.md`](../../docs/PLUGINS.md) without recompiling Chromium.

---

## Platform Support Today

| Mode | iOS (default) | Android (default) |
|---|---|---|
| **DataChannel E2EE** (`EncryptedDataChannel`) | Ready (sync + async) | Ready (sync + async) |
| **Raw Buffer E2EE** (`encryptFrame` / `decryptFrame` + `Async`) | Ready | Ready |
| **Native RTP Media E2EE** (`attachFrameCryptor` / `attachFrameDecryptor`) | Ready (H.264 + Opus + generic) | Ready (H.264 + Opus + generic) |

- Native RTP media E2EE runs on Chromium's C++ media worker thread via `NitroFrameCryptorBridge` v2 (with native `retain`/`release` reference counting and backward compatibility with v1 Chromium binaries).
- Always check `isNativeMediaEncryptionSupported(sender)` / `isNativeMediaEncryptionSupported(receiver)` before attaching. On builds without `NitroFrameCryptorBridge`, `attachFrameCryptor` throws a descriptive error instead of crashing.

---

## Key Separation & Nonce Safety

- Each `FrameCryptor` initializes its monotonic frame counter with a **20-bit CSPRNG session prefix** (`arc4random_buf` on Apple / `getrandom` on Linux/Android) in bits 32..51, leaving 2^32 sequential frames per session strictly below `2^53`. Even across reconnects, app restarts, or shared-key rooms, senders avoid colliding at counter `1, 2, 3…`.
- For strongest cryptographic isolation, still assign:
  - Keys of at least **16 bytes** (32 bytes recommended; `KeyProvider.setKey` enforces `>= 16` bytes and integer `keyIndex` in `[0, 255]`, clamping `ratchetWindowSize` to `[0, 64]`).
  - A distinct 32-byte key per direction (`caller -> callee` vs `callee -> caller`) when `sharedKeyMode: false`.
  - A distinct `ratchetSalt` per purpose (for example `'room-chat-v1'` for DataChannels and `'room-media-v1'` for RTP media).

---

## 1. End-to-End Encrypted DataChannel (iOS & Android)

Use one `EncryptedDataChannel` wrapper for sending (outbound key) and a second wrapper on the same `DataChannel` for receiving (inbound key). You do **not** need `requireFrameEncryption: true` for DataChannels.

**Plaintext downgrade protection:** Whenever `inbox.enabled === true`, any incoming unencrypted text message is rejected with `{ wireEncrypted: false, verified: false, error: 'Received unencrypted plaintext message while E2EE is ON' }`. Plaintext messages are only marked `verified: true` when `inbox.enabled === false`.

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
    } else if (!event.wireEncrypted && event.verified) {
      console.log('Plaintext (E2EE OFF):', event.text)
    } else {
      console.warn('Rejected (tampered, wrong key, or plaintext downgrade):', event.error)
    }
  })

  const stateSub = rawChannel.addOnStateChangeListener(async (state) => {
    if (state === 'open') {
      // Off-UI-thread async encryption (or sync outbox.sendText(...) for tiny messages)
      await outbox.sendTextAsync('Hello over AES-256-GCM 🔐')

      // Forward-secret key rotation: receiver auto-ratchets up to ratchetWindowSize steps
      keys.ratchetKey('local', 0)
      await outbox.sendTextAsync('Sent under ratcheted key epoch 1')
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

**Lifetime safety:** `attachFrameCryptor` and `attachFrameDecryptor` strongly retain `FrameCryptor` until `detach()` is called (even if ephemeral `RtpSender`/`RtpReceiver` JS wrappers are garbage-collected), and `NitroFrameCryptorBridge` v2 additionally performs native `retain`/`release` reference counting inside Chromium. Always call `attachment.detach()` during cleanup (it is idempotent and safe even if called after `pc.close()`).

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

- **H.264 video (default on iOS):** When encrypting a verified H.264 Annex-B frame (explicitly distinguishing H.264 from H.265/HEVC), `HybridFrameCryptor` leaves only leading `SPS (7)` and `PPS (8)` NALs in the clear (never `SEI (6)` or `AUD (9)`), **binds `mediaType` and the exact cleartext SPS/PPS prefix into AES-256-GCM AAD**, encrypts the full original frame, applies ITU-T RBSP emulation prevention (`00 00 03`), and wraps the ciphertext in an Annex-B NAL (`00 00 00 01 <0x65|0x41> 0xEE`) whose IDR/non-IDR header matches the frame's actual VCL NAL unit. Any injected/modified prefix or audio↔video substitution fails GCM authentication.
- **Opus audio:** Encrypted directly as SFrame-formatted AES-256-GCM packets with `mediaType` bound in GCM AAD.
- **H.265 / AV1 / VP8 / VP9 video:** `HybridFrameCryptor` writes raw SFrame payloads without H.264 Annex-B wrapping. If you negotiate non-H.264 video codecs with native media E2EE, pass `requireFrameEncryption: true` to `new PeerConnection(...)` on **both** peers so Chromium switches to generic frame packetization.

---

## 3. Low-Level Buffer API

```ts
// Synchronous (small buffers)
const ciphertext = cryptor.encryptFrame(plaintextArrayBuffer, 1)
const plaintext = cryptor.decryptFrame(ciphertext) // Throws on 1-bit tamper, replay, or wrong key

// Asynchronous off-UI-thread (large buffers)
const asyncCiphertext = await cryptor.encryptFrameAsync(plaintextArrayBuffer, 2)
const asyncPlaintext = await cryptor.decryptFrameAsync(asyncCiphertext)

const stats = cryptor.getStats() // { encryptedFrames, decryptedFrames, decryptionFailures, keyRatchets }
```

---

## API Reference

| Export | Summary |
|---|---|
| `KeyProvider` | Manages per-participant (`sharedKeyMode: false`) or shared keys (`>= 16` bytes) with HKDF-SHA256 derivation, pre-expanded AES-256 schedules, 2-epoch grace window, and `ratchetKey` / `ratchetSharedKey`. |
| `FrameCryptor` | Shared C++20 encryptor/decryptor (`enabled`, `keyIndex`, `encryptFrame`, `decryptFrame`, `encryptFrameAsync`, `decryptFrameAsync`, `getStats`, `resetStats`, native v2 bridge handles). |
| `EncryptedDataChannel` | Wraps a `DataChannel` for AES-256-GCM UTF-8 text messaging (`sendText`, `sendTextAsync`) with plaintext-downgrade protection and wire hex preview. |
| `attachFrameCryptor` | Verifies support, strongly retains and attaches `FrameCryptor` to `RtpSender`, returns idempotent `{ detach() }`. |
| `attachFrameDecryptor` | Verifies support, strongly retains and attaches `FrameCryptor` to `RtpReceiver`, returns idempotent `{ detach() }`. |
| `isNativeMediaEncryptionSupported` | Returns `true` if the linked Chromium binary exposes `NitroFrameCryptorBridge` on that sender or receiver. |

## License

MIT © [Qusai Eilouti](https://github.com/qusaieilouti99)
