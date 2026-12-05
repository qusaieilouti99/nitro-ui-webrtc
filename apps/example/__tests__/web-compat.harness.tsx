import { afterEach, describe, expect, it, waitFor } from 'nitro-ui-harness'
import { WebRTCDebug } from 'nitro-ui-webrtc'
import {
  MediaStream,
  MediaStreamTrack,
  RTCDataChannel,
  RTCIceCandidate,
  RTCPeerConnection,
  RTCRtpReceiver,
  RTCRtpSender,
  RTCRtpTransceiver,
  RTCSessionDescription,
  mediaDevices,
  registerWebRTCGlobals,
} from 'nitro-ui-webrtc-web-compat'

async function connectCompatLoopback(
  pcA: RTCPeerConnection,
  pcB: RTCPeerConnection
): Promise<void> {
  pcA.onicecandidate = (ev) => {
    if (ev.candidate !== null) {
      pcB.addIceCandidate(ev.candidate).catch(() => {})
    }
  }
  pcB.onicecandidate = (ev) => {
    if (ev.candidate !== null) {
      pcA.addIceCandidate(ev.candidate).catch(() => {})
    }
  }

  const offer = await pcA.createOffer()
  await pcA.setLocalDescription(offer)
  await pcB.setRemoteDescription(offer)

  const answer = await pcB.createAnswer()
  await pcB.setLocalDescription(answer)
  await pcA.setRemoteDescription(answer)

  await waitFor(
    () => {
      expect(pcA.connectionState).toBe('connected')
      expect(pcB.connectionState).toBe('connected')
    },
    { timeout: 10000, interval: 50 }
  )
}

