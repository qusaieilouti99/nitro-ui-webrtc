# nitro-ui-webrtc-e2ee

Optional end-to-end encryption for [`nitro-ui-webrtc`](https://www.npmjs.com/package/nitro-ui-webrtc) calls and DataChannels, using SFrame ([RFC 9605](https://www.rfc-editor.org/rfc/rfc9605)) with AES-GCM.

[![npm](https://img.shields.io/npm/v/nitro-ui-webrtc-e2ee.svg)](https://www.npmjs.com/package/nitro-ui-webrtc-e2ee)
![stability: experimental](https://img.shields.io/badge/stability-experimental-f59e0b.svg)
[![license: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](https://github.com/qusaieilouti99/nitro-ui-webrtc/blob/main/LICENSE)

> **Stability: Experimental.** The API may change in any release. The cryptography is tested against published vectors but has **not** been reviewed by an independent auditor. Read the [threat model](https://github.com/qusaieilouti99/nitro-ui-webrtc/blob/main/docs/E2EE_THREAT_MODEL.md) before you rely on it.

## Do you need it?

Every WebRTC call is already encrypted on the wire with DTLS-SRTP. In a direct call between two devices, nobody in between can read the media.

Add this package when your media passes through a server you do not want to trust with the content, such as an SFU or a recording relay. Frames are then encrypted on the sending device and decrypted only on the receiving device. The server forwards bytes it cannot read.

**Your app owns the keys.** This package encrypts with the keys you give it. It does not exchange keys and does not prove who a participant is.

## Installation

```bash
bun add nitro-ui-webrtc nitro-ui-webrtc-e2ee
bun run nitro-ui prepare
```

| Peer dependency | Version |
| --- | --- |
| `nitro-ui-webrtc` | `>=0.1.0 <1.0.0` |
| `nitro-core` | `>=1.0.0-alpha.0` |

iOS 16.0 or newer. On Android the package links mbedTLS from `nitro-networking`, which a NitroUI app installed through `nitro-ui-cli` already includes.

## Example

### Encrypt the media of a call

```ts
import {
  FrameCryptor,
  KeyProvider,
  attachFrameCryptor,
  attachFrameDecryptor,
} from 'nitro-ui-webrtc-e2ee'

// One key ring per direction. `myKey` and `theirKey` are ArrayBuffers of at
// least 16 bytes that come from your own authenticated key exchange.
const outgoing = new KeyProvider({ ratchetSalt: 'my-app/call/v1', sharedKeyMode: true })
const incoming = new KeyProvider({ ratchetSalt: 'my-app/call/v1', sharedKeyMode: true })
outgoing.setSharedKey(myKey, 0)
incoming.setSharedKey(theirKey, 0)

const sealing = new FrameCryptor('alice', outgoing) // what I send
const opening = new FrameCryptor('bob', incoming) // what Bob sends

// Attach to every sender, and to every receiver as its track arrives.
for (const sender of pc.getSenders()) attachFrameCryptor(sender, sealing)
pc.addOnTrackListener((event) => attachFrameDecryptor(event.receiver, opening))
```

The other device does the same with the roles swapped. Encryption and decryption then run natively on Chromium's own threads. Frames never pass through JavaScript.

`attachFrameCryptor` and `attachFrameDecryptor` return `{ detach() }`. Call it when the call ends.

### Pick a codec setup

Choose one of these, on both peers:

- **Prefer H.264.** It works with the default peer connection configuration:

  ```ts
  import { RtpTransceiver, prioritizeCodecs } from 'nitro-ui-webrtc'

  const h264First = prioritizeCodecs(RtpTransceiver.getCapabilities('video'), ['video/H264'])
  for (const transceiver of pc.getTransceivers()) {
    if (transceiver.mediaType === 'video') transceiver.setCodecPreferences(h264First)
  }
  ```

- **Any codec (VP8, VP9, AV1, H.265).** Create both peer connections with `requireFrameEncryption: true`, and attach cryptors to every sender and receiver before media flows.

### Encrypt DataChannel messages

```ts
import { EncryptedDataChannel } from 'nitro-ui-webrtc-e2ee'

// Give messages their own keys and cryptors, separate from media.
const secure = new EncryptedDataChannel(channel, {
  encryptor: messageSealing,
  decryptor: messageOpening,
})

secure.addOnMessageListener((event) => {
  if (!event.verified) return console.warn(event.error)
  console.log(event.text ?? event.data)
})

const result = secure.sendText('hello')
result.wireHexPreview // the first bytes that actually went over the wire
```

### Rotate a key

```ts
outgoing.ratchetSharedKey(0)
```

The sender moves to the next key immediately. A receiver with the same `ratchetSalt` follows on its own when the first frame under the new key arrives, as long as it is within `ratchetWindowSize` steps.

### Turn encryption on and off during a call

```ts
opening.enabled = true // receiver first
sealing.enabled = true // then the sender

sealing.enabled = false // sender first
opening.enabled = false // then the receiver
```

Coordinate the order over your own signaling so the receiver is always ready before encrypted frames arrive. A disabled cryptor passes frames through untouched.

## API summary

### `KeyProvider`

```ts
new KeyProvider({
  ratchetSalt: string,
  ratchetWindowSize?: number, // default 8, max 64
  sharedKeyMode?: boolean, // default false
  cipherSuite?: 'AES_256_GCM_SHA512_128' | 'AES_128_GCM_SHA256_128', // default AES-256
})
```

| Method | What it does |
| --- | --- |
| `setSharedKey(key, keyIndex)` | Sets the key everyone on this ring uses. |
| `setKey(participantId, key, keyIndex)` | Sets one participant's key. |
| `ratchetSharedKey(keyIndex)` / `ratchetKey(participantId, keyIndex)` | Derives the next key with HKDF and returns it. |
| `exportSharedKey(keyIndex?)` / `exportKey(participantId, keyIndex)` | Returns the current key material, or `undefined`. |
| `hasKey(participantId, keyIndex)` | Whether a key is set. |
| `clearKeys()` | Wipes every key. |

Keys must be at least 16 bytes. `keyIndex` is the SFrame key id (KID) written into every frame.

### `FrameCryptor`

```ts
new FrameCryptor(participantId: string, keyProvider: KeyProvider)
```

| Member | What it does |
| --- | --- |
| `enabled` | `false` passes frames through unencrypted. |
| `keyIndex` | The key id used to encrypt. |
| `encryptFrame(plaintext, frameCounter)` / `decryptFrame(ciphertext)` | Seal or open one buffer. `frameCounter` is a lower bound: the cryptor always picks a counter it has not used. `decryptFrame` throws on a tampered frame, a replay, or a missing key. |
| `encryptFrameAsync` / `decryptFrameAsync` | The same, off the UI thread, for large payloads. |
| `getStats()` / `resetStats()` | `encryptedFrames`, `decryptedFrames`, `decryptionFailures`, `keyRatchets`. |

For decryption, `participantId` is the id of the remote sender whose key should be used.

### Attaching to media

| Function | What it does |
| --- | --- |
| `attachFrameCryptor(sender, cryptor)` | Encrypts everything an `RtpSender` sends. Returns `{ detach() }`. |
| `attachFrameDecryptor(receiver, cryptor)` | Decrypts everything an `RtpReceiver` receives. Returns `{ detach() }`. |
| `isNativeMediaEncryptionSupported(senderOrReceiver)` | Whether the engine in this build can encrypt media natively. |

### `EncryptedDataChannel`

```ts
new EncryptedDataChannel(channel, cryptorOrPair, options?: boolean | { enabled?: boolean })
```

| Member | What it does |
| --- | --- |
| `sendText(text)` / `sendBinary(data)` | Seals and sends. Returns `{ sent, encrypted, wireBytes, wireHexPreview }`. |
| `sendTextAsync` / `sendBinaryAsync` | The same, with encryption off the UI thread. |
| `addOnMessageListener(listener)` | Delivers `{ verified, wireEncrypted, text?, data?, wireBytes, wireHexPreview, error? }`. |
| `enabled` | Turns sealing on or off for this wrapper only. |

A plaintext message that arrives while encryption is on is delivered with `verified: false` and an `error`. It is never presented as trusted.

## Security properties

- **Fails closed.** A frame that cannot be decrypted is dropped. A frame that cannot be encrypted, because of a missing key or an exhausted counter, is dropped. Nothing falls back to plaintext.
- **Replay protection.** Each stream has a 1024-frame sliding window keyed strictly on authenticated SFrame metadata (key generation, key id, counter prefix and media type — never on unauthenticated SSRCs).
- **Bound to its media type.** An audio frame cannot be replayed as video, or a DataChannel message as media.
- **Bounded ratchet search.** A receiver tries at most 8 ratchet searches every 5 seconds, so forged frames cannot make it derive keys without limit.
- **Platform crypto.** AES-GCM and HKDF come from Apple CryptoKit on iOS and mbedTLS on Android.

## Platform notes and limits

- **Key exchange and identity are yours.** Use an authenticated channel. If an attacker can swap keys during exchange, encryption does not help.
- **Metadata is visible.** Packet sizes, timing, SSRCs, codec type and who talks to whom are not hidden.
- **H.264 parameter sets stay readable.** SPS and PPS are sent in the clear so the receiver can set up its decoder. They describe resolution and profile, not picture content.
- **Shared-key rooms.** In `sharedKeyMode`, each sender can encrypt 2²⁹ frames per session under one key. In large rooms, give each sender its own `keyIndex` or use per-participant keys.
- **Engine support.** On the bundled Chromium M159 engine, cryptors attach through the encoded frame transformer hook. On an engine that only has the frame encryptor hook, they attach through that instead.
- **Not audited.** The implementation is tested against NIST SP 800-38D, RFC 5869 and RFC 9605 vectors under ASan, UBSan and TSan in CI. It has not had a third-party security review.

## Learn more

- [E2EE threat model](https://github.com/qusaieilouti99/nitro-ui-webrtc/blob/main/docs/E2EE_THREAT_MODEL.md): what is and is not protected
- [Plugin guide](https://github.com/qusaieilouti99/nitro-ui-webrtc/blob/main/docs/PLUGINS.md): the native frame cryptor and transformer bridges
- [Troubleshooting](https://github.com/qusaieilouti99/nitro-ui-webrtc/blob/main/docs/TROUBLESHOOTING.md)
- [Example app](https://github.com/qusaieilouti99/nitro-ui-webrtc/tree/main/apps/example): a call with encryption you can toggle and watch
- [Changelog](https://github.com/qusaieilouti99/nitro-ui-webrtc/blob/main/packages/nitro-ui-webrtc-e2ee/CHANGELOG.md)

## License

MIT
