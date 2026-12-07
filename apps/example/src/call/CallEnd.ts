import {
  PeerConnection,
  RtpTransceiver,
  prioritizeCodecs,
  type AudioTrack,
  type DataChannel,
  type IceCandidate,
  type RTCConfiguration,
  type RtpReceiver,
  type RtpSender,
  type TrackEvent,
  type VideoTrack,
} from 'nitro-ui-webrtc'
import {
  EncryptedDataChannel,
  FrameCryptor,
  KeyProvider,
  attachFrameCryptor,
  attachFrameDecryptor,
  isNativeMediaEncryptionSupported,
  type MediaCryptorAttachment,
} from 'nitro-ui-webrtc-e2ee'

export type Role = 'caller' | 'callee'

/** How this end's audio and video leave the phone. */
export type MediaSeal =
  /** Waiting for the far end to say it can open sealed frames. */
  | 'asking'
  /** Every frame is sealed with AES-256-GCM before it is packetized. */
  | 'sealed'
  /** Switched off here. */
  | 'off'
  /** This app links stock Chromium, which has no frame encryption hooks. */
  | 'unsupported'
  /** The far end links stock Chromium and cannot open sealed frames. */
  | 'peer-unsupported'

export interface SentMessage {
  id: number
  text: string
  /** Whether it crossed the wire as AES-256-GCM ciphertext. */
  sealed: boolean
  /** The first bytes on the wire, as hex. */
  wire: string
  wireBytes: number
}

export interface ReceivedMessage {
  id: number
  /** False when it failed authentication. */
  accepted: boolean
  text: string
  /** Whether it arrived as ciphertext. */
  sealed: boolean
}

export interface FrameStats {
  sealed: number
  opened: number
  /** Frames the opener dropped because they failed authentication. */
  refused: number
}

export interface EndEvents {
  onIceCandidate: (candidate: IceCandidate) => void
  onTrack: (event: TrackEvent) => void
  onMessage: (message: Omit<ReceivedMessage, 'id'>) => void
  /** The messages channel opened or closed, or what this call seals changed. */
  onChange: () => void
}

export interface EndOptions {
  role: Role
  /** What both ends derive their keys from. */
  secret: string
  configuration: RTCConfiguration
  video?: VideoTrack
  audio?: AudioTrack
  events: EndEvents
}

const KEY_OPTIONS = { sharedKeyMode: true, ratchetWindowSize: 16, ratchetSalt: 'nitro-ui-webrtc-example' }

/** A sealed message with this text only walks the far end's key forward. It is never shown. */
const KEY_STEP = '\u0000key'

/** What the two ends say to each other on the `control` channel. */
type Word = 'seal' | 'unseal' | 'opening' | 'cannot-open' | 'seal-messages' | 'unseal-messages' | 'key-step'

/**
 * 32 bytes spread from a label. This is not a key exchange: the demo's secrets
 * are a room name or a throwaway string, and a real app agrees on keys privately.
 */
function demoKey(label: string): ArrayBuffer {
  const key = new ArrayBuffer(32)
  const words = new Uint32Array(key)
  for (let word = 0; word < words.length; word++) {
    let hash = (0x811c9dc5 ^ Math.imul(word + 1, 0x9e3779b1)) >>> 0
    for (let i = 0; i < label.length; i++) {
      hash = Math.imul(hash ^ label.charCodeAt(i), 0x01000193) >>> 0
    }
    words[word] = (hash ^ (hash >>> 15)) >>> 0
  }
  return key
}

/**
 * A key ring for one direction and one purpose. The cryptors number their
 * frames from one, so no two of them may ever share a key.
 */
function keyRing(secret: string, direction: Role, purpose: 'media' | 'messages'): KeyProvider {
  const keys = new KeyProvider(KEY_OPTIONS)
  keys.setSharedKey(demoKey(`${secret}/${direction}/${purpose}`), 0)
  return keys
}

function canSeal(sender: RtpSender): boolean {
  try {
    return isNativeMediaEncryptionSupported(sender)
  } catch {
    return false
  }
}

function canOpen(receiver: RtpReceiver): boolean {
  try {
    return isNativeMediaEncryptionSupported(receiver)
  } catch {
    return false
  }
}

