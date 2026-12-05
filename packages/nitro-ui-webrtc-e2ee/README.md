# `nitro-ui-webrtc-e2ee`

**Optional C++20 SFrame 1.0 (IETF RFC 9605) End-to-End Encryption plugin for [`nitro-ui-webrtc`](../nitro-ui-webrtc/README.md).**

---

## Do You Need This Package? (DTLS-SRTP vs. SFrame E2EE)

- **WebRTC is already encrypted on the wire by default.** `nitro-ui-webrtc` uses standard **DTLS-SRTP** for audio/video and **DTLS-SCTP** for DataChannels even without this package. In a direct 1:1 peer-to-peer call, traffic is already encrypted end-to-end between the two devices.
- **Why you might still add `nitro-ui-webrtc-e2ee`:** When calls are routed through an **SFU or media server** (LiveKit, mediasoup, Janus, Cloudflare Calls, or a custom relay/recorder), the server terminates DTLS-SRTP and can inspect or record plaintext media and DataChannel messages. SFrame encrypts each frame or message *before* it leaves the device using keys the server never holds.
- **Strictly opt-in & bring-your-own key exchange:** Installing `nitro-ui-webrtc-e2ee` does **not** automatically encrypt anything. Nothing is SFrame-encrypted until your app agrees on keys out-of-band (for example via MLS, Signal Protocol, or an authenticated key channel) and explicitly wires `KeyProvider` + `FrameCryptor` (for RTP media) or `EncryptedDataChannel` (for DataChannels).

---

## Cryptographic Implementation

Compiled from a single zero-dependency C++20 codebase for both iOS and Android via Nitro v1 C++ `HybridObject`s:

- **Full IETF RFC 9605 (`SFrame 1.0`) compliance** with both standard AEAD cipher suites:
  - **`AES_256_GCM_SHA512_128` (`0x0005`, default):** AES-256-GCM (32-byte key, 12-byte nonce, 16-byte tag, 14 rounds) + SHA-512 / HKDF-SHA512.
  - **`AES_128_GCM_SHA256_128` (`0x0004`):** AES-128-GCM (16-byte key, 12-byte nonce, 16-byte tag, 10 rounds) + SHA-256 / HKDF-SHA256.
- **Hardware-accelerated + constant-time AES-GCM** authenticated encryption (16-byte tag, 1-bit tamper rejection):
  - **ARMv8 Cryptography Extensions** (`vaeseq_u8` / `vaesmcq_u8` / `vmull_p64`) for both AES-128-GCM and AES-256-GCM on Apple `arm64` (compile-time) and Android `arm64-v8a` (runtime-detected via `getauxval(AT_HWCAP)`).
  - **100% constant-time portable fallback** using zero-lookup bitsliced AES-128/AES-256 and branchless GF(2^128) GHASH on x86_64 / ARMv7 / CPUs without crypto extensions.
  - Pre-expanded AES round keys (`176` or `240` bytes) and GHASH subkey `H = AES_K(0^128)` cached once per key epoch (zero per-frame key expansion), with `memset_s` / `explicit_bzero` key zeroization on destruction.
- **RFC 9605 §4.4.2 HKDF key derivation & forward ratcheting:**
  - `sframe_secret = HKDF-Extract("", base_key)`
  - `sframe_key = HKDF-Expand(sframe_secret, "SFrame 1.0 Secret key " || BE64(KID) || BE16(cipher_suite), Nk)`
  - `sframe_salt = HKDF-Expand(sframe_secret, "SFrame 1.0 Secret salt " || BE64(KID) || BE16(cipher_suite), Nn)`
  - Forward-secret automatic key ratcheting (`HKDF(..., salt=ratchetSalt, info="SFrame 1.0 Ratchet", Nk)`) with a 2-epoch grace window for in-flight packets, monotonic generation tracking, and ratchet-flood DoS rate limiting.
- **Canonical RFC 9605 §4.3 SFrame wire framing** (`X|K|Y|C` config byte, compact big-endian 64-bit KID & CTR with strict non-canonical header rejection, `nonce = sframe_salt XOR BE96(CTR)`, `AAD = header || metadata`), 52-bit CSPRNG-prefixed monotonic frame counters, 128-bit sliding-window replay protection per `(keyId, mediaType, epoch)`, and H.264 Annex-B RTP framing with `mediaType` AAD binding.
- **Opaque validated native handle tokens:** When linked alongside `nitro-ui-webrtc`, `FrameCryptor` registers its `NitroFrameCryptorBridge` via `nitro_webrtc_register_frame_cryptor_bridge` and exposes only an opaque validated `int64` handle token to JS (never raw heap addresses), unregistering automatically on destruction.
- **Off-UI-thread async APIs** (`encryptFrameAsync`, `decryptFrameAsync`, `EncryptedDataChannel.sendTextAsync`) so large DataChannel payloads never block NitroUI's Main/UI thread.

> **Verification & audit status:** The C++20 implementation is verified byte-for-byte against official IETF RFC 9605 Appendix C.1 & C.3 test vectors (`0x0004` and `0x0005`), NIST SP 800-38D AES-128-GCM (TC1–4) and AES-256-GCM (TC13–16), FIPS 180-4 SHA-512, RFC 4231 HMAC-SHA512, and RFC 5869 HKDF-SHA256 test vectors under both ARMv8 hardware acceleration and constant-time portable fallback. It has not undergone a formal third-party audit; if you require an audited third-party library or custom MLS/Signal framing, swap in your own native cryptor via [`docs/PLUGINS.md`](../../docs/PLUGINS.md) without recompiling Chromium.

---

## Platform Support (Opt-In)

