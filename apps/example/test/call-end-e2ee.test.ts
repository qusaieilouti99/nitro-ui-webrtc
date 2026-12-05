import { describe, expect, test } from 'bun:test'
import { mock } from 'bun:test'

// Lightweight in-memory WebRTC + E2EE mocks to verify CallEnd's coordination protocol:
// - 'seal' -> 'opening' handshake (opener enabled before sealer)
// - immediate unseal on setSealMedia(false) (no 400ms mid-GOP drop timer)
// - 'seal-messages' / 'unseal-messages' sync so plaintext toggles work with downgrade protection
// - H.264 codec preference ordering on video transceivers
// - key rotation + KEY_STEP marker

class MockDataChannel {
  readonly label: string
  readyState: 'connecting' | 'open' | 'closed' = 'connecting'
  peer?: MockDataChannel
  private textListeners = new Set<(text: string) => void>()
  private binListeners = new Set<(buf: ArrayBuffer) => void>()
  private stateListeners = new Set<(state: string) => void>()

  constructor(label: string) {
    this.label = label
  }

  open() {
    this.readyState = 'open'
    for (const cb of this.stateListeners) cb('open')
  }

  notifyOpen() {
    for (const cb of this.stateListeners) cb('open')
  }

  sendText(text: string): boolean {
    if (this.readyState !== 'open' || !this.peer) return false
    for (const cb of this.peer.textListeners) cb(text)
    return true
  }

  sendBinary(buf: ArrayBuffer): boolean {
    if (this.readyState !== 'open' || !this.peer) return false
    for (const cb of this.peer.binListeners) cb(buf)
    return true
  }

  addOnTextMessageListener(cb: (text: string) => void) {
    this.textListeners.add(cb)
    return { remove: () => this.textListeners.delete(cb) }
  }

  addOnBinaryMessageListener(cb: (buf: ArrayBuffer) => void) {
    this.binListeners.add(cb)
    return { remove: () => this.binListeners.delete(cb) }
  }

  addOnStateChangeListener(cb: (state: string) => void) {
    this.stateListeners.add(cb)
    return { remove: () => this.stateListeners.delete(cb) }
  }
}

class MockRtpSender {
  readonly id: string
  readonly supportsNativeFrameEncryption = true
  attachedHandle = 0n
  constructor(id: string) {
    this.id = id
  }
  setNativeFrameEncryptor(handle: bigint) {
    this.attachedHandle = handle
  }
}

class MockRtpReceiver {
  readonly id: string
  readonly supportsNativeFrameDecryption = true
  attachedHandle = 0n
  constructor(id: string) {
    this.id = id
  }
  setNativeFrameDecryptor(handle: bigint) {
    this.attachedHandle = handle
  }
}

class MockTransceiver {
  readonly sender: MockRtpSender
  preferredCodecs: Array<{ mimeType: string }> = []
  constructor(sender: MockRtpSender) {
    this.sender = sender
  }
  setCodecPreferences(codecs: Array<{ mimeType: string }>) {
    this.preferredCodecs = codecs
  }
}

const createdConnections: MockPeerConnection[] = []

class MockPeerConnection {
  senders: MockRtpSender[] = []
  transceivers: MockTransceiver[] = []
  channels = new Map<string, MockDataChannel>()
  trackListeners = new Set<(ev: unknown) => void>()
  dcListeners = new Set<(ch: MockDataChannel) => void>()
  closed = false

  constructor(_config: unknown) {
    createdConnections.push(this)
  }

  addTrack(track: { id: string; kind: string }, _streams: string[]) {
    const sender = new MockRtpSender(`sender-${track.kind}-${track.id}`)
    this.senders.push(sender)
    this.transceivers.push(new MockTransceiver(sender))
    return sender
  }

  getTransceivers() {
    return this.transceivers
  }

  createDataChannel(label: string) {
    const ch = new MockDataChannel(label)
    this.channels.set(label, ch)
    return ch
  }

  addOnIceCandidateListener() {
    return { remove: () => {} }
  }

