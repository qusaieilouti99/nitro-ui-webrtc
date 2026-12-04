# `nitro-ui-webrtc-e2ee`

**Shared C++20 End-to-End Encryption plugin for [`nitro-ui-webrtc`](../nitro-ui-webrtc/README.md).**

Compiled once from a single zero-dependency C++20 codebase for both iOS and Android via Nitro v1 C++ `HybridObject`s:

- **NIST AES-256-GCM** authenticated encryption (16-byte authentication tag, 1-bit tamper rejection)
- **RFC 5869 HKDF-SHA256** key derivation and forward-secret automatic key ratcheting
- **SFrame framing** with compact key ID and frame counter headers

---

## How It Works (Key Separation & Two Integration Paths)

Following RFC 9605 (SFrame) and NIST AES-256-GCM rules, **never reuse the same key + counter across two independent senders or streams**. Use either a distinct `keyIndex` or a distinct `KeyProvider` `ratchetSalt` per direction and purpose (for example, one `KeyProvider` salt for DataChannels and another for outbound/inbound media):

```ts
import { FrameCryptor, KeyProvider } from 'nitro-ui-webrtc-e2ee'

// Separate salts guarantee domain-separated AES-256-GCM keys from the same 32-byte room secret
const chatKeys = new KeyProvider({
  sharedKeyMode: true,
  ratchetWindowSize: 16,
  ratchetSalt: 'my-room-chat-v1',
})
chatKeys.setSharedKey(roomKey32Bytes, 0)

const mediaKeys = new KeyProvider({
  sharedKeyMode: false, // per-participant keys: caller and callee never share a nonce space
  ratchetWindowSize: 16,
  ratchetSalt: 'my-room-media-v1',
})
mediaKeys.setKey('local-user', localSenderKey32Bytes, 0)
mediaKeys.setKey('remote-user', remoteSenderKey32Bytes, 0)

const chatCryptor = new FrameCryptor('room-1', chatKeys)
const outboundMediaCryptor = new FrameCryptor('local-user', mediaKeys)
const inboundMediaCryptor = new FrameCryptor('remote-user', mediaKeys)
```

With that setup, `FrameCryptor` can protect **DataChannels**, **RTP audio/video media**, or **both**:

| Mode | API | Where It Runs | Stock Chromium Binaries | Custom E2EE Chromium (`engine/`) |
|---|---|---|---|---|
| **DataChannel E2EE** | `new EncryptedDataChannel(dataChannel, cryptor)` | C++20 before/after SCTP | Supported (iOS & Android) | Supported (iOS & Android) |
| **RTP Media E2EE (Audio & Video)** | `attachFrameCryptor(sender, cryptor)` / `attachFrameDecryptor(receiver, cryptor)` | Chromium native media thread (post-encode / pre-decode) | Throws clear error (check `isNativeMediaEncryptionSupported`) | Supported via ABI-stable `NitroFrameCryptorBridge` |

> **Why is there a `getNativeEncryptorHandle()` / `setNativeFrameEncryptor()`?**
> They do **not** create a separate decryptor. They are the low-level C pointer bridge that lets Chromium's native media thread invoke your `FrameCryptor` directly off the JS thread. Normal app code should use the high-level `attachFrameCryptor(sender, cryptor)` and `attachFrameDecryptor(receiver, cryptor)` helpers below, which verify platform support and retain `cryptor` safely until `detach()` is called.

---

## Installation

```bash
bun add nitro-ui-webrtc nitro-ui-webrtc-e2ee
bun run nitro-ui prepare
```

---

## 1. End-to-End Encrypted DataChannel (Works on All Builds)

Wrap the `DataChannel` returned by `pc.createDataChannel(...)` (caller) or `pc.addOnDataChannelListener(...)` (callee):

```ts
import { PeerConnection } from 'nitro-ui-webrtc'
import { EncryptedDataChannel, FrameCryptor, KeyProvider } from 'nitro-ui-webrtc-e2ee'

const pc = new PeerConnection({
  iceServers: [{ urls: ['stun:stun.l.google.com:19302'] }],
  // Required for whole-frame video E2EE: switches Chromium to opaque generic RTP packetization
  // so H.264/VP8/AV1 packetizers never try to parse encrypted ciphertext as codec NAL headers.
  requireFrameEncryption: true,
})

const keys = new KeyProvider({
  sharedKeyMode: true,
  ratchetWindowSize: 16,
  ratchetSalt: 'my-app-e2ee-v1',
})
keys.setSharedKey(roomKey32Bytes, 0)

const cryptor = new FrameCryptor('room-1', keys)

function wireSecureChannel(rawChannel: ReturnType<PeerConnection['createDataChannel']>) {
  const secure = new EncryptedDataChannel(rawChannel, cryptor, true)

  const sub = secure.addOnMessageListener((event) => {
    if (event.wireEncrypted && event.verified) {
      console.log('Verified AES-256-GCM:', event.text, 'Wire bytes:', event.wireHexPreview)
    } else if (!event.wireEncrypted) {
      console.log('Plaintext:', event.text)
    } else {
      console.warn('Rejected (tampered or wrong key):', event.error)
    }
  })

  // Send authenticated ciphertext over SCTP
  secure.sendText('Hello over AES-256-GCM')

  // Forward-secret key rotation: receiver auto-ratchets up to ratchetWindowSize steps
  keys.ratchetSharedKey(0)
  secure.sendText('Sent under ratcheted key epoch 1')

  // Optional mid-call toggle to plaintext
  secure.enabled = false
  secure.sendText('Plaintext message')

  return () => sub.remove()
}

// Caller side:
const outboundChannel = pc.createDataChannel('e2ee-chat', { ordered: true })
wireSecureChannel(outboundChannel)

// Callee side:
pc.addOnDataChannelListener((inboundChannel) => {
  wireSecureChannel(inboundChannel)
})
```

