import { afterEach, describe, expect, it, render, waitFor } from 'nitro-ui-harness'
import {
  AudioSession,
  MediaDevices,
  PeerConnection,
  RtpTransceiver,
  WebRTCDebug,
  type DataChannel,
  type MediaStreamTrack,
  type TrackEvent,
} from 'nitro-ui-webrtc'
import {
  EncryptedDataChannel,
  FrameCryptor,
  KeyProvider,
  attachFrameCryptor,
  attachFrameDecryptor,
  isNativeMediaEncryptionSupported,
} from 'nitro-ui-webrtc-e2ee'
import { RTCVideoView } from 'nitro-ui-webrtc-view'

function bytesFrom(values: number[]): ArrayBuffer {
  const buf = new Uint8Array(values)
  return buf.buffer
}

function makeKey(seed: number): ArrayBuffer {
  const key = new Uint8Array(32)
  for (let i = 0; i < key.length; i++) {
    key[i] = (seed + i * 17) & 0xff
  }
  return key.buffer
}

async function connectLoopback(
  pcA: PeerConnection,
  pcB: PeerConnection
): Promise<void> {
  const subA = pcA.addOnIceCandidateListener((candidate) => {
    if (candidate) {
      pcB.addIceCandidate(candidate).catch(() => {})
    }
  })
  const subB = pcB.addOnIceCandidateListener((candidate) => {
    if (candidate) {
      pcA.addIceCandidate(candidate).catch(() => {})
    }
  })

  try {
    const offer = await pcA.createOffer({})
    await pcA.setLocalDescription(offer)
    await pcB.setRemoteDescription(offer)

    const answer = await pcB.createAnswer({})
    await pcB.setLocalDescription(answer)
    await pcA.setRemoteDescription(answer)

    await waitFor(
      () => {
        expect(pcA.connectionState).toBe('connected')
        expect(pcB.connectionState).toBe('connected')
      },
      { timeout: 10000, interval: 50 }
    )
  } finally {
    subA.remove()
    subB.remove()
  }
}

