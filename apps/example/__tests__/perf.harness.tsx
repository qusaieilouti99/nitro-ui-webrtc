import { afterEach, describe, expect, it, waitFor } from 'nitro-ui-harness'
import { PeerConnection, WebRTCDebug, type DataChannel } from 'nitro-ui-webrtc'
import { FrameCryptor, KeyProvider } from 'nitro-ui-webrtc-e2ee'

function makeKey(seed: number): ArrayBuffer {
  const key = new Uint8Array(32)
  for (let i = 0; i < key.length; i++) {
    key[i] = (seed + i * 29) & 0xff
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

describe('nitro-ui-webrtc native performance benchmarks', () => {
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

  it('measures PeerConnection construction time and offloaded createOffer() UI-thread dispatch latency', async () => {
    // Warm up WebRTCEngine factory & JSI hybrid class bindings once
    const warmup = new PeerConnection({ iceServers: [] })
    await warmup.createOffer({})
    warmup.close()

    const ITERATIONS = 5
    const constructTimes: number[] = []
    for (let i = 0; i < ITERATIONS; i++) {
      const t0 = performance.now()
      const pc = new PeerConnection({ iceServers: [] })
      constructTimes.push(performance.now() - t0)
      pc.close()
    }

    const totalConstructMs = constructTimes.reduce((sum, ms) => sum + ms, 0)
    const avgConstructMs = totalConstructMs / ITERATIONS
    const maxConstructMs = Math.max(...constructTimes)
    console.log(
      `[perf] PeerConnection construction (${ITERATIONS}x): avg=${avgConstructMs.toFixed(2)}ms, max=${maxConstructMs.toFixed(2)}ms`
    )
    expect(avgConstructMs).toBeLessThan(250)

    const pc = new PeerConnection({ iceServers: [] })
    openConnections.push(pc)

    const dispatchStart = performance.now()
    const offerPromise = pc.createOffer({})
    const dispatchMs = performance.now() - dispatchStart
    console.log(
      `[perf] PeerConnection.createOffer() UI-thread dispatch: ${dispatchMs.toFixed(3)}ms`
    )
    // Offloaded signaling must return the Promise immediately without blocking the UI thread
    expect(dispatchMs).toBeLessThan(10)

    const offer = await offerPromise
    expect(offer.type).toBe('offer')
    expect(offer.sdp.includes('v=0')).toBe(true)

    pc.close()
    openConnections.length = 0

    await waitFor(
      () => {
        expect(WebRTCDebug.getStats().activePeerConnections).toBe(0)
      },
      { timeout: 3000, interval: 50 }
    )
  }, 15000)

  it('measures 100x DataChannel.sendBinary(1024 bytes) loopback throughput', async () => {
    const MESSAGE_COUNT = 100
    const PAYLOAD_BYTES = 1024

    const pcA = new PeerConnection({ iceServers: [] })
    const pcB = new PeerConnection({ iceServers: [] })
    openConnections.push(pcA, pcB)

    let remoteChannel: DataChannel | undefined
    const dcSub = pcB.addOnDataChannelListener((channel) => {
      remoteChannel = channel
    })
    const localChannel = pcA.createDataChannel('perf-binary', { ordered: true })

    await connectLoopback(pcA, pcB)
    await waitFor(
      () => {
        expect(localChannel.readyState).toBe('open')
        expect(remoteChannel?.readyState).toBe('open')
      },
      { timeout: 5000, interval: 25 }
    )

    // Pre-allocate payloads so JS allocation overhead is excluded from the timed send loop
    const payloads: ArrayBuffer[] = []
    for (let i = 0; i < MESSAGE_COUNT; i++) {
      const buf = new Uint8Array(PAYLOAD_BYTES)
      buf[0] = i & 0xff
      buf[PAYLOAD_BYTES - 1] = (i ^ 0xa5) & 0xff
      payloads.push(buf.buffer)
    }

    let receivedCount = 0
    let receivedBytes = 0
    let resolveDone!: () => void
    let rejectDone!: (err: Error) => void
    const allReceived = new Promise<void>((resolve, reject) => {
      resolveDone = resolve
      rejectDone = reject
    })

    const timeoutId = setTimeout(() => {
      rejectDone(
        new Error(
          `Timed out waiting for binary loopback packets (${receivedCount}/${MESSAGE_COUNT} received)`
        )
      )
    }, 10000)

    const binSub = remoteChannel!.addOnBinaryMessageListener((buf) => {
      receivedCount += 1
      receivedBytes += buf.byteLength
      if (receivedCount === MESSAGE_COUNT) {
        resolveDone()
      }
    })

    const t0 = performance.now()
    for (let i = 0; i < MESSAGE_COUNT; i++) {
      expect(localChannel.sendBinary(payloads[i]!)).toBe(true)
    }
    const sendMs = performance.now() - t0

    try {
      await allReceived
    } finally {
      clearTimeout(timeoutId)
    }
    const e2eMs = performance.now() - t0

    const totalBytes = MESSAGE_COUNT * PAYLOAD_BYTES
    const msPerMsg = e2eMs / MESSAGE_COUNT
    const mbPerSec = totalBytes / (1024 * 1024) / Math.max(e2eMs / 1000, 1e-6)
    console.log(
      `[perf] DataChannel ${MESSAGE_COUNT}x ${PAYLOAD_BYTES}B binary loopback: ` +
        `send=${sendMs.toFixed(2)}ms, e2e=${e2eMs.toFixed(2)}ms ` +
        `(${msPerMsg.toFixed(3)} ms/msg, ${mbPerSec.toFixed(2)} MB/s)`
    )

    expect(receivedCount).toBe(MESSAGE_COUNT)
    expect(receivedBytes).toBe(totalBytes)
    expect(sendMs).toBeLessThan(1000)
    expect(e2eMs).toBeLessThan(5000)

    binSub.remove()
    dcSub.remove()
    localChannel.close()
    remoteChannel!.close()
    pcA.close()
    pcB.close()
    openConnections.length = 0

    await waitFor(
      () => {
        const debug = WebRTCDebug.getStats()
        expect(debug.activePeerConnections).toBe(0)
        expect(debug.activeDataChannels).toBe(0)
      },
      { timeout: 3000, interval: 50 }
    )
  }, 20000)

  it('measures 100x FrameCryptor.encryptFrame + decryptFrame (16 KB video frame) throughput in MB/s and ms/frame', () => {
    const FRAME_COUNT = 100
    const FRAME_BYTES = 16 * 1024

    const kp = new KeyProvider({ ratchetSalt: 'perf-sframe-salt', sharedKeyMode: true })
    kp.setSharedKey(makeKey(42), 0)

    const enc = new FrameCryptor('perf-sender', kp)
    const dec = new FrameCryptor('perf-sender', kp)

    const plaintext = new Uint8Array(FRAME_BYTES)
    for (let i = 0; i < FRAME_BYTES; i++) {
      plaintext[i] = (i * 131 + 17) & 0xff
    }

    // Warm up HKDF key derivation and verify round-trip fidelity
    const warmCipher = enc.encryptFrame(plaintext.buffer, 0)
    const warmPlain = new Uint8Array(dec.decryptFrame(warmCipher))
    expect(warmPlain.byteLength).toBe(FRAME_BYTES)
    expect(warmPlain[0]).toBe(plaintext[0])
    expect(warmPlain[FRAME_BYTES - 1]).toBe(plaintext[FRAME_BYTES - 1])

    const ciphertexts: ArrayBuffer[] = new Array(FRAME_COUNT)
    const encStart = performance.now()
    for (let i = 0; i < FRAME_COUNT; i++) {
      ciphertexts[i] = enc.encryptFrame(plaintext.buffer, i + 1)
    }
    const encMs = performance.now() - encStart

    let lastDecrypted: ArrayBuffer | undefined
    const decStart = performance.now()
    for (let i = 0; i < FRAME_COUNT; i++) {
      lastDecrypted = dec.decryptFrame(ciphertexts[i]!)
    }
    const decMs = performance.now() - decStart

    const totalMs = encMs + decMs
    const totalMB = (FRAME_COUNT * FRAME_BYTES) / (1024 * 1024)
    const encMBs = totalMB / Math.max(encMs / 1000, 1e-6)
    const decMBs = totalMB / Math.max(decMs / 1000, 1e-6)
    const combinedMsPerFrame = totalMs / FRAME_COUNT
    const combinedMBs = totalMB / Math.max(totalMs / 1000, 1e-6)

    console.log(
      `[perf] FrameCryptor ${FRAME_COUNT}x ${FRAME_BYTES / 1024}KB SFrame AES-256-GCM: ` +
        `enc=${encMs.toFixed(2)}ms (${encMBs.toFixed(1)} MB/s), ` +
        `dec=${decMs.toFixed(2)}ms (${decMBs.toFixed(1)} MB/s), ` +
        `combined=${totalMs.toFixed(2)}ms (${combinedMsPerFrame.toFixed(3)} ms/frame, ${combinedMBs.toFixed(1)} MB/s)`
    )

    expect(lastDecrypted).toBeDefined()
    expect(lastDecrypted!.byteLength).toBe(FRAME_BYTES)
    const finalBytes = new Uint8Array(lastDecrypted!)
    expect(finalBytes[0]).toBe(plaintext[0])
    expect(finalBytes[FRAME_BYTES - 1]).toBe(plaintext[FRAME_BYTES - 1])

    expect(combinedMsPerFrame).toBeLessThan(20)
    expect(totalMs).toBeLessThan(2000)
  }, 15000)
})
