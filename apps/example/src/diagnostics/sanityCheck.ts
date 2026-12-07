import { PeerConnection, WebRTCDebug, type DataChannel } from 'nitro-ui-webrtc'
import { EncryptedDataChannel, FrameCryptor, KeyProvider, type EncryptedMessageEvent } from 'nitro-ui-webrtc-e2ee'
import { RTCPeerConnection, type RTCDataChannel } from 'nitro-ui-webrtc-web-compat'

/** What the check does, in the order it does it. */
export const STEPS = [
  'Connect two peer connections',
  'Open a DataChannel and echo',
  'Seal messages both ways with SFrame',
  'Rotate a key, refuse a forgery',
  'Repeat through the W3C API',
  'Close everything, count what is left',
] as const

export type StepState =
  | { status: 'waiting' }
  | { status: 'running' }
  /** `note` is one measured fact about the step, such as bytes on the wire. */
  | { status: 'passed'; ms: number; note: string }
  | { status: 'failed'; ms: number; reason: string }
  /** An earlier step failed, so this one had nothing to work with. */
  | { status: 'skipped' }

export interface CheckResult {
  passed: boolean
  totalMs: number
  /** Native objects still alive after teardown, beyond what was alive before the check began. */
  left: { peerConnections: number; dataChannels: number }
}

export const now = (): number => (typeof performance !== 'undefined' ? performance.now() : Date.now())

export function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** Polls until `ready` holds. Rejects with what it was waiting for when it never does. */
export function until(ready: () => boolean, what: string, timeoutMs: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const deadline = now() + timeoutMs
    const look = () => {
      let done = false
      try {
        done = ready()
      } catch (error) {
        reject(error)
        return
      }
      if (done) resolve()
      else if (now() > deadline) reject(new Error(`Timed out waiting for ${what}.`))
      else setTimeout(look, 15)
    }
    look()
  })
}

export function expect(holds: boolean, otherwise: string) {
  if (!holds) throw new Error(otherwise)
}

export function patternBytes(length: number): ArrayBuffer {
  const bytes = new Uint8Array(length)
  for (let i = 0; i < length; i++) bytes[i] = (i * 31 + 7) & 0xff
  return bytes.buffer
}

export function sameBytes(a: ArrayBuffer, b: ArrayBuffer): boolean {
  const left = new Uint8Array(a)
  const right = new Uint8Array(b)
  return left.length === right.length && left.every((byte, i) => byte === right[i])
}

/**
 * A key ring holding one shared key. Each end gets its own ring with the same
 * bytes, the way two phones would, so a rotation on one has to be followed by the other.
 */
function keyRing(seed: number, salt: string): KeyProvider {
  const key = new Uint8Array(32)
  for (let i = 0; i < key.length; i++) key[i] = (seed + i * 17) & 0xff
  const ring = new KeyProvider({ ratchetSalt: salt, sharedKeyMode: true, ratchetWindowSize: 8 })
  ring.setSharedKey(key.buffer, 0)
  return ring
}

/**
 * A real loopback, start to finish, on this device: two `PeerConnection`s, a
 * `DataChannel`, SFrame sealing with a key per direction, a key rotation, a
 * forged frame, and the same connect-and-echo again through the W3C classes in
 * `nitro-ui-webrtc-web-compat`. Whatever happens, everything it opened is
 * closed at the end, and the native handle counts say whether anything stayed.
 *
 * `report` is called as each step starts and ends.
 */