describe('nitro-ui-webrtc native loopback harness', () => {
  const openConnections: PeerConnection[] = []

  afterEach(() => {
    while (openConnections.length > 0) {
      const pc = openConnections.pop()
      try {
        pc?.close()
      } catch {
        // ignore double-close
      }
    }
  })

  it('connects two real PeerConnections, echoes UTF-8 and binary ArrayBuffers, and preserves pre-listener FIFO order', async () => {
    const pcA = new PeerConnection({ iceServers: [] })
    const pcB = new PeerConnection({ iceServers: [] })
    openConnections.push(pcA, pcB)

    let remoteChannel: DataChannel | undefined
    const dcSub = pcB.addOnDataChannelListener((channel) => {
      remoteChannel = channel
    })

    const localChannel = pcA.createDataChannel('echo-lab', { ordered: true })
    await connectLoopback(pcA, pcB)

    await waitFor(
      () => {
        expect(localChannel.readyState).toBe('open')
        expect(remoteChannel?.readyState).toBe('open')
      },
      { timeout: 5000, interval: 25 }
    )

    // Send messages BEFORE remoteChannel registers listeners (verifies pre-listener buffering + FIFO)
    const sentTexts = ['first-0', 'second-1 🌍', 'third-2', 'fourth-3']
    for (const msg of sentTexts) {
      expect(localChannel.sendText(msg)).toBe(true)
    }

    const expectedBinary = new Uint8Array(256)
    for (let i = 0; i < expectedBinary.length; i++) {
      expectedBinary[i] = (i * 31 + 7) & 0xff
    }
    expect(localChannel.sendBinary(expectedBinary.buffer)).toBe(true)

    // Brief pause so SCTP delivers packets into native pre-listener buffers
    await new Promise((r) => setTimeout(r, 80))

    const receivedTexts: string[] = []
    const receivedBinaries: Uint8Array[] = []
    const textSub = remoteChannel!.addOnTextMessageListener((text) => {
      receivedTexts.push(text)
    })
    const binSub = remoteChannel!.addOnBinaryMessageListener((buf) => {
      receivedBinaries.push(new Uint8Array(buf))
    })

    // Also send one more live message right after attaching to verify live never overtakes buffered
    expect(localChannel.sendText('fifth-4')).toBe(true)

    await waitFor(
      () => {
        expect(receivedTexts).toEqual([...sentTexts, 'fifth-4'])
        expect(receivedBinaries.length).toBe(1)
      },
      { timeout: 5000, interval: 25 }
    )

    expect(Array.from(receivedBinaries[0]!)).toEqual(Array.from(expectedBinary))

    // Verify stats work on connected peer
    const stats = await pcA.getStats()
    expect(stats.entries.length).toBeGreaterThan(0)

    textSub.remove()
    binSub.remove()
    dcSub.remove()
    localChannel.close()
    remoteChannel!.close()
    pcA.close()
    pcB.close()
    openConnections.length = 0

    // Native leak gate: active handles return to 0 after teardown
    await waitFor(
      () => {
        const debug = WebRTCDebug.getStats()
        expect(debug.activePeerConnections).toBe(0)
        expect(debug.activeDataChannels).toBe(0)
      },
      { timeout: 3000, interval: 50 }
    )
  }, 20000)

  it('round-trips C++20 SFrame EncryptedDataChannel (bidirectional keys, ratchet, tamper refusal) and native RTP cryptor attach/detach', async () => {
    const pcA = new PeerConnection({ iceServers: [] })
    const pcB = new PeerConnection({ iceServers: [] })
    openConnections.push(pcA, pcB)

    // Attach video transceiver to verify native RTP frame cryptor bridge attach/detach
    const tx = pcA.addTransceiver('video', { direction: 'sendrecv' })
    const rxCaps = RtpTransceiver.getCapabilities('video')
    expect(rxCaps.length).toBeGreaterThan(0)

    let remoteChannel: DataChannel | undefined
    const dcSub = pcB.addOnDataChannelListener((ch) => {
      remoteChannel = ch
    })
    const localChannel = pcA.createDataChannel('sframe-lab', { ordered: true })

    await connectLoopback(pcA, pcB)
    await waitFor(() => {
      expect(localChannel.readyState).toBe('open')
      expect(remoteChannel?.readyState).toBe('open')
    })

    const kpAtoB = new KeyProvider({ ratchetSalt: 'harness-a2b', sharedKeyMode: true })
    const kpBtoA = new KeyProvider({ ratchetSalt: 'harness-b2a', sharedKeyMode: true })
    kpAtoB.setSharedKey(makeKey(11), 0)
    kpBtoA.setSharedKey(makeKey(22), 0)

    const encA = new FrameCryptor('peer-a', kpAtoB)
    const decA = new FrameCryptor('peer-b', kpBtoA)
    const encB = new FrameCryptor('peer-b', kpBtoA)
    const decB = new FrameCryptor('peer-a', kpAtoB)

    // Verify Chromium M159 FrameTransformerInterface bridge attachment & clean detach
    expect(tx.sender.supportsNativeFrameTransform).toBe(true)
    expect(tx.receiver.supportsNativeFrameTransform).toBe(true)
    expect(tx.sender.requiresFrameEncryption).toBe(false)
    expect(tx.receiver.requiresFrameEncryption).toBe(false)
    expect(isNativeMediaEncryptionSupported(tx.sender)).toBe(true)
    expect(isNativeMediaEncryptionSupported(tx.receiver)).toBe(true)
    const attachment = attachFrameCryptor(tx.sender, encA)
    attachment.detach()
    const rxAttachment = attachFrameDecryptor(tx.receiver, decA)
    rxAttachment.detach()

    // Verify `requireFrameEncryption: true` propagates to sender/receiver so attach helpers
    // route through FrameEncryptorInterface/FrameDecryptorInterface (Chromium's required gate).
    const strictPc = new PeerConnection({ iceServers: [], requireFrameEncryption: true })
    openConnections.push(strictPc)
    const strictTx = strictPc.addTransceiver('video', { direction: 'sendrecv' })
    expect(strictTx.sender.requiresFrameEncryption).toBe(true)
    expect(strictTx.receiver.requiresFrameEncryption).toBe(true)
    expect(isNativeMediaEncryptionSupported(strictTx.sender)).toBe(true)
    expect(isNativeMediaEncryptionSupported(strictTx.receiver)).toBe(true)
    const strictEncAttach = attachFrameCryptor(strictTx.sender, encA)
    const strictDecAttach = attachFrameDecryptor(strictTx.receiver, decA)
    strictEncAttach.detach()
    strictDecAttach.detach()
    strictPc.close()
    openConnections.pop()

    const secureA = new EncryptedDataChannel(localChannel, { encryptor: encA, decryptor: decA })
    const secureB = new EncryptedDataChannel(remoteChannel!, { encryptor: encB, decryptor: decB })

    const bInbox: string[] = []
    const aInbox: string[] = []
    const subB = secureB.addOnMessageListener((ev) => {
      if (ev.verified && typeof ev.text === 'string') bInbox.push(ev.text)
    })
    const subA = secureA.addOnMessageListener((ev) => {
      if (ev.verified && typeof ev.text === 'string') aInbox.push(ev.text)
    })

    expect(secureA.sendText('hello from A 🔐').sent).toBe(true)
    expect(secureB.sendText('reply from B 🔑').sent).toBe(true)

    await waitFor(() => {
      expect(bInbox).toEqual(['hello from A 🔐'])
      expect(aInbox).toEqual(['reply from B 🔑'])
    })

    // Ratchet A->B key and verify exportSharedKey + continued decryption
    kpAtoB.ratchetSharedKey(0)
    const exported = kpAtoB.exportSharedKey(0)
    expect(exported).toBeDefined()
    expect(exported!.byteLength).toBe(32)

    expect(secureA.sendText('after-ratchet').sent).toBe(true)
    await waitFor(() => {
      expect(bInbox).toEqual(['hello from A 🔐', 'after-ratchet'])
    })

    // Wrong key refusal
    const wrongKp = new KeyProvider({ ratchetSalt: 'harness-wrong', sharedKeyMode: true })
    wrongKp.setSharedKey(makeKey(99), 0)
    const wrongEnc = new FrameCryptor('attacker', wrongKp)
    const spoofed = wrongEnc.encryptFrame(bytesFrom([1, 2, 3, 4]), 1)
    let refused = false
    const refuseSub = secureB.addOnMessageListener((ev) => {
      if (!ev.verified) refused = true
    })
    localChannel.sendBinary(spoofed)
    await waitFor(() => {
      expect(refused).toBe(true)
    })

    refuseSub.remove()
    subA.remove()
    subB.remove()
    localChannel.close()
    remoteChannel!.close()
    dcSub.remove()
    pcA.close()
    pcB.close()
    openConnections.length = 0
  }, 20000)

  it('mounts and unmounts native <RTCVideoView /> cleanly without leaking activeVideoViews', async () => {
    const baseline = WebRTCDebug.getStats().activeVideoViews
    const { unmount } = await render(
      <RTCVideoView
        track={undefined}
        objectFit="cover"
        mirror={true}
        layout={{ width: 160, height: 120 }}
      />
    )

    await waitFor(
      () => {
        expect(WebRTCDebug.getStats().activeVideoViews).toBeGreaterThanOrEqual(baseline + 1)
      },
      { timeout: 5000, interval: 50 }
    )

    unmount()

    // Native view leak gate: activeVideoViews must return to baseline after unmount
    await waitFor(
      () => {
        expect(WebRTCDebug.getStats().activeVideoViews).toBe(baseline)
      },
      { timeout: 5000, interval: 50 }
    )

    expect(WebRTCDebug.getStats().activePeerConnections).toBe(0)
  }, 15000)

  it('adds a real media track with streamIds, delivers ontrack with non-empty streamIds, and preserves canonical wrapper identity', async () => {
    const pcA = new PeerConnection({ iceServers: [] })
    const pcB = new PeerConnection({ iceServers: [] })
    openConnections.push(pcA, pcB)

    let track: MediaStreamTrack | undefined
    let ownsTrack = false
    let sourcePc: PeerConnection | undefined
    try {
      const media = await MediaDevices.getUserMedia({ enableVideo: true })
      track = media.videoTrack
      ownsTrack = track !== undefined
    } catch {
      try {
        const media = await MediaDevices.getUserMedia({ enableAudio: true })
        track = media.audioTrack
        ownsTrack = track !== undefined
      } catch {
        // Fallback for emulators without runtime camera/microphone grants:
        // borrow a real Chromium track created by a recvonly transceiver.
        sourcePc = new PeerConnection({ iceServers: [] })
        openConnections.push(sourcePc)
        const helperTx = sourcePc.addTransceiver('video', { direction: 'recvonly' })
        track = helperTx.receiver.track
      }
    }

    expect(track).toBeDefined()

    const receivedTracks: TrackEvent[] = []
    const trackSub = pcB.addOnTrackListener((ev) => {
      receivedTracks.push(ev)
    })

    const sender = pcA.addTrack(track!, ['stream-a'])

    // Verify canonical wrapper identity on local sender & track
    const senders = pcA.getSenders()
    expect(senders.length).toBe(1)
    expect(senders[0]).toBe(sender)
    expect(sender.track).toBe(track)
    expect(senders[0]?.track).toBe(track)

    await connectLoopback(pcA, pcB)

    await waitFor(
      () => {
        expect(receivedTracks.length).toBeGreaterThanOrEqual(1)
      },
      { timeout: 5000, interval: 25 }
    )

    const ev = receivedTracks[0]!
    expect(ev.track.kind).toBe(track!.kind)
    expect(ev.streamIds.length).toBeGreaterThan(0)
    expect(ev.streamIds).toContain('stream-a')
    expect(ev.receiver.track).toBe(ev.track)
    if (ev.transceiver !== undefined) {
      expect(ev.transceiver.receiver).toBe(ev.receiver)
    }
    expect(pcB.getReceivers()).toContain(ev.receiver)

    trackSub.remove()
    if (ownsTrack) {
      track!.stop()
    }
    pcA.close()
    pcB.close()
    sourcePc?.close()
    openConnections.length = 0

    await waitFor(
      () => {
        expect(WebRTCDebug.getStats().activePeerConnections).toBe(0)
      },
      { timeout: 3000, interval: 50 }
    )
  }, 20000)

  it('queries AudioSession routes and MediaDevices without throwing and keeps signaling dispatch off UI thread', async () => {
    const routes = AudioSession.getAvailableRoutes()
    expect(Array.isArray(routes)).toBe(true)

    const devices = await MediaDevices.enumerateDevices()
    expect(Array.isArray(devices)).toBe(true)

    const pc = new PeerConnection({ iceServers: [] })
    openConnections.push(pc)
    const t0 = performance.now()
    const offerPromise = pc.createOffer({})
    const dispatchMs = performance.now() - t0
    // Offloaded signaling dispatch should return Promise immediately without waiting on Chromium signaling thread
    expect(dispatchMs).toBeLessThan(25)
    const offer = await offerPromise
    expect(offer.type).toBe('offer')
    expect(offer.sdp.includes('v=0')).toBe(true)

    pc.close()
    openConnections.length = 0
  }, 15000)
})