/**
 * One end of a call: a peer connection, the tracks it sends, a messages
 * channel, and the cryptors that seal what leaves and open what arrives.
 *
 * Messages are sealed on every build. One `EncryptedDataChannel` seals with
 * this end's key and opens with the far end's. Sealing them is a property of
 * the call rather than of one end, so switching it here says so on a `control`
 * channel and the far end switches with it.
 *
 * Audio and video are sealed only when both ends link a Chromium with frame
 * encryption hooks, which the two ends also settle over `control` before a
 * single frame is sealed:
 *
 *   sender              receiver
 *   seal        ->      turns its opener on
 *               <-      opening (or cannot-open)
 *   starts sealing
 *   unseal      ->      turns its opener off after a short grace
 *
 * The opener is always on before sealed frames can arrive and off only after
 * they have stopped, so a decoder is never handed ciphertext.
 */
export class CallEnd {
  readonly connection: PeerConnection
  media: MediaSeal
  /** The messages channel is open. */
  messagesOpen = false
  /** Messages cross as ciphertext. Both ends hold the same value once `control` is open. */
  sealMessages = true

  private readonly events: EndEvents
  private readonly senders: RtpSender[] = []
  private readonly receivers: RtpReceiver[] = []
  private readonly mediaOutKeys: KeyProvider
  private readonly messageOutKeys: KeyProvider
  private readonly messageInKeys: KeyProvider
  private readonly sealing: FrameCryptor
  private readonly opening: FrameCryptor
  private readonly messageSealing: FrameCryptor
  private readonly messageOpening: FrameCryptor
  private sealingAttachments: MediaCryptorAttachment[] = []
  private openingAttachments: MediaCryptorAttachment[] = []
  private readonly openedReceivers = new Set<string>()
  /** The far end asked to seal before any of its tracks arrived here. */
  private sealAsked = false
  private openerOn = false
  private control: DataChannel | undefined
  private messages: EncryptedDataChannel | undefined
  /** The channel under `messages`, and the far end's tracks, kept so `close()` can release them. */
  private messageChannel: DataChannel | undefined
  private readonly remoteTracks: TrackEvent['track'][] = []
  private readonly subscriptions: { remove: () => void }[] = []
  private nextId = 1
  private closed = false

  constructor(options: EndOptions) {
    const { role, secret } = options
    const far: Role = role === 'caller' ? 'callee' : 'caller'
    this.events = options.events

    this.mediaOutKeys = keyRing(secret, role, 'media')
    this.messageOutKeys = keyRing(secret, role, 'messages')
    this.messageInKeys = keyRing(secret, far, 'messages')
    this.sealing = new FrameCryptor(role, this.mediaOutKeys)
    this.opening = new FrameCryptor(far, keyRing(secret, far, 'media'))
    this.messageSealing = new FrameCryptor(role, this.messageOutKeys)
    this.messageOpening = new FrameCryptor(far, this.messageInKeys)
    // Both pass frames through untouched until the two ends have agreed.
    this.sealing.enabled = false
    this.opening.enabled = false

    const connection = new PeerConnection(options.configuration)
    this.connection = connection
    this.media = 'off'

    try {
      this.subscriptions.push(
        connection.addOnIceCandidateListener((candidate) => {
          if (candidate !== undefined && !this.closed) this.events.onIceCandidate(candidate)
        })
      )
      this.subscriptions.push(
        connection.addOnTrackListener((event) => {
          if (this.closed) return
          this.receivers.push(event.receiver)
          this.remoteTracks.push(event.track)
          if (options.configuration.requireFrameEncryption) {
            this.openReceivers()
          }
          if (this.sealAsked) this.answerSeal()
          else if (this.openerOn) this.openReceivers()
          this.events.onTrack(event)
        })
      )

      if (options.video !== undefined) {
        const videoSender = connection.addTrack(options.video, ['local'])
        this.senders.push(videoSender)
        // Prefer hardware H.264 when available so Android & iOS share H.264 Annex-B E2EE framing
        // without needing generic frame packetization (and avoid VP8 packetizer header collisions).
        if (!options.configuration.requireFrameEncryption) {
          try {
            const videoTx = connection.getTransceivers().find((tx) => tx.sender.id === videoSender.id)
            const caps = RtpTransceiver.getCapabilities('video')
            if (videoTx !== undefined && caps !== undefined) {
              const ordered = prioritizeCodecs(caps, ['video/H264'])
              if (ordered.length > 0) videoTx.setCodecPreferences(ordered)
            }
          } catch {
            // Fall back to platform defaults if codec preference ordering is unavailable.
          }
        }
      }
      if (options.audio !== undefined) {
        this.senders.push(connection.addTrack(options.audio, ['local']))
      }
      if (options.configuration.requireFrameEncryption) {
        this.attachSealing()
      }
      this.media = this.senders.length === 0 ? 'off' : this.senders.every(canSeal) ? 'asking' : 'unsupported'

      if (role === 'caller') {
        // Created before the offer, so the session description carries the data section.
        this.adoptMessages(connection.createDataChannel('messages', { ordered: true }))
        this.adoptControl(connection.createDataChannel('control', { ordered: true }))
      } else {
        this.subscriptions.push(
          connection.addOnDataChannelListener((channel) => {
            if (this.closed) return
            if (channel.label === 'messages') this.adoptMessages(channel)
            else if (channel.label === 'control') this.adoptControl(channel)
          })
        )
      }
    } catch (error) {
      this.close()
      throw error
    }
  }