export async function runSanityCheck(report: (step: number, state: StepState) => void): Promise<CheckResult> {
  const started = now()
  const before = WebRTCDebug.getStats()
  let failed = false

  /** Runs one step, timing it. After a failure the rest are skipped, except the teardown. */
  const step = async (index: number, body: () => Promise<string>, always: boolean = false) => {
    if (failed && !always) {
      report(index, { status: 'skipped' })
      return
    }
    report(index, { status: 'running' })
    const t0 = now()
    try {
      const note = await body()
      report(index, { status: 'passed', ms: now() - t0, note })
    } catch (error) {
      failed = true
      report(index, { status: 'failed', ms: now() - t0, reason: describe(error) })
    }
  }

  let near: PeerConnection | undefined
  let far: PeerConnection | undefined
  let nearChannel: DataChannel | undefined
  let farChannel: DataChannel | undefined
  let webNear: RTCPeerConnection | undefined
  let webFar: RTCPeerConnection | undefined
  let webChannel: RTCDataChannel | undefined
  let webFarChannel: RTCDataChannel | undefined
  const subscriptions: { remove: () => void }[] = []

  // What the sealed steps share: a key ring per direction and per end, and the two wrapped channels.
  let nearOutKeys: KeyProvider | undefined
  let secureNear: EncryptedDataChannel | undefined
  const farInbox: EncryptedMessageEvent[] = []
  const nearInbox: EncryptedMessageEvent[] = []

  const closeAll = () => {
    for (const sub of subscriptions) {
      try {
        sub.remove()
      } catch {}
    }
    subscriptions.length = 0
    for (const thing of [nearChannel, farChannel, webChannel, webFarChannel, near, far, webNear, webFar]) {
      try {
        thing?.close()
      } catch {
        // Already closed.
      }
    }
    nearChannel = undefined
    farChannel = undefined
    webChannel = undefined
    webFarChannel = undefined
    near = undefined
    far = undefined
    webNear = undefined
    webFar = undefined
  }

  const left = { peerConnections: 0, dataChannels: 0 }

  try {
    await step(0, async () => {
      const a = new PeerConnection({ iceServers: [] })
      near = a
      const b = new PeerConnection({ iceServers: [] })
      far = b
      subscriptions.push(
        a.addOnIceCandidateListener((candidate) => {
          if (candidate !== undefined) b.addIceCandidate(candidate).catch(() => {})
        })
      )
      subscriptions.push(
        b.addOnIceCandidateListener((candidate) => {
          if (candidate !== undefined) a.addIceCandidate(candidate).catch(() => {})
        })
      )
      subscriptions.push(
        b.addOnDataChannelListener((channel) => {
          farChannel = channel
        })
      )
      // Created before the offer, so the session description carries the data section.
      nearChannel = a.createDataChannel('sanity', { ordered: true })

      const offer = await a.createOffer()
      await a.setLocalDescription(offer)
      await b.setRemoteDescription(offer)
      const answer = await b.createAnswer()
      await b.setLocalDescription(answer)
      await a.setRemoteDescription(answer)
      await until(() => a.connectionState === 'connected' && b.connectionState === 'connected', 'both ends to connect', 10000)
      return `${a.iceConnectionState} over ICE`
    })

    await step(1, async () => {
      await until(() => nearChannel?.readyState === 'open' && farChannel?.readyState === 'open', 'the channel to open', 5000)
      const out = nearChannel!
      const back = farChannel!
      const text = 'ping from the near end 🌍'
      const bytes = patternBytes(256)

      const heard: { text?: string; bytes?: ArrayBuffer; reply?: string } = {}
      const stepSubs = [
        back.addOnTextMessageListener((message) => {
          heard.text = message
          back.sendText(`echo:${message}`)
        }),
        back.addOnBinaryMessageListener((data) => {
          heard.bytes = data
        }),
        out.addOnTextMessageListener((message) => {
          heard.reply = message
        }),
      ]
      try {
        expect(out.sendText(text), 'The channel did not take a text message.')
        expect(out.sendBinary(bytes), 'The channel did not take a binary message.')
        await until(() => heard.reply !== undefined && heard.bytes !== undefined, 'the echo', 5000)
      } finally {
        for (const subscription of stepSubs) subscription.remove()
      }
      expect(heard.text === text && heard.reply === `echo:${text}`, 'The text came back changed.')
      expect(sameBytes(heard.bytes!, bytes), 'The bytes arrived changed.')
      return `text and ${bytes.byteLength} bytes, unchanged`
    })

    await step(2, async () => {
      // "near to far" and "far to near" never share a key, and neither do the two ends share a ring.
      nearOutKeys = keyRing(11, 'sanity/near-to-far')
      const farInKeys = keyRing(11, 'sanity/near-to-far')
      const farOutKeys = keyRing(22, 'sanity/far-to-near')
      const nearInKeys = keyRing(22, 'sanity/far-to-near')

      secureNear = new EncryptedDataChannel(nearChannel!, {
        encryptor: new FrameCryptor('near', nearOutKeys),
        decryptor: new FrameCryptor('far', nearInKeys),
      })
      const secureFar = new EncryptedDataChannel(farChannel!, {
        encryptor: new FrameCryptor('far', farOutKeys),
        decryptor: new FrameCryptor('near', farInKeys),
      })
      subscriptions.push(secureNear.addOnMessageListener((event) => nearInbox.push(event)))
      subscriptions.push(secureFar.addOnMessageListener((event) => farInbox.push(event)))

      const sent = secureNear.sendText('sealed hello')
      expect(sent.sent && sent.encrypted, 'The sealed message did not leave.')
      expect(secureFar.sendText('sealed reply').sent, 'The sealed reply did not leave.')
      await until(() => farInbox.length === 1 && nearInbox.length === 1, 'both sealed messages', 5000)

      expect(farInbox[0].verified && farInbox[0].wireEncrypted && farInbox[0].text === 'sealed hello', 'The far end could not open the message.')
      expect(nearInbox[0].verified && nearInbox[0].text === 'sealed reply', 'The near end could not open the reply.')
      return `${sent.wireBytes} bytes of ciphertext each way`
    })

    await step(3, async () => {
      const keys = nearOutKeys!
      const channel = secureNear!
      keys.ratchetSharedKey(0)
      expect(keys.exportSharedKey(0)?.byteLength === 32, 'The rotated key could not be exported.')

      // The far end still holds the old key. It has to walk its own ring forward to open this.
      expect(channel.sendText('after the rotation').sent, 'The message after the rotation did not leave.')
      await until(() => farInbox.length === 2, 'the message after the rotation', 5000)
      expect(farInbox[1].verified && farInbox[1].text === 'after the rotation', 'The far end did not follow the rotation.')

      // A frame sealed with a key nobody agreed on must be refused, not read.
      const forged = new FrameCryptor('near', keyRing(99, 'sanity/forged')).encryptFrame(patternBytes(24), 1)
      expect(nearChannel!.sendBinary(forged), 'The forged frame did not leave.')
      await until(() => farInbox.length === 3, 'the forged frame', 5000)
      expect(!farInbox[2].verified && farInbox[2].text === undefined, 'A forged frame was accepted.')
      return 'followed 1 rotation, refused 1 forged frame'
    })

    await step(4, async () => {
      const a = new RTCPeerConnection({ iceServers: [] })
      webNear = a
      const b = new RTCPeerConnection({ iceServers: [] })
      webFar = b
      a.onicecandidate = (event) => {
        if (event.candidate !== null) b.addIceCandidate(event.candidate).catch(() => {})
      }
      b.onicecandidate = (event) => {
        if (event.candidate !== null) a.addIceCandidate(event.candidate).catch(() => {})
      }
      b.ondatachannel = (event) => {
        const channel = event.channel
        webFarChannel = channel
        channel.onmessage = (message) => {
          if (typeof message.data === 'string') {
            try {
              channel.send(`echo:${message.data}`)
            } catch {
              // Channel closed mid-flight.
            }
          }
        }
      }
      let reply: string | undefined
      const channel = a.createDataChannel('sanity-w3c', { ordered: true })
      webChannel = channel
      channel.onmessage = (message) => {
        if (typeof message.data === 'string') reply = message.data
      }

      const offer = await a.createOffer()
      await a.setLocalDescription(offer)
      await b.setRemoteDescription(offer)
      const answer = await b.createAnswer()
      await b.setLocalDescription(answer)
      await a.setRemoteDescription(answer)
      await until(
        () => a.connectionState === 'connected' && channel.readyState === 'open' && webFarChannel?.readyState === 'open',
        'the W3C connection to open',
        10000
      )

      channel.send('ping through the W3C API')
      await until(() => reply !== undefined, 'the W3C echo', 5000)
      expect(reply === 'echo:ping through the W3C API', 'The W3C echo came back changed.')
      const stats = await a.getStats()
      return `echoed, ${stats.size} stats entries`
    })

    await step(
      5,
      async () => {
        closeAll()

        const count = () => {
          const stats = WebRTCDebug.getStats()
          left.peerConnections = Math.max(0, stats.activePeerConnections - before.activePeerConnections)
          left.dataChannels = Math.max(0, stats.activeDataChannels - before.activeDataChannels)
          return left.peerConnections === 0 && left.dataChannels === 0
        }
        try {
          await until(count, 'native handles to be released', 3000)
        } catch {
          throw new Error(
            `${left.peerConnections} peer connections and ${left.dataChannels} data channels are still alive after closing.`
          )
        }
        return '0 peer connections, 0 data channels left'
      },
      true
    )
  } finally {
    closeAll()
  }

  return { passed: !failed, totalMs: now() - started, left }
}
