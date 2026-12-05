# E2EE threat model

[`nitro-ui-webrtc-e2ee`](../packages/nitro-ui-webrtc-e2ee/README.md) encrypts media frames and DataChannel messages on the sending device and decrypts them on the receiving device. This document says what that protects, what it does not, and how the implementation behaves under attack.

Read it before you make a security claim to your users.

> **Status.** Experimental, and not reviewed by an independent auditor. The implementation is tested against published vectors and under sanitizers, which shows that it computes what the standards say. It does not show that the design or your integration is free of flaws.

## The short version

- It protects the **content** of audio, video and DataChannel messages from anyone between the two devices, including your own media servers.
- It does **not** protect metadata, does **not** exchange keys, and does **not** authenticate people.
- It is only as strong as the way your app distributes keys.
- When it cannot decrypt or encrypt a frame, it drops the frame. It never falls back to plaintext while enabled.

## Where it sits

Every WebRTC connection already has transport encryption: DTLS-SRTP for media and DTLS for DataChannels. That protects each hop.

```
Device A ══ DTLS-SRTP ══ SFU ══ DTLS-SRTP ══ Device B
```

In a direct call there is one hop, and transport encryption is end to end already. With a media server in the path there are two hops, and the server decrypts and re-encrypts every packet. It can read everything.