  addOnTrackListener(cb: (ev: unknown) => void) {
    this.trackListeners.add(cb)
    return { remove: () => this.trackListeners.delete(cb) }
  }

  addOnDataChannelListener(cb: (ch: MockDataChannel) => void) {
    this.dcListeners.add(cb)
    return { remove: () => this.dcListeners.delete(cb) }
  }

  deliverRemoteTrack(kind: 'video' | 'audio', id: string) {
    const receiver = new MockRtpReceiver(`recv-${kind}-${id}`)
    for (const cb of this.trackListeners) {
      cb({ track: { id, kind, enabled: true }, receiver })
    }
    return receiver
  }

  deliverRemoteDataChannel(ch: MockDataChannel) {
    this.channels.set(ch.label, ch)
    for (const cb of this.dcListeners) cb(ch)
  }

  close() {
    this.closed = true
  }
}

class MockKeyProvider {
  keyVersion = 0
  setSharedKey(_key: ArrayBuffer, _idx: number) {
    this.keyVersion = 1
  }
  ratchetSharedKey(_idx: number) {
    this.keyVersion += 1
    return new ArrayBuffer(32)
  }
}

let nextHandle = 1n
class MockFrameCryptor {
  readonly participantId: string
  readonly keys: MockKeyProvider
  enabled = true
  keyIndex = 0
  private readonly handle = nextHandle++
  private encrypted = 0
  private decrypted = 0
  private failures = 0

  constructor(participantId: string, keys: MockKeyProvider) {
    this.participantId = participantId
    this.keys = keys
  }

  getNativeEncryptorHandle() {
    return this.handle
  }
  getNativeDecryptorHandle() {
    return this.handle
  }
  encryptFrame(plain: ArrayBuffer, _counter: number) {
    this.encrypted += 1
    const src = new Uint8Array(plain)
    const out = new Uint8Array(src.length + 1)
    out[0] = this.keys.keyVersion & 0xff
    for (let i = 0; i < src.length; i++) out[i + 1] = src[i] ^ 0x5a
    return out.buffer
  }
  decryptFrame(cipher: ArrayBuffer) {
    const src = new Uint8Array(cipher)
    if (src.length < 1) {
      this.failures += 1
      throw new Error('short')
    }
    const ver = src[0]
    if (ver > this.keys.keyVersion) {
      this.keys.keyVersion = ver // auto-ratchet simulation
    } else if (ver !== this.keys.keyVersion) {
      this.failures += 1
      throw new Error('auth failed')
    }
    const out = new Uint8Array(src.length - 1)
    for (let i = 1; i < src.length; i++) out[i - 1] = src[i] ^ 0x5a
    this.decrypted += 1
    return out.buffer
  }
  getStats() {
    return {
      encryptedFrames: this.encrypted,
      decryptedFrames: this.decrypted,
      decryptionFailures: this.failures,
      keyRatchets: 0,
    }
  }
}

mock.module('nitro-ui-webrtc', () => ({
  PeerConnection: MockPeerConnection,
  RtpTransceiver: {
    getCapabilities: (_kind: string) => ({
      codecs: [
        { mimeType: 'video/VP8', clockRate: 90000 },
        { mimeType: 'video/H264', clockRate: 90000 },
        { mimeType: 'video/rtx', clockRate: 90000 },
      ],
    }),
  },
  prioritizeCodecs: (
    caps: { codecs: Array<{ mimeType: string }> },
    preferred: string[]
  ) => {
    const lower = preferred.map((m) => m.toLowerCase())
    return [
      ...caps.codecs.filter((c) => lower.includes(c.mimeType.toLowerCase())),
      ...caps.codecs.filter((c) => !lower.includes(c.mimeType.toLowerCase())),
    ]
  },
}))

const { EncryptedDataChannel } = await import('../../../packages/nitro-ui-webrtc-e2ee/src/EncryptedDataChannel')
const {
  attachFrameCryptor,
  attachFrameDecryptor,
  isNativeMediaEncryptionSupported,
} = await import('../../../packages/nitro-ui-webrtc-e2ee/src/MediaFrameCryptor')

