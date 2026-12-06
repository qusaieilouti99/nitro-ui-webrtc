# nitro-ui-webrtc-e2ee

## 0.1.1

- Published via tokenless GitHub Actions OIDC Trusted Publishing with SLSA v1 provenance (no runtime or API changes from `0.1.0`).

## 0.1.0

First public release. Optional end-to-end encryption for `nitro-ui-webrtc` media and DataChannels, built on SFrame (RFC 9605) with AES-GCM.

### Highlights

- **Keys.** `KeyProvider` holds per-participant or shared keys, each under a key index (KID), with HKDF ratcheting and the `AES_256_GCM_SHA512_128` (default) and `AES_128_GCM_SHA256_128` cipher suites.
- **Media.** `attachFrameCryptor(sender, cryptor)` and `attachFrameDecryptor(receiver, cryptor)` encrypt audio and video frames natively, on Chromium's own threads. Frames never pass through JavaScript.
- **DataChannels.** `EncryptedDataChannel` seals text and binary messages, tells you whether each incoming message was verified, and exposes a hex preview of the bytes on the wire.
- **Fails closed.** A frame that cannot be decrypted or encrypted is dropped. It is never passed through in the clear.
- **Replay and abuse limits.** A 1024-frame replay window keyed strictly on authenticated SFrame metadata (immune to SSRC rewriting), and a fixed budget on ratchet searches so forged frames cannot force unbounded key derivation.
- **Platform crypto.** Apple CryptoKit on iOS, mbedTLS on Android, and OpenSSL for the host test suite. No hand-written ciphers.

### Platform notes

- Your app owns key exchange. This package encrypts with the keys you give it and does not authenticate participants.
- Uses the engine's encoded frame transformer hook on Chromium M159, and falls back to the frame encryptor hook on engines that only provide that one.
- With H.264, parameter sets (SPS/PPS) stay readable so the receiver can configure its decoder. VP8, VP9, AV1 and H.265 need `requireFrameEncryption: true` on both peers.
- Tested against NIST, RFC 5869 and RFC 9605 vectors under ASan, UBSan and TSan. Not yet reviewed by an independent auditor.