  /** Sends a message, sealed unless `sealMessages` is off. */
  send(text: string): SentMessage | undefined {
    if (this.messages === undefined || !this.messagesOpen) return undefined
    try {
      const result = this.messages.sendText(text)
      if (!result.sent) return undefined
      return {
        id: this.nextId++,
        text,
        sealed: result.encrypted,
        wire: result.wireHexPreview,
        wireBytes: result.wireBytes,
      }
    } catch {
      return undefined
    }
  }

  /** Off sends plain text. The far end is told over `control` and switches with this one. */
  setSealMessages(seal: boolean) {
    if (this.sealMessages === seal) return
    this.applySealMessages(seal)
    this.say(seal ? 'seal-messages' : 'unseal-messages')
  }

  /** Turns frame encryption for this end's audio and video on or off. */
  setSealMedia(seal: boolean) {
    if (seal) {
      if (this.media !== 'off' || this.senders.length === 0) return
      this.setMedia('asking')
      this.say('seal')
    } else {
      if (this.media !== 'sealed' && this.media !== 'asking') return
      this.sealing.enabled = false
      this.say('unseal')
      this.setMedia('off')
    }
  }

  /**
   * Ratchets this end's keys forward. The far end tries the next keys in its
   * window when authentication fails, so it follows on the next thing it opens.
   */
  rotateKey(): boolean {
    if (this.messages === undefined || !this.messagesOpen) return false
    try {
      if (this.sealMessages) {
        this.messageOutKeys.ratchetSharedKey(0)
        // One sealed marker walks the far end's message key along, even if nothing else is said.
        this.messages.sendText(KEY_STEP)
      } else {
        // In plain text nothing sealed may cross, so `control` carries the step instead
        // and the far end ratchets its copy of the key by hand.
        if (!this.say('key-step')) return false
        this.messageOutKeys.ratchetSharedKey(0)
      }
      // Sealed frames carry the media key across. Without them it stays where the far end expects it.
      if (this.media === 'sealed') this.mediaOutKeys.ratchetSharedKey(0)
      return true
    } catch {
      return false
    }
  }

  frameStats(): FrameStats {
    try {
      const opening = this.opening.getStats()
      return {
        sealed: this.sealing.getStats().encryptedFrames,
        opened: opening.decryptedFrames,
        refused: opening.decryptionFailures,
      }
    } catch {
      return { sealed: 0, opened: 0, refused: 0 }
    }
  }

  close() {
    if (this.closed) return
    this.closed = true
    for (const sub of this.subscriptions) {
      try {
        sub.remove()
      } catch {}
    }
    this.subscriptions.length = 0
    // Detached first, so the media thread never calls into a cryptor that is going away.
    this.detach(this.sealingAttachments)
    this.detach(this.openingAttachments)
    this.sealingAttachments = []
    this.openingAttachments = []
    this.openedReceivers.clear()
    // Every receiver has a track, including the ones that never received anything.
    try {
      for (const receiver of this.connection.getReceivers()) {
        const track = receiver.track
        if (track !== undefined && !this.remoteTracks.includes(track)) this.remoteTracks.push(track)
      }
    } catch {}
    try {
      this.connection.close()
    } catch {}
    // A closed connection ends its channels and tracks, but each one stays a live native
    // handle until it is released or garbage collected. Released here, the counts on the
    // Diagnostics screen are back to zero the moment a call ends.
    for (const channel of [this.messageChannel, this.control]) {
      try {
        channel?.close()
      } catch {}
    }
    this.messageChannel = undefined
    this.control = undefined
    this.messages = undefined
    for (const track of this.remoteTracks) {
      try {
        track.stop()
      } catch {}
    }
    this.remoteTracks.length = 0
    this.senders.length = 0
    this.receivers.length = 0
  }