mock.module('nitro-ui-webrtc-e2ee', () => ({
  EncryptedDataChannel,
  FrameCryptor: MockFrameCryptor,
  KeyProvider: MockKeyProvider,
  attachFrameCryptor,
  attachFrameDecryptor,
  isNativeMediaEncryptionSupported,
}))

const { CallEnd } = await import('../src/call/CallEnd')

function wireChannels(a: MockDataChannel, b: MockDataChannel) {
  a.peer = b
  b.peer = a
  a.readyState = 'open'
  b.readyState = 'open'
  a.notifyOpen()
  b.notifyOpen()
}

describe('CallEnd E2EE coordination & toggle regression suite', () => {
  test('prefers H.264 on video transceiver, seals media via handshake, and unseals immediately without drop timer', () => {
    createdConnections.length = 0
    const received: Array<{ accepted: boolean; text: string; sealed: boolean }> = []

    const caller = new CallEnd({
      role: 'caller',
      secret: 'room-1',
      configuration: {},
      video: { id: 'cam-1', kind: 'video' } as never,
      audio: { id: 'mic-1', kind: 'audio' } as never,
      events: {
        onIceCandidate: () => {},
        onTrack: () => {},
        onMessage: () => {},
        onChange: () => {},
      },
    })

    const callee = new CallEnd({
      role: 'callee',
      secret: 'room-1',
      configuration: {},
      events: {
        onIceCandidate: () => {},
        onTrack: () => {},
        onMessage: (m) => received.push(m),
        onChange: () => {},
      },
    })

    const callerPc = createdConnections[0]
    const calleePc = createdConnections[1]

    // Verify video transceiver prioritized video/H264 ahead of video/VP8
    expect(callerPc.transceivers[0].preferredCodecs[0].mimeType).toBe('video/H264')

    // Deliver remote tracks to callee, then open messages + control DataChannels
    calleePc.deliverRemoteTrack('video', 'remote-v1')
    calleePc.deliverRemoteTrack('audio', 'remote-a1')

    const calleeMessages = new MockDataChannel('messages')
    const calleeControl = new MockDataChannel('control')
    calleePc.deliverRemoteDataChannel(calleeMessages)
    calleePc.deliverRemoteDataChannel(calleeControl)

    wireChannels(callerPc.channels.get('messages')!, calleeMessages)
    wireChannels(callerPc.channels.get('control')!, calleeControl)

    // Handshake completed synchronously: media is now sealed
    expect(caller.media).toBe('sealed')
    expect((callee as unknown as { opening: MockFrameCryptor }).opening.enabled).toBe(true)

    // Toggling media E2EE OFF immediately disables callee's opener (no 400ms drop timer)
    caller.setSealMedia(false)
    expect(caller.media).toBe('off')
    expect((callee as unknown as { opening: MockFrameCryptor }).opening.enabled).toBe(false)

    // Toggling media E2EE back ON re-negotiates and re-enables both sides
    caller.setSealMedia(true)
    expect(caller.media).toBe('sealed')
    expect((callee as unknown as { opening: MockFrameCryptor }).opening.enabled).toBe(true)

    // Encrypted message round-trip
    const s1 = caller.send('hello sealed')
    expect(s1?.sealed).toBe(true)
    expect(received.at(-1)).toEqual({ accepted: true, text: 'hello sealed', sealed: true })

    // Toggling message E2EE OFF syncs peer inbox over control so plaintext is accepted
    caller.setSealMessages(false)
    const s2 = caller.send('hello plain')
    expect(s2?.sealed).toBe(false)
    expect(received.at(-1)).toEqual({ accepted: true, text: 'hello plain', sealed: false })

    // Toggling message E2EE back ON + rotating key works cleanly (KEY_STEP hidden)
    caller.setSealMessages(true)
    expect(caller.rotateKey()).toBe(true)
    const countBefore = received.length
    const s3 = caller.send('after ratchet')
    expect(s3?.sealed).toBe(true)
    expect(received.length).toBe(countBefore + 1)
    expect(received.at(-1)).toEqual({ accepted: true, text: 'after ratchet', sealed: true })

    caller.close()
    callee.close()
  })
})