This package adds a second layer inside the first. Each encoded frame is sealed with SFrame ([RFC 9605](https://www.rfc-editor.org/rfc/rfc9605)) before it is packetized, using a key the server never has:

```
Device A ── SFrame(frame) ── SFU forwards ciphertext ── SFrame(frame) ── Device B
```

The server still routes packets. It can no longer read frames.

## What is protected

| Property | How |
| --- | --- |
| Confidentiality of audio and video frames | AES-GCM over each encoded frame, with a per-frame nonce |
| Confidentiality of DataChannel messages | The same, through `EncryptedDataChannel` |
| Integrity | The 16-byte GCM tag. A modified frame fails authentication and is dropped |
| Replay | A sliding window per stream rejects a frame that was already accepted |
| Cross-media substitution | The media type is authenticated, so an audio frame cannot be presented as video, and a media frame cannot be presented as a DataChannel message |
| Limited forward movement of keys | HKDF ratcheting lets a sender move to a new key that the old key cannot be derived from |

## What is not protected

Be explicit about these with your users.

### Metadata

An observer on the network, and your media server, can still see:

- Who is connected to whom, their IP addresses, and when
- Packet sizes and timing, which reveal whether someone is speaking and roughly how much the picture is changing
- RTP headers: SSRC, sequence numbers, timestamps, payload type and header extensions, which can include audio level
- The codec in use
- With H.264, the stream's parameter sets. See [H.264](#h264)
- The SFrame header on each frame: the key id and the frame counter

### Signaling

Offers, answers and ICE candidates are not covered. Whoever controls signaling can see who is calling whom, and can tamper with session descriptions. Protect your signaling channel with TLS and authenticate your users on it.

### Key exchange and identity

This is the most important limit. The package takes keys from your app:

```ts
keys.setSharedKey(key, 0)
```

It does not create them, deliver them, or check who they came from. So:

- If keys travel through your server in a form the server can read, the server can decrypt the call. That is transport encryption with extra steps, not end-to-end encryption.
- If an attacker can substitute a key during exchange, they can sit in the middle unnoticed.
- Nothing here proves that the person holding a key is who they claim to be.

A sound design derives or wraps keys with something the server does not hold, for example an authenticated key agreement between devices such as MLS or a Signal-style protocol, and gives users a way to verify each other. That design is yours to build. This package is the encryption step after it.

### A compromised device

If a device is compromised, so is every call it takes part in. Keys are held in native memory and wiped when they are replaced or cleared, but nothing protects them from code running in your own process.

### Removed participants

Ratcheting moves a key forward. A participant who held an earlier key can derive every later ratchet of it. To exclude someone who has left, distribute a **new** random key to the remaining participants under a new key id. Do not ratchet.

### Availability

Anyone who can drop, delay or corrupt packets can degrade or stop a call. Encryption does not change that.

## How it behaves

### Fail closed

While a cryptor is enabled:

| Situation | Result |
| --- | --- |
| A received frame fails authentication | Dropped. `decryptionFailures` increases |
| A received frame is not an SFrame frame at all | Dropped |
| No key is available for the frame's key id | Dropped |
| No key is set for the sender | The outgoing frame is dropped. Nothing is sent in the clear |
| The frame counter is exhausted | The outgoing frame is dropped. The counter never wraps |

A plaintext DataChannel message that arrives while encryption is on is delivered to your listener with `verified: false` and an `error`, so you can show or log it. It is never marked as trusted.

**A disabled cryptor passes frames through unchanged.** `cryptor.enabled = false` is how the example app toggles encryption during a call, and it means exactly what it says. If your product promises that calls are always encrypted:

- Never set `enabled` to `false`.
- Create both peer connections with `requireFrameEncryption: true`. The engine then refuses to send or play media that has no frame cryptor attached.
- Treat any message that asks to turn encryption off as untrusted unless it is authenticated with the call's keys.

After `enabled` changes from `true` to `false`, a decryptor keeps decrypting encrypted frames for 500 ms, so frames already in flight are not shown as garbage.

### Keys, senders and key ids

Every frame carries a key id (KID) and a counter in its SFrame header. The receiver uses the KID to pick the key.

There are two ways to arrange keys:

| Mode | Use | Counter |
| --- | --- | --- |
| Per-participant (`setKey(participantId, key, keyIndex)`), the default | Each sender has its own key | One atomic counter per sender and key id inside a random 24-bit prefix subspace, shared by every cryptor on that slot (and deduplicated across reloads in-process) |
| Shared (`sharedKeyMode: true`, `setSharedKey(key, keyIndex)`) | One key for a group | Each sender cryptor takes its own random 24-bit prefix and counts within it |

**AES-GCM is broken by nonce reuse.** Two frames encrypted with the same key and the same counter reveal the relationship between their plaintexts and allow forgeries. The modes above exist to prevent that, and they have limits:

- Both modes allocate a random 24-bit counter prefix per load or session, which leaves 2²⁹ frames (~536M frames, months at 30 fps) before the subspace is exhausted. Two independent processes or restarts that reuse the exact same key collide with probability roughly *n*²/2²⁵ over *n* loads. Rotate keys on rejoin and give each sender its **own key** or **own key id** in larger rooms.
- Never load the same per-participant key into two processes that both send simultaneously. The counter is shared within one `KeyProvider`, not across devices.
- Use separate keys for separate purposes, such as media and messages, and for each direction of a call. The example app does both.

### Replay protection

The receiver keeps a 1024-frame sliding window for each authenticated stream. A stream is identified strictly by authenticated SFrame metadata: key generation, key id, the 24-bit counter prefix (`counter >> 29`) and the AAD-bound media type — never by the unauthenticated RTP SSRC.

- A frame whose counter was already accepted is rejected, even if an SFU rewrites or reassigns SSRCs.
- A frame older than the 1024-frame window is rejected.
- The 1024-frame window absorbs simulcast layer interleaving, while keying on the authenticated counter prefix ensures recreating a sender cryptor with a fresh CSPRNG prefix never blacks out the receiver.
- At most 16 windows per media type and 64 windows in total are tracked per cryptor, keeping memory bounded. Evicting a prefix window requires authentic frames from 17 or more distinct prefixes under the same key generation, after which frames from the evicted prefix would no longer be remembered.

Replay protection is per receiving cryptor and lives in memory. It resets when the cryptor is recreated.

### Ratcheting and its abuse limit

`ratchetKey()` and `ratchetSharedKey()` derive the next key with HKDF, using your `ratchetSalt`. A sender can ratchet without telling anyone. When a receiver sees a frame it cannot authenticate with its current key, it tries ratcheting forward, up to `ratchetWindowSize` steps (default 8, maximum 64), and adopts the new key if one works.

That search costs CPU, which makes it a target. An attacker who can inject frames could send garbage to force a search on every frame. So the search is budgeted:

- At most **8 ratchet searches in any 5 second window**, per cryptor.
- The budget is a true sliding window. Successful decryptions do not refill it, so an attacker cannot alternate valid and forged frames to get more.
- When the budget is spent, frames that do not authenticate with a known key are dropped without a search.

The cost of this limit is that a real ratchet that happens during an attack may take a few seconds to be followed.

After a ratchet, the receiver keeps up to 4 previous key generations, so frames that were encrypted just before the change and arrive late still decrypt.

The `ratchetSalt` is not a secret, but both sides must use the same value. Use a string that is specific to your app.

### Key lifetime in memory

Key material and intermediate buffers are wiped with the platform's secure zeroing function when a key is replaced, when `clearKeys()` is called, and when the provider is destroyed. `exportKey()` and `exportSharedKey()` hand raw key bytes to JavaScript, where they are ordinary memory. Avoid exporting keys unless your key exchange needs to.

## Cryptography

### Wire format

| Element | Value |
| --- | --- |
| Framing | SFrame, RFC 9605 section 4.3 header. Parsing is strict: non-canonical encodings are rejected |
| Cipher suites | `AES_256_GCM_SHA512_128` (default) and `AES_128_GCM_SHA256_128` |
| Key and salt derivation | RFC 9605 section 4.4.2, HKDF with the suite's hash |
| Nonce | 12 bytes, the derived salt XOR the counter |
| Tag | 16 bytes |
| Associated data | The SFrame header, followed for media by 3 bytes that bind the media type |
| Ratchet | HKDF with the suite's hash, salted with `ratchetSalt` |

DataChannel messages are plain RFC 9605 ciphertexts. Media frames add the media type to the associated data, and H.264 adds the wrapping described next. Both are choices of this package, so **both ends of a call must use this package.** Interoperability with other SFrame implementations is not a goal of `0.1.0` and is not tested.

### H.264

An H.264 receiver needs the stream's parameter sets (SPS and PPS) before it can configure a decoder, and Chromium's packet handling looks for them. So for H.264:

- The whole encoded frame, including its parameter sets, is encrypted.
- A copy of the leading SPS and PPS is placed in front of the ciphertext, in the clear.
- The ciphertext is wrapped so that it remains a syntactically valid H.264 stream.

What this means:

- An observer learns the resolution, profile and level of the video. They do not learn picture content.
- The cleartext copy is not authenticated. Tampering with it can break decoding, which is a denial of service. The decoder itself is fed the authenticated parameter sets from inside the decrypted frame.

VP8, VP9, AV1 and H.265 have no such prefix. The whole frame is ciphertext. They need `requireFrameEncryption: true` on both peers, which also switches the engine to a packetization that does not need to read the payload. Opus audio is encrypted whole.

### Backends

No cipher is implemented in this repository. The primitives come from the platform:

| Platform | AES-GCM, HKDF, SHA-2 |
| --- | --- |
| iOS | Apple CryptoKit |
| Android | mbedTLS 3.6, linked from `nitro-networking` |
| Host tests in CI | OpenSSL 3 |

All three are run against the same vectors, so a difference between backends shows up as a test failure.

### Tests

| Area | Vectors |
| --- | --- |
| AES-GCM | NIST SP 800-38D |
| SHA-256, SHA-512 | FIPS 180-4 |
| HMAC | RFC 4231 |
| HKDF | RFC 5869 |
| SFrame | RFC 9605 Appendix C |
| Frame cryptor behavior | Replay windows, ratchet budget, counters, key lifetimes, native bridge reference counting |

They run in CI on Linux and macOS under AddressSanitizer and UndefinedBehaviorSanitizer, and the frame cryptor tests run again under ThreadSanitizer. The on-device suite also covers a ratchet, a tampered message and a wrong key across a real connection.

## The engine hook

Frames are encrypted natively, on the engine's own threads. They never enter JavaScript.

On the bundled Chromium M159 engine, cryptors attach through `FrameTransformerInterface` for standard H.264 and Opus calls (`requireFrameEncryption: false`). The transformer receives each encoded frame together with exact codec and keyframe metadata and fails closed (drops the frame) if a non-H.264 video codec appears on a standard codec-specific RTP packetizer.

When a `PeerConnection` is created with `requireFrameEncryption: true` (for "never unencrypted" calls or for VP8, VP9, AV1 and H.265 with generic packetization), `attachFrameCryptor()` and `attachFrameDecryptor()` automatically route through `FrameEncryptorInterface` and `FrameDecryptorInterface`, which Chromium's `require_frame_encryption` gate checks. Older engines that only expose `FrameEncryptorInterface`/`FrameDecryptorInterface` use the same path. If neither hook exists they throw, so you find out at attach time and not by sending plaintext.

### Relationship to upstream SFrame work

The WebRTC project is developing SFrame support of its own, under `api/sframe` in the upstream source tree. This package does not use it. It implements RFC 9605 itself, on top of the generic frame transformer hook.

The intent is to follow that work and to prefer the engine's implementation once it is complete in a stable milestone and reachable from the platform SDKs. Keeping the header, key derivation and cipher suites to RFC 9605 is what makes that move possible. Until then, treat the wire format as specific to this package.

## Checklist for your integration

- [ ] Keys are generated on devices, from a cryptographically secure random source, and are at least 16 bytes.
- [ ] Keys reach other devices in a form your servers cannot read.
- [ ] Users, or your app on their behalf, can verify who they exchanged keys with.
- [ ] Each sender has its own key or its own key id.
- [ ] Media and messages use different keys.
- [ ] When someone leaves, the remaining participants get a new random key.
- [ ] `requireFrameEncryption: true` is set if calls must never be unencrypted.
- [ ] Cryptors are attached to every sender and every receiver, including ones added mid-call.
- [ ] Your UI tells the user honestly whether the call is end-to-end encrypted.
- [ ] You watch `getStats().decryptionFailures`. A steady stream of failures means a key mismatch or an attack.

## Reporting a vulnerability

Please do not post the details of a suspected vulnerability in a public issue. Report it privately using [GitHub's private vulnerability reporting](https://github.com/qusaieilouti99/nitro-ui-webrtc/security/advisories/new).