  private adoptMessages(channel: DataChannel) {
    this.messageChannel = channel
    // Each direction has its own key: this end seals with one and opens with the other.
    this.messages = new EncryptedDataChannel(
      channel,
      { encryptor: this.messageSealing, decryptor: this.messageOpening },
      { enabled: this.sealMessages }
    )
    this.subscriptions.push(
      this.messages.addOnMessageListener((event) => {
        if (this.closed) return
        if (event.wireEncrypted && event.verified && event.text === KEY_STEP) return
        this.events.onMessage({ accepted: event.verified, text: event.text ?? '', sealed: event.wireEncrypted })
      })
    )
    const follow = (open: boolean) => {
      if (this.closed || this.messagesOpen === open) return
      this.messagesOpen = open
      this.events.onChange()
    }
    follow(channel.readyState === 'open')
    this.subscriptions.push(channel.addOnStateChangeListener((state) => follow(state === 'open')))
  }

  private adoptControl(channel: DataChannel) {
    this.control = channel
    this.subscriptions.push(channel.addOnTextMessageListener((word) => this.hear(word)))
    // Nothing said before the channel opened was heard, so what still stands is said again now.
    const begin = () => {
      if (this.closed) return
      if (this.media === 'asking') this.say('seal')
      if (!this.sealMessages) this.say('unseal-messages')
    }
    if (channel.readyState === 'open') begin()
    this.subscriptions.push(
      channel.addOnStateChangeListener((state) => {
        if (state === 'open') begin()
      })
    )
  }

  /** False when the word did not leave: `control` is not open yet, or the call is ending. */
  private say(word: Word): boolean {
    try {
      return this.control?.sendText(word) === true
    } catch {
      return false
    }
  }

  private applySealMessages(seal: boolean) {
    if (this.sealMessages === seal) return
    this.sealMessages = seal
    if (this.messages !== undefined) this.messages.enabled = seal
    this.events.onChange()
  }

  private hear(word: string) {
    if (this.closed) return
    switch (word) {
      case 'seal':
        if (this.receivers.length === 0) this.sealAsked = true
        else this.answerSeal()
        break
      case 'unseal':
        // FrameCryptor automatically runs a 500ms unseal grace window on true -> false,
        // decrypting any late in-flight sealed frames while letting new plaintext through immediately.
        this.opening.enabled = false
        break
      case 'opening':
        if (this.media !== 'asking') break
        if (this.attachSealing()) {
          this.sealing.enabled = true
          this.setMedia('sealed')
        } else {
          this.say('unseal')
          this.setMedia('unsupported')
        }
        break
      case 'cannot-open':
        if (this.media === 'asking') this.setMedia('peer-unsupported')
        break
      case 'seal-messages':
        this.applySealMessages(true)
        break
      case 'unseal-messages':
        this.applySealMessages(false)
        break
      case 'key-step':
        // The far end rotated while messages were in plain text. Keep this copy of its key in step.
        try {
          this.messageInKeys.ratchetSharedKey(0)
        } catch {
          // The key ring is gone. The call is ending.
        }
        break
    }
  }

  /** The far end wants to seal its media. Open first, then tell it to go ahead. */
  private answerSeal() {
    this.sealAsked = false
    if (this.receivers.every(canOpen)) {
      this.opening.enabled = true
      this.openerOn = true
      if (this.openReceivers()) {
        this.say('opening')
        return
      }
    }
    this.openerOn = false
    this.opening.enabled = false
    this.say('cannot-open')
  }

  private openReceivers(): boolean {
    try {
      for (const receiver of this.receivers) {
        if (this.openedReceivers.has(receiver.id)) continue
        this.openingAttachments.push(attachFrameDecryptor(receiver, this.opening))
        this.openedReceivers.add(receiver.id)
      }
      return true
    } catch {
      this.detach(this.openingAttachments)
      this.openingAttachments = []
      this.openedReceivers.clear()
      return false
    }
  }

  private attachSealing(): boolean {
    if (this.sealingAttachments.length > 0) return true
    try {
      for (const sender of this.senders) this.sealingAttachments.push(attachFrameCryptor(sender, this.sealing))
      return true
    } catch {
      this.detach(this.sealingAttachments)
      this.sealingAttachments = []
      return false
    }
  }

  private detach(attachments: MediaCryptorAttachment[]) {
    for (const attachment of attachments) {
      try {
        attachment.detach()
      } catch {
        // The sender or receiver is already gone.
      }
    }
  }

  private setMedia(media: MediaSeal) {
    if (this.media === media) return
    this.media = media
    this.events.onChange()
  }
}