describe('nitro-ui-webrtc-web-compat native Chromium harness', () => {
  const openConnections: RTCPeerConnection[] = []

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

  it('runs W3C RTCPeerConnection + RTCDataChannel loopback with lazy pre-listener buffering and exact-once onclose', async () => {
    const pcA = new RTCPeerConnection({ iceServers: [] })
    const pcB = new RTCPeerConnection({ iceServers: [] })
    openConnections.push(pcA, pcB)

    let remoteChannel: RTCDataChannel | undefined
    let remoteOpenCount = 0
    let remoteOpenListenerCount = 0
    pcB.ondatachannel = (ev) => {
      // Intentionally do NOT assign ev.channel.onmessage here to test pre-listener buffering!
      remoteChannel = ev.channel
      ev.channel.onopen = () => {
        remoteOpenCount += 1
      }
      ev.channel.addEventListener('open', () => {
        remoteOpenListenerCount += 1
      })
    }

    const localChannel = pcA.createDataChannel('compat-echo', { ordered: true })

    // Verify send() before channel is open throws InvalidStateError
    let preOpenError: unknown
    try {
      localChannel.send('too-early')
    } catch (err) {
      preOpenError = err
    }
    expect(preOpenError).toBeInstanceOf(Error)
    expect((preOpenError as Error).name).toBe('InvalidStateError')

    await connectCompatLoopback(pcA, pcB)

    expect(pcA.currentLocalDescription?.type).toBe('offer')
    expect(pcA.currentRemoteDescription?.type).toBe('answer')
    expect(pcA.pendingLocalDescription).toBeNull()

    await waitFor(
      () => {
        expect(localChannel.readyState).toBe('open')
        expect(remoteChannel?.readyState).toBe('open')
        expect(remoteOpenCount).toBe(1)
        expect(remoteOpenListenerCount).toBe(1)
      },
      { timeout: 5000, interval: 25 }
    )

    // Send UTF-8 texts, a full Uint8Array view, and a sliced subarray BEFORE remoteChannel.onmessage is attached
    const sentTexts = ['compat-0', 'compat-1 🚀', 'compat-2']
    for (const msg of sentTexts) {
      localChannel.send(msg)
    }

    const fullBytes = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8])
    localChannel.send(fullBytes)
    const subBytes = fullBytes.subarray(2, 6)
    localChannel.send(subBytes)

    // Allow SCTP delivery into native pre-listener buffers
    await new Promise((r) => setTimeout(r, 80))

    const receivedTexts: string[] = []
    const receivedBinaries: number[][] = []
    remoteChannel!.onmessage = (ev) => {
      if (typeof ev.data === 'string') {
        receivedTexts.push(ev.data)
      } else {
        receivedBinaries.push(Array.from(new Uint8Array(ev.data)))
      }
    }

    // Send one more live message after attaching onmessage
    localChannel.send('compat-3-live')

    await waitFor(
      () => {
        expect(receivedTexts).toEqual([...sentTexts, 'compat-3-live'])
        expect(receivedBinaries.length).toBe(2)
      },
      { timeout: 5000, interval: 25 }
    )

    expect(receivedBinaries[0]).toEqual([1, 2, 3, 4, 5, 6, 7, 8])
    expect(receivedBinaries[1]).toEqual([3, 4, 5, 6])

    // Verify W3C Map-formatted stats
    const stats = await pcA.getStats()
    expect(stats instanceof Map).toBe(true)
    expect(stats.size).toBeGreaterThan(0)

    // Verify RTCDataChannel.close() fires onclose & 'close' listener EXACTLY ONCE on real native Chromium
    let oncloseCount = 0
    let closeListenerCount = 0
    localChannel.onclose = () => {
      oncloseCount += 1
    }
    localChannel.addEventListener('close', () => {
      closeListenerCount += 1
    })

    localChannel.close()
    localChannel.close()

    expect(localChannel.readyState).toBe('closed')
    expect(oncloseCount).toBe(1)
    expect(closeListenerCount).toBe(1)
    expect(remoteOpenCount).toBe(1)

    // Verify send() after close throws InvalidStateError
    let postCloseError: unknown
    try {
      localChannel.send('after-close')
    } catch (err) {
      postCloseError = err
    }
    expect(postCloseError).toBeInstanceOf(Error)
    expect((postCloseError as Error).name).toBe('InvalidStateError')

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

  it('preserves early remote DataChannel and messages when ondatachannel attaches after SCTP open', async () => {
    const pcA = new RTCPeerConnection({ iceServers: [] })
    const pcB = new RTCPeerConnection({ iceServers: [] })
    openConnections.push(pcA, pcB)

    const localChannel = pcA.createDataChannel('late-dc', { ordered: true })
    await connectCompatLoopback(pcA, pcB)

    await waitFor(
      () => {
        expect(localChannel.readyState).toBe('open')
      },
      { timeout: 5000, interval: 25 }
    )

    // Send before pcB has even attached ondatachannel
    localChannel.send('before-ondatachannel')
    await new Promise((r) => setTimeout(r, 80))

    let remoteChannel: RTCDataChannel | undefined
    let lateRemoteOpenCount = 0
    pcB.ondatachannel = (ev) => {
      remoteChannel = ev.channel
      ev.channel.onopen = () => {
        lateRemoteOpenCount += 1
      }
    }

    await waitFor(
      () => {
        expect(remoteChannel).toBeDefined()
        expect(remoteChannel?.label).toBe('late-dc')
        expect(lateRemoteOpenCount).toBe(1)
      },
      { timeout: 5000, interval: 25 }
    )

    const received: string[] = []
    remoteChannel!.addEventListener('message', (ev) => {
      received.push((ev as unknown as { data: string }).data)
    })

    await waitFor(
      () => {
        expect(received).toEqual(['before-ondatachannel'])
      },
      { timeout: 5000, interval: 25 }
    )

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

  it('supports RTCRtpSender/Receiver capabilities, MediaStream track operations, and setConfiguration()', async () => {
    const videoCaps = RTCRtpSender.getCapabilities('video')
    const audioCaps = RTCRtpReceiver.getCapabilities('audio')
    expect(videoCaps?.codecs.length).toBeGreaterThan(0)
    expect(audioCaps?.codecs.length).toBeGreaterThan(0)

    const pc = new RTCPeerConnection({ iceServers: [] })
    openConnections.push(pc)

    const tx = pc.addTransceiver('video', { direction: 'sendrecv' })
    expect(tx instanceof RTCRtpTransceiver).toBe(true)
    expect(tx.sender instanceof RTCRtpSender).toBe(true)
    expect(tx.receiver instanceof RTCRtpReceiver).toBe(true)
    expect(pc.getTransceivers()[0]).toBe(tx)

    const rxTrack = tx.receiver.track
    expect(rxTrack instanceof MediaStreamTrack).toBe(true)
    const stream = new MediaStream([rxTrack], 'compat-stream')
    expect(stream.id).toBe('compat-stream')
    expect(stream.getVideoTracks().length).toBe(1)
    expect(stream.getTrackById(rxTrack.id)).toBe(rxTrack)

    const cloned = stream.clone()
    expect(cloned.id).not.toBe(stream.id)
    expect(cloned.getVideoTracks().length).toBe(1)

    pc.setConfiguration({ iceServers: [], iceTransportPolicy: 'all' })
    expect(pc.getConfiguration().iceTransportPolicy).toBe('all')

    pc.close()
    openConnections.length = 0
  }, 15000)

  it('registers W3C WebRTC globals cleanly with registerWebRTCGlobals()', async () => {
    registerWebRTCGlobals()
    const g = globalThis as Record<string, unknown>

    expect(g.RTCPeerConnection).toBe(RTCPeerConnection)
    expect(g.RTCSessionDescription).toBe(RTCSessionDescription)
    expect(g.RTCIceCandidate).toBe(RTCIceCandidate)
    expect(g.RTCDataChannel).toBe(RTCDataChannel)
    expect(g.RTCRtpSender).toBe(RTCRtpSender)
    expect(g.RTCRtpReceiver).toBe(RTCRtpReceiver)
    expect(g.RTCRtpTransceiver).toBe(RTCRtpTransceiver)
    expect(g.MediaStream).toBe(MediaStream)
    expect(g.MediaStreamTrack).toBe(MediaStreamTrack)
    expect((g.navigator as Record<string, unknown>).mediaDevices).toBe(mediaDevices)

    const devices = await mediaDevices.enumerateDevices()
    expect(Array.isArray(devices)).toBe(true)

    const GlobalPC = g.RTCPeerConnection as typeof RTCPeerConnection
    const pc = new GlobalPC({ iceServers: [] })
    openConnections.push(pc)
    const offer = await pc.createOffer()
    expect(offer instanceof RTCSessionDescription).toBe(true)
    expect(offer.type).toBe('offer')
    expect(offer.sdp.includes('v=0')).toBe(true)

    pc.close()
    openConnections.length = 0
  }, 15000)
})