---

## 2. Native RTP Audio & Video Packet Encryption

Attach your `FrameCryptor` directly to the `RtpSender` returned by `pc.addTrack(...)` and the `RtpReceiver` delivered by `pc.addOnTrackListener(...)`:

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

const pc = new PeerConnection({
  iceServers: [{ urls: ['stun:stun.l.google.com:19302'] }],
  // Required for whole-frame video E2EE: switches Chromium to opaque generic RTP packetization
  // so H.264/VP8/AV1 packetizers never try to parse encrypted ciphertext as codec NAL headers.
  requireFrameEncryption: true,
})

const keys = new KeyProvider({ sharedKeyMode: true, ratchetWindowSize: 16 })
keys.setSharedKey(roomKey32Bytes, 0)

const outboundCryptor = new FrameCryptor('local-user', keys)
const inboundCryptor = new FrameCryptor('remote-user', keys)
const attachments: MediaCryptorAttachment[] = []

// 1. Encrypt outbound audio & video tracks after addTrack()
const media = await MediaDevices.getUserMedia({ enableVideo: true, enableAudio: true })
for (const track of [media.videoTrack, media.audioTrack]) {
  if (!track) continue
  const sender = pc.addTrack(track, ['local-stream'])
  if (isNativeMediaEncryptionSupported(sender)) {
    attachments.push(attachFrameCryptor(sender, outboundCryptor))
  }
}

// 2. Decrypt inbound audio & video tracks inside onTrack
const trackSub = pc.addOnTrackListener((event) => {
  if (isNativeMediaEncryptionSupported(event.receiver)) {
    attachments.push(attachFrameDecryptor(event.receiver, inboundCryptor))
  }
})

// 3. Clean up before closing PeerConnection
function cleanup() {
  trackSub.remove()
  for (const attachment of attachments) {
    attachment.detach()
  }
  pc.close()
}
```

> **Note on Chromium Engine Requirement:** Stock upstream precompiled Chromium binaries (`WebRTC.xcframework` / `libwebrtc.aar`) do not expose the ABI-stable `NitroFrameCryptorBridge` selector. Calling `attachFrameCryptor` on a stock build throws a descriptive error instead of crashing. To enable native RTP media encryption, link the Chromium engine built with [`engine/README.md`](../../engine/README.md).

---

## 3. Low-Level Buffer API (`encryptFrame` / `decryptFrame`)

You can also call C++20 SFrame encryption directly on any `ArrayBuffer`:

```ts
const ciphertext = cryptor.encryptFrame(plaintextArrayBuffer, 1)
const plaintext = cryptor.decryptFrame(ciphertext) // Throws on 1-bit tamper or wrong key
const stats = cryptor.getStats() // { encryptedFrames, decryptedFrames, decryptionFailures, keyRatchets }
```

---

## API Reference

| Export | Purpose |
|---|---|
| `KeyProvider` | Stores shared or per-participant 32-byte keys, derives AES-256-GCM + SFrame salt material via HKDF-SHA256, and advances keys via `ratchetSharedKey(keyIndex)` / `ratchetKey(participantId, keyIndex)`. |
| `FrameCryptor` | Shared C++20 SFrame encryptor/decryptor (`enabled`, `keyIndex`, `encryptFrame`, `decryptFrame`, `getStats`, `resetStats`). |
| `EncryptedDataChannel` | Wraps any `nitro-ui-webrtc` `DataChannel` for authenticated AES-256-GCM messaging with mid-call `enabled` toggling and hex wire inspection. |
| `attachFrameCryptor(sender, cryptor)` | Attaches `cryptor` to an `RtpSender`, retains `cryptor` for safety, and returns `{ detach() }`. |
| `attachFrameDecryptor(receiver, cryptor)` | Attaches `cryptor` to an `RtpReceiver`, retains `cryptor` for safety, and returns `{ detach() }`. |
| `isNativeMediaEncryptionSupported(sender \| receiver)` | Runtime check for whether the linked Chromium binary supports native RTP media E2EE hooks. |

---

## License

MIT © [Qusai Eilouti](https://github.com/qusaieilouti99)
