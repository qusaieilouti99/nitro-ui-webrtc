import { describe, expect, test } from 'bun:test'
import { mock } from 'bun:test'

// Lightweight in-memory WebRTC + E2EE mocks to verify CallEnd's coordination protocol:
// - 'seal' -> 'opening' handshake (opener enabled before sealer)
// - immediate unseal on setSealMedia(false) (no 400ms mid-GOP drop timer)
// - one bidirectional EncryptedDataChannel per end ({ encryptor, decryptor }), switched on both ends
//   together by 'seal-messages' / 'unseal-messages' so plaintext toggles keep downgrade protection
// - the message sealing state is said again when `control` opens, so an early toggle is not lost
// - H.264 codec preference ordering on video transceivers
// - key rotation: a sealed KEY_STEP marker, or a 'key-step' word on `control` while in plain text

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

  /** How many binary (sealed) listeners this channel has: one per EncryptedDataChannel wrapper. */
  get wrapperCount() {
    return this.binListeners.size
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

const { prioritizeCodecs } = await import('../../../packages/nitro-ui-webrtc/src/simulcast')

mock.module('nitro-ui-webrtc', () => ({
  PeerConnection: MockPeerConnection,
  RtpTransceiver: {
    getCapabilities: (_kind: string) => [
      { mimeType: 'video/VP8', clockRate: 90000 },
      { mimeType: 'video/H264', clockRate: 90000 },
      { mimeType: 'video/rtx', clockRate: 90000 },
    ],
  },
  prioritizeCodecs,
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

type Arrival = { accepted: boolean; text: string; sealed: boolean }

/** What the tests read from inside a CallEnd. */
type Internals = {
  messageOpening: MockFrameCryptor
  messageOutKeys: MockKeyProvider
  messageInKeys: MockKeyProvider
}

function inside(end: unknown): Internals {
  return end as Internals
}

/** A caller that sends camera and microphone, and a callee that only receives, as in the loopback call. */
function makePair() {
  createdConnections.length = 0
  const callerInbox: Arrival[] = []
  const calleeInbox: Arrival[] = []
  const changes = { caller: 0, callee: 0 }

  const caller = new CallEnd({
    role: 'caller',
    secret: 'room-1',
    configuration: {},
    video: { id: 'cam-1', kind: 'video' } as never,
    audio: { id: 'mic-1', kind: 'audio' } as never,
    events: {
      onIceCandidate: () => {},
      onTrack: () => {},
      onMessage: (m) => callerInbox.push(m),
      onChange: () => {
        changes.caller += 1
      },
    },
  })
  const callee = new CallEnd({
    role: 'callee',
    secret: 'room-1',
    configuration: {},
    events: {
      onIceCandidate: () => {},
      onTrack: () => {},
      onMessage: (m) => calleeInbox.push(m),
      onChange: () => {
        changes.callee += 1
      },
    },
  })

  const callerPc = createdConnections[0]
  const calleePc = createdConnections[1]
  const calleeMessages = new MockDataChannel('messages')
  const calleeControl = new MockDataChannel('control')

  return {
    caller,
    callee,
    callerPc,
    calleePc,
    callerInbox,
    calleeInbox,
    changes,
    callerMessages: callerPc.channels.get('messages')!,
    calleeMessages,
    /** The far end's tracks and channels arrive, then `messages` opens. `control` is opened separately. */
    openMessages() {
      calleePc.deliverRemoteTrack('video', 'remote-v1')
      calleePc.deliverRemoteTrack('audio', 'remote-a1')
      calleePc.deliverRemoteDataChannel(calleeMessages)
      calleePc.deliverRemoteDataChannel(calleeControl)
      wireChannels(callerPc.channels.get('messages')!, calleeMessages)
    },
    openControl() {
      wireChannels(callerPc.channels.get('control')!, calleeControl)
    },
  }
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

    // Toggling message E2EE OFF switches the far end over control so plaintext is accepted
    caller.setSealMessages(false)
    expect(callee.sealMessages).toBe(false)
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

  test('wraps the messages channel once per end and carries sealed messages in both directions', () => {
    const pair = makePair()
    pair.openMessages()
    pair.openControl()

    // One EncryptedDataChannel per end: a single sealed listener on each side of the channel.
    expect(pair.callerMessages.wrapperCount).toBe(1)
    expect(pair.calleeMessages.wrapperCount).toBe(1)

    expect(pair.caller.send('to callee')?.sealed).toBe(true)
    expect(pair.callee.send('to caller')?.sealed).toBe(true)
    expect(pair.calleeInbox).toEqual([{ accepted: true, text: 'to callee', sealed: true }])
    expect(pair.callerInbox).toEqual([{ accepted: true, text: 'to caller', sealed: true }])

    // Either end can switch sealing off. Both follow, and both are told so their screens can show it.
    const before = { ...pair.changes }
    pair.callee.setSealMessages(false)
    expect(pair.caller.sealMessages).toBe(false)
    expect(pair.callee.sealMessages).toBe(false)
    expect(pair.changes.caller).toBe(before.caller + 1)
    expect(pair.changes.callee).toBe(before.callee + 1)

    expect(pair.caller.send('plain to callee')?.sealed).toBe(false)
    expect(pair.callee.send('plain to caller')?.sealed).toBe(false)
    expect(pair.calleeInbox.at(-1)).toEqual({ accepted: true, text: 'plain to callee', sealed: false })
    expect(pair.callerInbox.at(-1)).toEqual({ accepted: true, text: 'plain to caller', sealed: false })

    // Back on: plaintext is refused again, so a downgrade cannot slip through.
    pair.caller.setSealMessages(true)
    expect(pair.callee.sealMessages).toBe(true)
    pair.callerMessages.sendText('forged plaintext')
    expect(pair.calleeInbox.at(-1)).toEqual({ accepted: false, text: '', sealed: false })

    pair.caller.close()
    pair.callee.close()
  })

  test('rotates the key while messages are in plain text without a refused message, and stays in step', () => {
    const pair = makePair()
    pair.openMessages()
    pair.openControl()

    expect(pair.caller.send('sealed first')?.sealed).toBe(true)
    pair.caller.setSealMessages(false)
    const arrivals = pair.calleeInbox.length

    // Nothing sealed may cross in plain text: no marker is sent, so nothing can be refused.
    expect(pair.caller.rotateKey()).toBe(true)
    expect(pair.caller.rotateKey()).toBe(true)
    expect(pair.calleeInbox.length).toBe(arrivals)
    expect(pair.calleeInbox.every((m) => m.accepted)).toBe(true)

    // The far end's copy of the caller's key walked forward with it, over `control`.
    expect(inside(pair.callee).messageInKeys.keyVersion).toBe(inside(pair.caller).messageOutKeys.keyVersion)

    expect(pair.caller.send('still plain')?.sealed).toBe(false)
    expect(pair.calleeInbox.at(-1)).toEqual({ accepted: true, text: 'still plain', sealed: false })

    // Sealing again uses the rotated key, and the far end opens it at once.
    pair.caller.setSealMessages(true)
    expect(pair.caller.send('sealed after rotating in plain text')?.sealed).toBe(true)
    expect(pair.calleeInbox.at(-1)).toEqual({
      accepted: true,
      text: 'sealed after rotating in plain text',
      sealed: true,
    })
    expect(inside(pair.callee).messageOpening.getStats().decryptionFailures).toBe(0)

    pair.caller.close()
    pair.callee.close()
  })

  test('says the message sealing state again when control opens, so an early toggle is not lost', () => {
    const pair = makePair()
    pair.openMessages()

    // `messages` is open but `control` is not: the word cannot leave yet.
    pair.caller.setSealMessages(false)
    expect(pair.caller.sealMessages).toBe(false)
    expect(pair.callee.sealMessages).toBe(true)

    // A rotation in plain text needs `control` too. It reports that it did not happen.
    const version = inside(pair.caller).messageOutKeys.keyVersion
    expect(pair.caller.rotateKey()).toBe(false)
    expect(inside(pair.caller).messageOutKeys.keyVersion).toBe(version)

    pair.openControl()
    expect(pair.callee.sealMessages).toBe(false)

    expect(pair.caller.send('plain from the start')?.sealed).toBe(false)
    expect(pair.calleeInbox).toEqual([{ accepted: true, text: 'plain from the start', sealed: false }])
    expect(pair.callee.send('plain reply')?.sealed).toBe(false)
    expect(pair.callerInbox).toEqual([{ accepted: true, text: 'plain reply', sealed: false }])

    // The media handshake that also waits for `control` still completes.
    expect(pair.caller.media).toBe('sealed')

    pair.caller.close()
    pair.callee.close()
  })
})
