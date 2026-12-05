import { useEffect, useState, useSyncExternalStore } from 'react'
import { PeerConnection, type DataChannel } from 'nitro-ui-webrtc'
import { EncryptedDataChannel, FrameCryptor, KeyProvider } from 'nitro-ui-webrtc-e2ee'

/** One message, followed from the sender to the peer. */
export interface Exchange {
  id: number
  sent: string
  /** Whether it crossed the wire as AES-256-GCM ciphertext. */
  sealed: boolean
  /** The first bytes on the wire, as hex. */
  wire: string
  wireBytes: number
  /** What the peer made of it. Unset until it arrives. */
  arrival?: { accepted: true; text: string } | { accepted: false }
}

export interface LoopState {
  /** The DataChannel is open. */
  ready: boolean
  problem: string | undefined
  encrypt: boolean
  peerHasKey: boolean
  /** Starts at 1 and grows with every key rotation. */
  keyGeneration: number
  /** Newest first. */
  exchanges: readonly Exchange[]
}

const INITIAL: LoopState = {
  ready: false,
  problem: undefined,
  encrypt: true,
  peerHasKey: true,
  keyGeneration: 1,
  exchanges: [],
}

const KEY_OPTIONS = { sharedKeyMode: true, ratchetWindowSize: 16, ratchetSalt: 'nitro-ui-webrtc-example' }
const HISTORY = 12

function demoKey(): ArrayBuffer {
  const key = new ArrayBuffer(32)
  const bytes = new Uint8Array(key)
  for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256)
  return key
}

/**
 * Two peer connections on this device joined by a real DataChannel. The sender
 * seals each message with its own key ring, the peer opens it with a second one,
 * so a wrong key or a rotation behaves as it would between two phones.
 */
export class SecureLoop {
  private state: LoopState = INITIAL
  private readonly listeners = new Set<() => void>()
  private readonly roomKey = demoKey()
  private readonly senderKeys = new KeyProvider(KEY_OPTIONS)
  private readonly peerKeys = new KeyProvider(KEY_OPTIONS)
  private readonly sender = new PeerConnection({})
  private readonly peer = new PeerConnection({})
  private outbound: EncryptedDataChannel | undefined
  private inbound: EncryptedDataChannel | undefined
  /** Both ends of the one DataChannel, kept so `close()` can release their native handles. */
  private readonly channels: DataChannel[] = []
  private nextId = 1
  private closed = false

  constructor() {
    this.senderKeys.setSharedKey(this.roomKey.slice(0), 0)
    this.peerKeys.setSharedKey(this.roomKey.slice(0), 0)
    const sealing = new FrameCryptor('sender', this.senderKeys)
    const opening = new FrameCryptor('sender', this.peerKeys)

    this.sender.addOnIceCandidateListener((candidate) => {
      if (candidate !== undefined) this.peer.addIceCandidate(candidate).catch(() => {})
    })
    this.peer.addOnIceCandidateListener((candidate) => {
      if (candidate !== undefined) this.sender.addIceCandidate(candidate).catch(() => {})
    })

    this.peer.addOnDataChannelListener((channel) => {
      this.channels.push(channel)
      this.inbound = new EncryptedDataChannel(channel, opening, this.state.encrypt)
      this.inbound.addOnMessageListener((event) => {
        this.arrive(event.verified ? { accepted: true, text: event.text ?? '' } : { accepted: false })
      })
    })

    const channel = this.sender.createDataChannel('messages', { ordered: true })
    this.channels.push(channel)
    this.outbound = new EncryptedDataChannel(channel, sealing, this.state.encrypt)
    if (channel.readyState === 'open') this.update({ ready: true })
    channel.addOnStateChangeListener((next) => this.update({ ready: next === 'open' }))

    const negotiate = async () => {
      const offer = await this.sender.createOffer()
      await this.sender.setLocalDescription(offer)
      await this.peer.setRemoteDescription(offer)
      const answer = await this.peer.createAnswer()
      await this.peer.setLocalDescription(answer)
      await this.sender.setRemoteDescription(answer)
    }
    negotiate().catch((error) => {
      this.update({ problem: error instanceof Error ? error.message : String(error) })
    })
  }

  readonly subscribe = (listener: () => void) => {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  readonly getState = () => this.state

  send(text: string) {
    if (this.outbound === undefined || !this.state.ready) return
    const result = this.outbound.sendText(text)
    const exchange: Exchange = {
      id: this.nextId++,
      sent: text,
      sealed: result.encrypted,
      wire: result.wireHexPreview,
      wireBytes: result.wireBytes,
    }
    this.update({ exchanges: [exchange, ...this.state.exchanges].slice(0, HISTORY) })
  }

  /** Off sends plain text. Both demo peers agree to switch off E2EE so plaintext is accepted. */
  setEncrypt(encrypt: boolean) {
    if (this.outbound !== undefined) this.outbound.enabled = encrypt
    if (this.inbound !== undefined) this.inbound.enabled = encrypt
    this.update({ encrypt })
  }

  /** Swaps the peer's key for an unrelated one, or hands the current key back. */
  setPeerHasKey(peerHasKey: boolean) {
    if (!peerHasKey) {
      this.peerKeys.setSharedKey(demoKey(), 0)
      this.update({ peerHasKey })
      return
    }
    // The sender's key as it stands now, however many times it has been rotated.
    const current = this.senderKeys.exportSharedKey(0)
    if (current !== undefined) {
      this.peerKeys.setSharedKey(current, 0)
      this.update({ peerHasKey })
    } else {
      // Without an export, both sides start over from the room key.
      this.senderKeys.setSharedKey(this.roomKey.slice(0), 0)
      this.peerKeys.setSharedKey(this.roomKey.slice(0), 0)
      this.update({ peerHasKey, keyGeneration: 1 })
    }
  }

  /** Ratchets the sender's key forward. The peer catches up on the next message it opens. */
  rotateKey() {
    this.senderKeys.ratchetSharedKey(0)
    this.update({ keyGeneration: this.state.keyGeneration + 1 })
  }

  close() {
    this.closed = true
    this.sender.close()
    this.peer.close()
    // A channel stays a live native handle until it is closed itself or garbage collected.
    for (const channel of this.channels) {
      try {
        channel.close()
      } catch {}
    }
  }

  /** The channel is ordered, so an arrival always belongs to the oldest message still in flight. */
  private arrive(arrival: NonNullable<Exchange['arrival']>) {
    const exchanges = [...this.state.exchanges]
    for (let i = exchanges.length - 1; i >= 0; i--) {
      if (exchanges[i].arrival === undefined) {
        exchanges[i] = { ...exchanges[i], arrival }
        break
      }
    }
    this.update({ exchanges })
  }

  private update(patch: Partial<LoopState>) {
    if (this.closed) return
    this.state = { ...this.state, ...patch }
    for (const listener of this.listeners) listener()
  }
}

const subscribeToNothing = () => () => {}
const getInitial = () => INITIAL

/**
 * A loop owned by the calling component. It is built in an effect so both
 * connections close on unmount and a fresh pair opens after a hot reload.
 */
export function useSecureLoop(): [LoopState, SecureLoop | undefined] {
  const [loop, setLoop] = useState<SecureLoop | undefined>(undefined)
  useEffect(() => {
    const next = new SecureLoop()
    setLoop(next)
    return () => next.close()
  }, [])
  const state = useSyncExternalStore(loop?.subscribe ?? subscribeToNothing, loop?.getState ?? getInitial)
  return [state, loop]
}
