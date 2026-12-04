# 🔒 `nitro-ui-webrtc-e2ee`

**Shared C++20 End-to-End Encryption plugin for [`nitro-ui-webrtc`](../nitro-ui-webrtc/README.md).**

Compiled once from a single zero-dependency C++20 codebase for both iOS and Android via Nitro v1 C++ `HybridObject`s:

- **NIST AES-256-GCM** authenticated encryption (16-byte authentication tag, 1-bit tamper rejection)
- **RFC 5869 HKDF-SHA256** key derivation and forward-secret automatic key ratcheting
- **SFrame framing** with compact key ID & frame counter headers
- **`EncryptedDataChannel`** high-level wrapper with live mid-call `enabled` toggling and wire hex inspection
- **ABI-stable C Bridge (`NitroFrameCryptorBridge`)** for attaching directly to Chromium RTP senders and receivers off the UI thread with zero Chromium header dependencies

---

## 📦 Installation

```bash
bun add nitro-ui-webrtc nitro-ui-webrtc-e2ee
bun run nitro-ui prepare
```

---

## 🚀 Usage

### 1. Live-Toggleable Encrypted DataChannel

```ts
import { EncryptedDataChannel, FrameCryptor, KeyProvider } from 'nitro-ui-webrtc-e2ee'

const keys = new KeyProvider({
  sharedKeyMode: true,
  ratchetWindowSize: 16,
  ratchetSalt: 'my-room-domain-salt',
})
keys.setSharedKey(roomKey32Bytes, 0)

const cryptor = new FrameCryptor('room-1', keys)
const secureChannel = new EncryptedDataChannel(dataChannel, cryptor, true)

secureChannel.addOnMessageListener((event) => {
  if (event.wireEncrypted && event.verified) {
    console.log('Verified AES-256-GCM:', event.text, 'Wire:', event.wireHexPreview)
  } else if (!event.wireEncrypted) {
    console.log('Plaintext:', event.text)
  } else {
    console.warn('Tampered or wrong key:', event.error)
  }
})

secureChannel.sendText('Hello over AES-256-GCM')
keys.ratchetSharedKey(0) // Receiver auto-ratchets on next packet
secureChannel.enabled = false // Toggle cleanly to plaintext mid-call
```

### 2. Direct Native RTP Media-Packet Attachment

```ts
rtpSender.setNativeFrameEncryptor(cryptor.getNativeEncryptorHandle())
rtpReceiver.setNativeFrameDecryptor(cryptor.getNativeDecryptorHandle())
```

---

## 📄 License

MIT © [Qusai Eilouti](https://github.com/qusaieilouti99)