| Mode | iOS | Android |
|---|---|---|
| **DataChannel E2EE** (`EncryptedDataChannel`) | Supported — opt-in (sync + async) | Supported — opt-in (sync + async) |
| **Raw Buffer E2EE** (`encryptFrame` / `decryptFrame` + `Async`) | Supported — opt-in | Supported — opt-in |
| **Native RTP Media E2EE** (`attachFrameCryptor` / `attachFrameDecryptor`) | Supported — opt-in (H.264 + Opus with default RTP; other video codecs need `requireFrameEncryption: true`) | Supported — opt-in (H.264 + Opus with default RTP; other video codecs need `requireFrameEncryption: true`) |

- Nothing is SFrame-encrypted automatically; calls use standard WebRTC DTLS-SRTP until you attach `FrameCryptor` or wrap channels with `EncryptedDataChannel`.
- When attached, native RTP media E2EE runs on Chromium's C++ media worker thread via `NitroFrameCryptorBridge` (built into our prebuilt Chromium M150 binaries, using opaque registry handle tokens so JS never passes raw heap pointers).
- Always check `isNativeMediaEncryptionSupported(sender)` / `isNativeMediaEncryptionSupported(receiver)` before attaching. On stock Chromium binaries without `NitroFrameCryptorBridge`, `attachFrameCryptor` throws a descriptive error instead of crashing.

---

## Key Separation & Nonce Safety

- Each `FrameCryptor` initializes its monotonic frame counter with a **20-bit CSPRNG session prefix** (`arc4random_buf` on Apple and Android; `getrandom` on Linux) in bits 32..51, leaving 2^32 sequential frames per session strictly below `2^53`. Even across reconnects, app restarts, or shared-key rooms, senders avoid colliding at counter `1, 2, 3…`.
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
    cipherSuite: 'AES_256_GCM_SHA512_128', // default (0x0005); or 'AES_128_GCM_SHA256_128' (0x0004)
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

Setting `outboundCryptor.enabled = false` passes outbound frames through unencrypted, **but a remote `inboundCryptor` with `enabled = true` drops plaintext frames**. If your app supports toggling media encryption mid-call, coordinate both peers over a control DataChannel:
- **Turning ON:** Enable the receiver's `inboundCryptor.enabled = true` *before* enabling `outboundCryptor.enabled = true`.
- **Turning OFF:** Set `outboundCryptor.enabled = false` and notify the receiver to set `inboundCryptor.enabled = false`. When `inboundCryptor.enabled` transitions from `true` to `false`, `FrameCryptor` runs a brief `500ms` unseal grace window that still authenticates and decrypts any late in-flight encrypted RTP frames while passing new plaintext frames straight through without dropping delta frames mid-GOP. See `apps/example/src/call/CallEnd.ts` for a working implementation.

### How H.264 & Other Video Codecs Are Framed

Chromium's H.264 packetizer (`RtpPacketizerH264`) and decoder tracker (`H264SpsPpsTracker`) expect Annex-B NAL start codes (`00 00 00 01`) and drop keyframes until `SPS`/`PPS` parameter sets have been seen.

- **H.264 video (default on iOS):** When encrypting a verified H.264 Annex-B frame (explicitly distinguishing H.264 from H.265/HEVC), `HybridFrameCryptor` extracts only leading `SPS (7)` and `PPS (8)` NALs in the clear (skipping past any leading `AUD (9)` / `SEI (6)` without leaking them), binds `mediaType` into AES-GCM AAD, encrypts and authenticates the **entire** original frame (including its authentic SPS/PPS), applies ITU-T RBSP emulation prevention (`00 00 03`), and wraps the ciphertext in an Annex-B NAL (`00 00 00 01 <0x65|0x41> 0xEE`) matching the frame's IDR/non-IDR type. On decrypt, the untrusted wire prefix is discarded and replaced by the authenticated plaintext—so Chromium's `H264SpsPpsTracker` can safely normalize start codes or prepend cached SPS/PPS without breaking GCM authentication, while audio↔video substitution and any payload tampering still fail authentication.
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
| `KeyProvider` | Manages per-participant (`sharedKeyMode: false`) or shared keys (`>= 16` bytes) with RFC 9605 §4.4.2 HKDF-SHA512 (`0x0005`, default) / HKDF-SHA256 (`0x0004`) derivation, pre-expanded AES-256/AES-128 schedules, 2-epoch grace window, and `ratchetKey` / `ratchetSharedKey`. |
| `SFrameCipherSuite` | TypeScript union for RFC 9605 cipher suites: `'AES_256_GCM_SHA512_128'` (`0x0005`, default) or `'AES_128_GCM_SHA256_128'` (`0x0004`). |
| `FrameCryptor` | Shared C++20 RFC 9605 SFrame 1.0 encryptor/decryptor (`enabled`, `keyIndex`, `encryptFrame`, `decryptFrame`, `encryptFrameAsync`, `decryptFrameAsync`, `getStats`, `resetStats`, opaque native v2 bridge handle tokens). |
| `EncryptedDataChannel` | Wraps a `DataChannel` for AES-256-GCM UTF-8 text messaging (`sendText`, `sendTextAsync`) with plaintext-downgrade protection and wire hex preview. |
| `attachFrameCryptor` | Verifies support, strongly retains and attaches `FrameCryptor` to `RtpSender`, returns idempotent `{ detach() }`. |
| `attachFrameDecryptor` | Verifies support, strongly retains and attaches `FrameCryptor` to `RtpReceiver`, returns idempotent `{ detach() }`. |
| `isNativeMediaEncryptionSupported` | Returns `true` if the linked Chromium binary exposes `NitroFrameCryptorBridge` on that sender or receiver. |

## License

MIT © [Qusai Eilouti](https://github.com/qusaieilouti99)
