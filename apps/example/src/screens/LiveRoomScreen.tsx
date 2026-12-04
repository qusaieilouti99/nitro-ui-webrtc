import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Platform } from 'nitro-ui-core'
import { WebSocket } from 'nitro-networking'
import {
  Keyboard,
  ScrollView,
  ScrollViewContent,
  TapGestureRecognizer,
  Text,
  TextInput,
  View,
  useKeyboardInset,
  useSafeAreaInsets,
  type TextInputRef,
} from 'nitro-ui-renderer'
import {
  AudioSession,
  MediaDevices,
  PeerConnection,
  RTCVideoView,
  useAudioLevel,
  useConnectionStats,
  usePeerConnectionState,
  type AudioTrack,
  type DataChannel,
  type IceCandidate,
  type NativeRTCVideoView,
  type SessionDescription,
  type VideoDimensions,
  type VideoFit,
  type VideoTrack,
} from 'nitro-ui-webrtc'
import {
  EncryptedDataChannel,
  FrameCryptor,
  KeyProvider,
  type EncryptedMessageEvent,
  type FrameCryptorStats,
} from 'nitro-ui-webrtc-e2ee'
import {
  AudioProcessor,
  VideoProcessor,
  type AudioFilterType,
  type VideoFilterType,
} from 'nitro-ui-webrtc-processors'
import { ActionButton } from '../components/ActionButton'
import {
  AudioLevelMeter,
  CallButton,
  Chip,
  Dot,
  Eyebrow,
  FilterSwatch,
  HexDump,
  Icon,
  KeyValueRow,
  MetricTile,
  SectionCard,
  SegmentedControl,
  StatusPill,
  Surface,
  THEME,
  ToggleTile,
  TYPE,
  useTap,
  VIDEO_FILTER_SWATCHES,
  withAlpha,
  type IconName,
} from '../components/DesignSystem'

const LAN_SIGNALING_URL = 'ws://192.168.100.38:9090'
const USB_SIGNALING_URL = 'ws://127.0.0.1:9090'
const ROOMS = ['demo', 'studio', 'e2ee'] as const
const ZOOM_PRESETS = [1.0, 1.5, 2.0, 3.0] as const
const PARTICIPANT_KEY_ID = 'room-demo'
const VALID_PASSPHRASE = 'nitro-ui-webrtc-e2ee-room-demo-2026'
const WRONG_PASSPHRASE = 'wrong-key-for-tamper-verification!!'


const AUDIO_FILTERS: readonly { id: AudioFilterType; label: string }[] = [
  { id: 'none', label: 'Off' },
  { id: 'noise-gate', label: 'Noise Gate' },
  { id: 'high-pass', label: 'High-Pass' },
  { id: 'voice-clarity', label: 'Voice Clarity' },
  { id: 'gain-boost', label: 'Gain Boost' },
  { id: 'robot', label: 'Robot' },
]

const ZOOM_OPTIONS = ZOOM_PRESETS.map((z) => ({ value: z.toFixed(1), label: `${z % 1 === 0 ? z.toFixed(0) : z.toFixed(1)}×` }))
const ROOM_OPTIONS = ROOMS.map((r) => ({ value: r, label: r }))
const SIGNALING_OPTIONS = [
  { value: 'lan', label: 'LAN · .100.38' },
  { value: 'usb', label: 'USB · 127.0.0.1' },
] as const
const PANEL_OPTIONS = [
  { value: 'e2ee', label: 'E2EE' },
  { value: 'media', label: 'Camera & Audio' },
  { value: 'telemetry', label: 'Telemetry' },
] as const
type Panel = (typeof PANEL_OPTIONS)[number]['value']

/** What the wire inspector proves about a packet. */
type PacketKind = 'verified' | 'sealed' | 'plaintext' | 'rejected'

const PACKET_META: Record<PacketKind, { badge: string; color: number; icon: IconName; textLabel: string }> = {
  verified: { badge: 'AES-256-GCM VERIFIED', color: THEME.green, icon: 'lock', textLabel: 'DECRYPTED' },
  sealed: { badge: 'AES-256-GCM SEALED', color: THEME.cyan, icon: 'lock', textLabel: 'PLAINTEXT IN' },
  plaintext: { badge: 'UNENCRYPTED PLAINTEXT', color: THEME.amber, icon: 'lockOpen', textLabel: 'READABLE BY ANYONE' },
  rejected: { badge: 'TAMPER / KEY REJECTED', color: THEME.red, icon: 'lock', textLabel: 'GCM AUTH FAILED' },
}

interface ChatLogItem {
  id: number
  direction: 'tx' | 'rx'
  kind: PacketKind
  text: string
  wireHexPreview: string
  wireBytes: number
}

function deriveKey32(passphrase: string): ArrayBuffer {
  const buf = new ArrayBuffer(32)
  const view = new Uint8Array(buf)
  for (let i = 0; i < 32; i++) {
    const c = passphrase.charCodeAt(i % passphrase.length)
    view[i] = (c ^ ((i * 37 + 19) & 0xff)) & 0xff
  }
  return buf
}

export function LiveRoomScreen({ embedded = false }: { embedded?: boolean }) {
  const insets = useSafeAreaInsets()
  const keyboardInset = useKeyboardInset()
  const deviceLabel = Platform.OS === 'ios' ? 'iPhone 15' : 'Galaxy S24 Ultra'
  const gpuEngineLabel = Platform.OS === 'ios' ? 'Metal GPU' : 'OpenGL ES 2.0 GPU'

  const [roomName, setRoomName] = useState<string>('demo')
  const [useUsbTunnel, setUseUsbTunnel] = useState(false)
  const signalingUrl = useUsbTunnel ? USB_SIGNALING_URL : LAN_SIGNALING_URL

  const [roomState, setRoomState] = useState<'idle' | 'joining' | 'waiting' | 'connected'>('idle')
  const [role, setRole] = useState<string>('—')
  const [remoteName, setRemoteName] = useState<string>('Waiting for peer')
  const [statusLog, setStatusLog] = useState<string>(
    `Tap "Join Live Room" on both devices to start a direct peer-to-peer call.`
  )

  const [localVideoTrack, setLocalVideoTrack] = useState<VideoTrack | undefined>(undefined)
  const [localAudioTrack, setLocalAudioTrack] = useState<AudioTrack | undefined>(undefined)
  const [remoteVideoTrack, setRemoteVideoTrack] = useState<VideoTrack | undefined>(undefined)
  const [pc, setPc] = useState<PeerConnection | undefined>(undefined)

  const [isMicOn, setIsMicOn] = useState(true)
  const [isCamOn, setIsCamOn] = useState(true)
  const [isSpeaker, setIsSpeaker] = useState(true)
  const [isTorchOn, setIsTorchOn] = useState(false)
  const [zoomFactor, setZoomFactor] = useState<number>(1.0)
  const [fit, setFit] = useState<VideoFit>('cover')
  const [swapViews, setSwapViews] = useState(false)
  const [activeFilter, setActiveFilter] = useState<VideoFilterType>('none')
  const [activeAudioFilter, setActiveAudioFilter] = useState<AudioFilterType>('none')
  const [remoteDims, setRemoteDims] = useState<VideoDimensions | undefined>(undefined)
  const [firstFrameMs, setFirstFrameMs] = useState<number | undefined>(undefined)
  const [snapshotInfo, setSnapshotInfo] = useState<string | undefined>(undefined)

  // Live E2EE controls
  const [e2eeEnabled, setE2eeEnabled] = useState(true)
  const [usingWrongKey, setUsingWrongKey] = useState(false)
  const [keyEpoch, setKeyEpoch] = useState(0)
  const [remoteE2eeBanner, setRemoteE2eeBanner] = useState<string>('Unknown')
  const [dcReady, setDcReady] = useState(false)
  const [draftMessage, setDraftMessage] = useState('')
  const [chatLog, setChatLog] = useState<ChatLogItem[]>([])
  const [cryptorStats, setCryptorStats] = useState<FrameCryptorStats | undefined>(undefined)
  const [panel, setPanel] = useState<Panel>('e2ee')

  const wsRef = useRef<WebSocket | undefined>(undefined)
  const pcRef = useRef<PeerConnection | undefined>(undefined)
  const localVideoRef = useRef<VideoTrack | undefined>(undefined)
  const localAudioRef = useRef<AudioTrack | undefined>(undefined)
  const keyProviderRef = useRef<KeyProvider | undefined>(undefined)
  const cryptorRef = useRef<FrameCryptor | undefined>(undefined)
  const encryptedDcRef = useRef<EncryptedDataChannel | undefined>(undefined)
  const rawDcRef = useRef<DataChannel | undefined>(undefined)
  const remoteViewRef = useRef<NativeRTCVideoView | null>(null)
  const messageInputRef = useRef<TextInputRef | null>(null)
  const pendingIceRef = useRef<IceCandidate[]>([])
  const hasRemoteDescRef = useRef(false)
  const e2eeEnabledRef = useRef(true)
  const pingSeqRef = useRef(1)
  const logSeqRef = useRef(1)
  const joinedAtRef = useRef(0)

  const peerSnapshot = usePeerConnectionState(pc)
  const stats = useConnectionStats(pc, 1000)
  const micLevel = useAudioLevel(localAudioTrack)

  const pipTapGestures = useTap(() => setSwapViews((prev) => !prev))

  const stageTapGestures = useMemo(() => {
    const tap = new TapGestureRecognizer()
    tap.onTap = () => {
      Keyboard.dismiss({ animated: true }).catch(() => {})
    }
    return [tap]
  }, [])

  const appendChatLog = useCallback((entry: Omit<ChatLogItem, 'id'>) => {
    const item: ChatLogItem = { ...entry, id: logSeqRef.current++ }
    setChatLog((prev) => [item, ...prev].slice(0, 6))
  }, [])

  const refreshCryptorStats = useCallback(() => {
    const c = cryptorRef.current
    if (c !== undefined) {
      setCryptorStats(c.getStats())
    }
  }, [])

  const ensureCryptoReady = useCallback(() => {
    if (keyProviderRef.current === undefined) {
      const kp = new KeyProvider({
        sharedKeyMode: true,
        ratchetWindowSize: 16,
        ratchetSalt: 'nitro-ui-room-demo-salt',
      })
      kp.setSharedKey(deriveKey32(VALID_PASSPHRASE), 0)
      keyProviderRef.current = kp
      const fc = new FrameCryptor(PARTICIPANT_KEY_ID, kp)
      fc.enabled = e2eeEnabledRef.current
      cryptorRef.current = fc
      setCryptorStats(fc.getStats())
    }
    return {
      keyProvider: keyProviderRef.current,
      cryptor: cryptorRef.current!,
    }
  }, [])

  const sendSignal = useCallback((payload: Record<string, unknown>) => {
    const ws = wsRef.current
    if (ws === undefined) return
    ws.send(JSON.stringify(payload)).catch(() => {})
  }, [])

  const teardownPeer = useCallback(() => {
    hasRemoteDescRef.current = false
    pendingIceRef.current = []
    if (rawDcRef.current !== undefined) {
      rawDcRef.current.close()
      rawDcRef.current = undefined
    }
    encryptedDcRef.current = undefined
    setDcReady(false)
    if (pcRef.current !== undefined) {
      pcRef.current.close()
      pcRef.current = undefined
    }
    setPc(undefined)
    setRemoteVideoTrack(undefined)
    setRemoteDims(undefined)
    setFirstFrameMs(undefined)
  }, [])

  const leaveRoom = useCallback(() => {
    sendSignal({ type: 'leave' })
    if (wsRef.current !== undefined) {
      wsRef.current.close()
      wsRef.current = undefined
    }
    teardownPeer()
    if (localVideoRef.current !== undefined) {
      VideoProcessor.clearFilter(localVideoRef.current.id)
      localVideoRef.current.stop()
      localVideoRef.current = undefined
    }
    if (localAudioRef.current !== undefined) {
      AudioProcessor.clearFilter('*')
      localAudioRef.current.stop()
      localAudioRef.current = undefined
    }
    setLocalVideoTrack(undefined)
    setLocalAudioTrack(undefined)
    setActiveFilter('none')
    setActiveAudioFilter('none')
    setZoomFactor(1.0)
    setSwapViews(false)
    setRoomState('idle')
    setRole('—')
    setRemoteName('Waiting for peer')
    setRemoteE2eeBanner('Unknown')
    setStatusLog('Left room — camera, mic, and PeerConnection cleanly disposed.')
  }, [sendSignal, teardownPeer])

  useEffect(() => {
    return () => {
      if (wsRef.current !== undefined) wsRef.current.close()
      if (rawDcRef.current !== undefined) rawDcRef.current.close()
      if (pcRef.current !== undefined) pcRef.current.close()
      if (localVideoRef.current !== undefined) {
        VideoProcessor.clearFilter(localVideoRef.current.id)
        localVideoRef.current.stop()
      }
      if (localAudioRef.current !== undefined) localAudioRef.current.stop()
    }
  }, [])

  const attachDataChannel = useCallback(
    (dc: DataChannel) => {
      rawDcRef.current = dc
      const { cryptor } = ensureCryptoReady()
      const enc = new EncryptedDataChannel(dc, cryptor, e2eeEnabledRef.current)
      encryptedDcRef.current = enc

      if (dc.readyState === 'open') {
        setDcReady(true)
      }
      dc.addOnStateChangeListener((state) => {
        if (state === 'open') {
          setDcReady(true)
          setStatusLog('Connected! Streaming live video, audio, and E2EE DataChannel.')
        } else if (state === 'closed' || state === 'closing') {
          setDcReady(false)
        }
      })
      enc.addOnMessageListener((evt: EncryptedMessageEvent) => {
        refreshCryptorStats()
        if (evt.wireEncrypted && evt.verified) {
          appendChatLog({
            direction: 'rx',
            kind: 'verified',
            text: evt.text ?? '',
            wireHexPreview: evt.wireHexPreview,
            wireBytes: evt.wireBytes,
          })
        } else if (!evt.wireEncrypted) {
          appendChatLog({
            direction: 'rx',
            kind: 'plaintext',
            text: evt.text ?? '',
            wireHexPreview: evt.wireHexPreview,
            wireBytes: evt.wireBytes,
          })
        } else {
          appendChatLog({
            direction: 'rx',
            kind: 'rejected',
            text: evt.error ?? 'Decryption failed',
            wireHexPreview: evt.wireHexPreview,
            wireBytes: evt.wireBytes,
          })
        }
      })
    },
    [appendChatLog, ensureCryptoReady, refreshCryptorStats]
  )

  const createPeerForRole = useCallback(
    async (assignedRole: 'caller' | 'callee', peerDisplayName: string) => {
      teardownPeer()
      joinedAtRef.current = performance.now()
      setRole(assignedRole)
      setRemoteName(peerDisplayName)
      setRoomState('connected')
      setStatusLog(`Paired as ${assignedRole} with ${peerDisplayName} — negotiating SDP & ICE…`)

      const connection = new PeerConnection({
        iceServers: [{ urls: ['stun:stun.l.google.com:19302'] }],
      })
      pcRef.current = connection
      setPc(connection)

      connection.addOnIceCandidateListener((candidate) => {
        if (candidate !== undefined) {
          sendSignal({ type: 'ice', candidate })
        }
      })

      connection.addOnTrackListener((event) => {
        if (event.track.kind === 'video') {
          setRemoteVideoTrack(event.track as VideoTrack)
        }
      })

      connection.addOnDataChannelListener((dc) => {
        attachDataChannel(dc)
      })

      if (localVideoRef.current !== undefined) {
        connection.addTrack(localVideoRef.current, ['room-stream'])
      }
      if (localAudioRef.current !== undefined) {
        connection.addTrack(localAudioRef.current, ['room-stream'])
      }

      if (assignedRole === 'caller') {
        const dc = connection.createDataChannel('e2ee-chat', { ordered: true })
        attachDataChannel(dc)
        const offer = await connection.createOffer({
          offerToReceiveAudio: true,
          offerToReceiveVideo: true,
        })
        await connection.setLocalDescription(offer)
        sendSignal({ type: 'offer', sdp: offer })
      }

      sendSignal({
        type: 'e2ee-status',
        enabled: e2eeEnabledRef.current,
        keyEpoch,
      })
    },
    [attachDataChannel, keyEpoch, sendSignal, teardownPeer]
  )

  const joinRoom = useCallback(async () => {
    leaveRoom()
    setRoomState('joining')
    setStatusLog(`Acquiring camera & mic, connecting to ${signalingUrl}…`)
    ensureCryptoReady()

    try {
      await AudioSession.configure({
        mode: 'video-chat',
        defaultToSpeaker: true,
        allowBluetooth: true,
      })
      await AudioSession.setActive(true)
      setIsSpeaker(true)

      await MediaDevices.requestPermissions(true, true)
      const media = await MediaDevices.getUserMedia({
        enableVideo: true,
        enableAudio: true,
        video: { facing: 'front', width: 1280, height: 720, fps: 30 },
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      })

      localVideoRef.current = media.videoTrack
      localAudioRef.current = media.audioTrack
      setLocalVideoTrack(media.videoTrack)
      setLocalAudioTrack(media.audioTrack)
      setIsMicOn(true)
      setIsCamOn(true)

      const ws = new WebSocket(signalingUrl)
      wsRef.current = ws

      ws.addOnOpenedListener(() => {
        setRoomState('waiting')
        setStatusLog(`Joined room "${roomName}" — waiting for the second phone…`)
        ws.send(
          JSON.stringify({
            type: 'join',
            room: roomName,
            peerName: deviceLabel,
          })
        ).catch(() => {})
      })

      ws.addOnMessageReceivedListener((raw) => {
        if (typeof raw !== 'string') return
        let msg: Record<string, unknown>
        try {
          msg = JSON.parse(raw) as Record<string, unknown>
        } catch {
          return
        }

        const msgType = msg.type
        if (msgType === 'ready') {
          const assigned = msg.role === 'caller' ? 'caller' : 'callee'
          const rName = typeof msg.remoteName === 'string' ? msg.remoteName : 'Remote Phone'
          createPeerForRole(assigned, rName).catch((err) => {
            setStatusLog(`Peer setup error: ${err instanceof Error ? err.message : String(err)}`)
          })
        } else if (msgType === 'offer') {
          const conn = pcRef.current
          const sdp = msg.sdp as SessionDescription | undefined
          if (conn === undefined || sdp === undefined) return
          ;(async () => {
            await conn.setRemoteDescription(sdp)
            hasRemoteDescRef.current = true
            for (const c of pendingIceRef.current) {
              await conn.addIceCandidate(c).catch(() => {})
            }
            pendingIceRef.current = []
            const answer = await conn.createAnswer()
            await conn.setLocalDescription(answer)
            sendSignal({ type: 'answer', sdp: answer })
          })().catch((err) => {
            setStatusLog(`Offer error: ${err instanceof Error ? err.message : String(err)}`)
          })
        } else if (msgType === 'answer') {
          const conn = pcRef.current
          const sdp = msg.sdp as SessionDescription | undefined
          if (conn === undefined || sdp === undefined) return
          ;(async () => {
            await conn.setRemoteDescription(sdp)
            hasRemoteDescRef.current = true
            for (const c of pendingIceRef.current) {
              await conn.addIceCandidate(c).catch(() => {})
            }
            pendingIceRef.current = []
          })().catch((err) => {
            setStatusLog(`Answer error: ${err instanceof Error ? err.message : String(err)}`)
          })
        } else if (msgType === 'ice') {
          const conn = pcRef.current
          const candidate = msg.candidate as IceCandidate | undefined
          if (conn === undefined || candidate === undefined) return
          if (!hasRemoteDescRef.current) {
            pendingIceRef.current.push(candidate)
          } else {
            conn.addIceCandidate(candidate).catch(() => {})
          }
        } else if (msgType === 'e2ee-status') {
          const enabled = msg.enabled === true
          const epoch = typeof msg.keyEpoch === 'number' ? msg.keyEpoch : 0
          setRemoteE2eeBanner(enabled ? `ON (E${epoch})` : 'OFF')
        } else if (msgType === 'peer-left') {
          teardownPeer()
          setRoomState('waiting')
          setRemoteName('Peer disconnected')
          setRemoteE2eeBanner('Unknown')
          setStatusLog('Remote peer left the room — waiting for reconnect…')
        }
      })

      ws.addOnErrorListener((err) => {
        setStatusLog(`Signaling error (${signalingUrl}): ${err.message}`)
      })

      ws.addOnClosedListener(() => {
        if (wsRef.current === ws) {
          wsRef.current = undefined
        }
      })
    } catch (err) {
      setRoomState('idle')
      setStatusLog(`Join error: ${err instanceof Error ? err.message : String(err)}`)
    }
  }, [
    createPeerForRole,
    deviceLabel,
    ensureCryptoReady,
    leaveRoom,
    roomName,
    sendSignal,
    signalingUrl,
    teardownPeer,
  ])

  const toggleE2ee = useCallback(() => {
    const next = !e2eeEnabledRef.current
    e2eeEnabledRef.current = next
    setE2eeEnabled(next)
    if (encryptedDcRef.current !== undefined) {
      encryptedDcRef.current.enabled = next
    } else if (cryptorRef.current !== undefined) {
      cryptorRef.current.enabled = next
    }
    sendSignal({ type: 'e2ee-status', enabled: next, keyEpoch })
    setStatusLog(
      next
        ? 'E2EE ON — DataChannel payloads now authenticated & encrypted with C++20 AES-256-GCM.'
        : 'E2EE OFF — DataChannel payloads now sent as unencrypted plaintext.'
    )
  }, [keyEpoch, sendSignal])

  const ratchetLocalKey = useCallback(() => {
    const { keyProvider } = ensureCryptoReady()
    keyProvider.ratchetSharedKey(0)
    const nextEpoch = keyEpoch + 1
    setKeyEpoch(nextEpoch)
    sendSignal({ type: 'e2ee-status', enabled: e2eeEnabledRef.current, keyEpoch: nextEpoch })
    setStatusLog(`Key ratcheted to Epoch ${nextEpoch} (HKDF-SHA256). Peer auto-ratchets on next packet.`)
  }, [ensureCryptoReady, keyEpoch, sendSignal])

  const toggleWrongKey = useCallback(() => {
    const { keyProvider } = ensureCryptoReady()
    const nextWrong = !usingWrongKey
    setUsingWrongKey(nextWrong)
    keyProvider.setSharedKey(deriveKey32(nextWrong ? WRONG_PASSPHRASE : VALID_PASSPHRASE), 0)
    if (!nextWrong) {
      setKeyEpoch(0)
    }
    setStatusLog(
      nextWrong
        ? 'Mismatched key loaded — incoming AES-256-GCM packets will fail authentication!'
        : 'Restored valid shared room key (Epoch 0).'
    )
  }, [ensureCryptoReady, usingWrongKey])

  const sendMessage = useCallback(
    (customText?: string) => {
      const enc = encryptedDcRef.current
      if (enc === undefined) {
        setStatusLog('DataChannel not open yet — connect both phones first.')
        return
      }
      const trimmed = (customText ?? draftMessage).trim()
      const seq = pingSeqRef.current++
      const text = trimmed.length > 0 ? trimmed : `Ping #${seq} from ${deviceLabel} (E${keyEpoch})`
      const res = enc.sendText(text)
      refreshCryptorStats()
      appendChatLog({
        direction: 'tx',
        kind: res.encrypted ? 'sealed' : 'plaintext',
        text,
        wireHexPreview: res.wireHexPreview,
        wireBytes: res.wireBytes,
      })
      if (customText === undefined) {
        setDraftMessage('')
        messageInputRef.current?.setText('')
      }
      Keyboard.dismiss({ animated: true }).catch(() => {})
    },
    [appendChatLog, deviceLabel, draftMessage, keyEpoch, refreshCryptorStats]
  )

  const applyFilter = useCallback((filter: VideoFilterType) => {
    setActiveFilter(filter)
    const vt = localVideoRef.current
    if (vt === undefined) return
    if (filter === 'none') {
      VideoProcessor.clearFilter(vt.id)
    } else {
      VideoProcessor.setFilter(vt.id, filter, 0.85)
    }
  }, [])

  const applyAudioFilter = useCallback((filter: AudioFilterType) => {
    setActiveAudioFilter(filter)
    if (filter === 'none') {
      AudioProcessor.clearFilter('*')
    } else {
      AudioProcessor.setFilter('*', filter, 0.75)
    }
  }, [])

  const applyZoom = useCallback((factor: number) => {
    setZoomFactor(factor)
    const vt = localVideoRef.current
    if (vt === undefined) return
    vt.setZoom(factor).catch(() => {})
  }, [])

  const toggleMic = useCallback(() => {
    const at = localAudioRef.current
    if (at === undefined) return
    const next = !at.enabled
    at.enabled = next
    setIsMicOn(next)
  }, [])

  const toggleCam = useCallback(() => {
    const vt = localVideoRef.current
    if (vt === undefined) return
    const next = !vt.enabled
    vt.enabled = next
    setIsCamOn(next)
  }, [])

  const flipCamera = useCallback(() => {
    const vt = localVideoRef.current
    if (vt === undefined) return
    vt.switchCamera()
      .then(() => setZoomFactor(1.0))
      .catch(() => {})
  }, [])

  const toggleTorch = useCallback(() => {
    const vt = localVideoRef.current
    if (vt === undefined) return
    const next = !isTorchOn
    vt.setTorch(next)
      .then(() => setIsTorchOn(next))
      .catch((err) => {
        setStatusLog(`Torch requires rear camera: ${err instanceof Error ? err.message : String(err)}`)
      })
  }, [isTorchOn])

  const toggleSpeaker = useCallback(() => {
    const next = !isSpeaker
    AudioSession.selectRoute(next ? 'speaker' : 'earpiece')
      .then(() => setIsSpeaker(next))
      .catch(() => {})
  }, [isSpeaker])

  const triggerPiP = useCallback(() => {
    remoteViewRef.current
      ?.startPiP()
      .then(() => setStatusLog('Entered native Picture-in-Picture.'))
      .catch((err) => setStatusLog(`PiP: ${err instanceof Error ? err.message : String(err)}`))
  }, [])

  const takeSnapshot = useCallback(() => {
    remoteViewRef.current
      ?.captureFrameToFile()
      .then((path) => setSnapshotInfo(`Saved PNG: ${path.split('/').pop() ?? path}`))
      .catch((err) =>
        setSnapshotInfo(`Snapshot error: ${err instanceof Error ? err.message : String(err)}`)
      )
  }, [])

  const primaryTrack = swapViews ? localVideoTrack : remoteVideoTrack
  const pipTrack = swapViews ? remoteVideoTrack : localVideoTrack
  const primaryMirror = swapViews
  const pipMirror = !swapViews

  const isConnected = peerSnapshot.connectionState === 'connected'
  const isInRoom = roomState !== 'idle'
  const stateColor = isConnected
    ? THEME.green
    : roomState === 'waiting' || roomState === 'joining' || roomState === 'connected'
      ? THEME.amber
      : THEME.textMuted
  const stateLabel = isConnected
    ? 'CONNECTED'
    : roomState === 'joining'
      ? 'JOINING'
      : roomState === 'waiting'
        ? 'WAITING'
        : roomState === 'connected'
          ? peerSnapshot.connectionState.toUpperCase()
          : 'IDLE'

  // E2EE shield shown on the video HUD + dock
  const shield: { label: string; color: number; icon: IconName; headline: string } = usingWrongKey
    ? { label: 'KEY MISMATCH', color: THEME.red, icon: 'lock', headline: 'Key mismatch — packets rejected' }
    : e2eeEnabled
      ? { label: 'E2EE · AES-256-GCM', color: THEME.green, icon: 'lock', headline: 'End-to-end encrypted' }
      : { label: 'PLAINTEXT', color: THEME.amber, icon: 'lockOpen', headline: 'Encryption off — plaintext' }

  const rttMs = stats.currentRoundTripTimeMs
  const rttColor = rttMs === undefined ? THEME.textMuted : rttMs < 80 ? THEME.green : rttMs < 200 ? THEME.amber : THEME.red

  // Packet loss % from the raw inbound-rtp stats
  let packetsReceived = 0
  for (const entry of stats.report?.entries ?? []) {
    if (entry.type === 'inbound-rtp') {
      const recv = entry.values.packetsReceived
      if (typeof recv === 'number') packetsReceived += recv
    }
  }
  const lossTotal = packetsReceived + stats.packetsLost
  const lossPct = lossTotal > 0 ? (stats.packetsLost / lossTotal) * 100 : 0
  const lossColor = lossPct < 1 ? THEME.green : lossPct < 5 ? THEME.amber : THEME.red

  const primaryName = swapViews ? `${deviceLabel} · You` : remoteName
  const hudDetail = (() => {
    if (!isInRoom) return 'Not connected'
    if (roomState === 'joining') return 'Connecting to signaling…'
    if (roomState === 'waiting') return `Room "${roomName}" · waiting`
    const parts: string[] = []
    if (remoteDims !== undefined && !swapViews) parts.push(`${remoteDims.width}×${remoteDims.height}`)
    parts.push(rttMs !== undefined ? `${rttMs} ms RTT` : 'measuring RTT')
    return parts.join(' · ')
  })()

  const emptyTitle =
    roomState === 'joining'
      ? 'Connecting…'
      : roomState === 'waiting'
        ? 'Waiting for the second phone'
        : roomState === 'connected'
          ? 'Negotiating media…'
          : 'Ready for a live call'
  const emptySubtitle =
    roomState === 'waiting'
      ? `Open the app on your other device and join room "${roomName}".`
      : roomState === 'idle'
        ? 'Peer-to-peer Chromium WebRTC · hardware VideoToolbox / MediaCodec'
        : 'Exchanging SDP & ICE candidates over the signaling socket'

  const dismissKeyboard = () => {
    Keyboard.dismiss({ animated: true }).catch(() => {})
  }

  return (
    <ScrollView layout={{ flex: 1 }} style={{ background: THEME.bg }} showsVerticalScrollIndicator={false}>
      <ScrollViewContent
        layout={{
          paddingTop: embedded ? 10 : insets.top + 12,
          paddingBottom: insets.bottom + 36 + keyboardInset,
          paddingHorizontal: 16,
          gap: 14,
        }}
      >
        {/* ───────────── Header ───────────── */}
        <View layout={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 12 }}>
          <View layout={{ flex: 1, gap: 2 }}>
            <Text fontSize={26} fontWeight="bold" color={THEME.textPrimary} numberOfLines={1}>
              Live Room
            </Text>
            <Text fontSize={TYPE.caption} color={THEME.textSecondary} numberOfLines={1}>
              {`${deviceLabel} · room "${roomName}"${role !== '—' ? ` · ${role}` : ''}`}
            </Text>
          </View>
          <StatusPill label={stateLabel} color={stateColor} dot size="md" />
        </View>

        {/* ───────────── Cinema stage ───────────── */}
        <View
          style={{ background: THEME.hairline, cornerRadius: 28 }}
          layout={{ padding: 1 }}
          gestureRecognizers={stageTapGestures}
        >
          <View
            style={{ background: 0x07080cff, cornerRadius: 27 }}
            layout={{ height: 480, width: '100%', overflow: 'hidden', position: 'relative' }}
          >
            <RTCVideoView
              ref={remoteViewRef}
              track={primaryTrack}
              mirror={primaryMirror}
              objectFit={fit}
              enablePiP={true}
              onFirstFrameRendered={() => {
                if (joinedAtRef.current > 0) {
                  setFirstFrameMs(Math.round(performance.now() - joinedAtRef.current))
                }
              }}
              onVideoSizeChanged={(dims) => setRemoteDims(dims)}
              layout={{ position: 'absolute', top: 0, left: 0, right: 0, bottom: 0 }}
            />

            {/* Empty / waiting state */}
            {primaryTrack === undefined ? (
              <View
                style={{
                  background: {
                    type: 'linear-gradient',
                    colors: [0x111628ff, 0x07080cff],
                    start: { x: 0.2, y: 0 },
                    end: { x: 0.8, y: 1 },
                  },
                }}
                layout={{
                  position: 'absolute',
                  top: 0,
                  left: 0,
                  right: 0,
                  bottom: 0,
                  alignItems: 'center',
                  justifyContent: 'center',
                  paddingHorizontal: 28,
                  paddingBottom: pipTrack !== undefined ? 156 : 60,
                  gap: 10,
                }}
              >
                <View
                  style={{
                    background: {
                      type: 'linear-gradient',
                      colors: [THEME.accent, THEME.purple],
                      start: { x: 0, y: 0 },
                      end: { x: 1, y: 1 },
                    },
                    cornerRadius: 36,
                  }}
                  layout={{ width: 72, height: 72, alignItems: 'center', justifyContent: 'center', marginBottom: 6 }}
                >
                  <Icon name={roomState === 'idle' ? 'cam' : 'call'} size={32} color={0xffffffff} />
                </View>
                <Text fontSize={20} fontWeight="bold" color={THEME.textPrimary} textAlign="center">
                  {emptyTitle}
                </Text>
                <Text fontSize={13} color={THEME.textSecondary} textAlign="center" lineHeight={18}>
                  {emptySubtitle}
                </Text>
                <View layout={{ flexDirection: 'row', gap: 6, marginTop: 4 }}>
                  <StatusPill label={`ROOM · ${roomName.toUpperCase()}`} color={THEME.accent} />
                  <StatusPill label={useUsbTunnel ? 'USB TUNNEL' : 'LAN 192.168.100.38'} color={THEME.textSecondary} />
                </View>
              </View>
            ) : null}

            {/* Local camera disabled while shown full-screen */}
            {primaryTrack !== undefined && swapViews && !isCamOn ? (
              <View
                style={{ background: 0x07080cf2 }}
                layout={{ position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, alignItems: 'center', justifyContent: 'center', gap: 8 }}
              >
                <Icon name="camOff" size={36} color={THEME.textSecondary} />
                <Text fontSize={15} fontWeight="semibold" color={THEME.textSecondary}>
                  Camera Off
                </Text>
              </View>
            ) : null}

            {/* Cinematic scrims so the HUD reads on any frame */}
            <View
              style={{ background: { type: 'linear-gradient', colors: [0x000000a6, 0x00000000] } }}
              layout={{ position: 'absolute', top: 0, left: 0, right: 0, height: 120 }}
            />
            <View
              style={{ background: { type: 'linear-gradient', colors: [0x00000000, 0x000000b3] } }}
              layout={{ position: 'absolute', bottom: 0, left: 0, right: 0, height: 170 }}
            />

            {/* Top HUD */}
            <View
              layout={{
                position: 'absolute',
                top: 12,
                left: 12,
                right: 12,
                flexDirection: 'row',
                justifyContent: 'space-between',
                alignItems: 'flex-start',
                gap: 8,
              }}
            >
              <View
                style={{ background: 0x0a0c12b3, cornerRadius: 16 }}
                layout={{ flexShrink: 1, paddingHorizontal: 12, paddingVertical: 8, gap: 2 }}
              >
                <View layout={{ flexDirection: 'row', alignItems: 'center', gap: 7 }}>
                  <Dot color={stateColor} size={8} />
                  <Text fontSize={14} fontWeight="semibold" color={0xffffffff} numberOfLines={1}>
                    {primaryName}
                  </Text>
                </View>
                <Text fontSize={11} fontWeight="medium" color={0xffffffb3} numberOfLines={1}>
                  {hudDetail}
                </Text>
              </View>

              <StatusPill label={shield.label} color={shield.color} icon={shield.icon} bgColor={0x0a0c12d9} size="md" />
            </View>

            {/* Active filter / zoom tags */}
            {activeFilter !== 'none' || zoomFactor > 1.0 ? (
              <View layout={{ position: 'absolute', top: 72, left: 12, flexDirection: 'row', gap: 6 }}>
                {activeFilter !== 'none' ? (
                  <StatusPill label={`${activeFilter.toUpperCase()} · GPU`} color={THEME.purple} bgColor={0x0a0c12cc} />
                ) : null}
                {zoomFactor > 1.0 ? (
                  <StatusPill label={`${zoomFactor.toFixed(1)}× ZOOM`} color={THEME.cyan} bgColor={0x0a0c12cc} />
                ) : null}
              </View>
            ) : null}

            {/* Floating local PiP (tap to swap) */}
            {localVideoTrack !== undefined ? (
              <View
                style={{ background: 0xffffff59, cornerRadius: 20 }}
                layout={{ position: 'absolute', bottom: 96, right: 12, width: 100, height: 140, padding: 1.5 }}
                gestureRecognizers={pipTapGestures}
              >
                <View
                  style={{ background: 0x0b0d14ff, cornerRadius: 18.5 }}
                  layout={{ flex: 1, overflow: 'hidden', position: 'relative' }}
                >
                  <RTCVideoView track={pipTrack} mirror={pipMirror} objectFit="cover" layout={{ flex: 1 }} />
                  {!isCamOn && !swapViews ? (
                    <View
                      style={{ background: 0x0b0d14f2 }}
                      layout={{
                        position: 'absolute',
                        top: 0,
                        left: 0,
                        right: 0,
                        bottom: 0,
                        alignItems: 'center',
                        justifyContent: 'center',
                        gap: 6,
                      }}
                    >
                      <Icon name="camOff" size={22} color={THEME.textSecondary} />
                      <Text fontSize={11} fontWeight="semibold" color={THEME.textSecondary}>
                        Camera Off
                      </Text>
                    </View>
                  ) : null}
                  <View
                    style={{ background: 0x0a0c12b3, cornerRadius: 8 }}
                    layout={{ position: 'absolute', left: 6, bottom: 6, paddingHorizontal: 6, paddingVertical: 2 }}
                  >
                    <Text fontSize={9} fontWeight="semibold" color={0xffffffe6}>
                      {swapViews ? 'PEER' : 'YOU'}
                    </Text>
                  </View>
                </View>
              </View>
            ) : null}

            {/* Floating call-control dock */}
            <View
              layout={{
                position: 'absolute',
                left: 0,
                right: 0,
                bottom: 16,
                flexDirection: 'row',
                justifyContent: 'center',
                alignItems: 'center',
                gap: 14,
              }}
            >
              {isInRoom ? (
                <>
                  <CallButton icon={isMicOn ? 'mic' : 'micOff'} tone={isMicOn ? 'glass' : 'off'} onPress={toggleMic} />
                  <CallButton icon={isCamOn ? 'cam' : 'camOff'} tone={isCamOn ? 'glass' : 'off'} onPress={toggleCam} />
                  <CallButton icon="flip" onPress={flipCamera} />
                  <CallButton
                    icon={shield.icon}
                    tone={usingWrongKey ? 'danger' : e2eeEnabled ? 'secure' : 'warning'}
                    onPress={toggleE2ee}
                  />
                  <CallButton icon="callEnd" tone="danger" onPress={leaveRoom} />
                </>
              ) : (
                <>
                  <CallButton icon={shield.icon} tone={e2eeEnabled ? 'secure' : 'warning'} onPress={toggleE2ee} />
                  <ActionButton label="Join Live Room" icon="call" tone="success" onPress={() => void joinRoom()} />
                </>
              )}
            </View>
          </View>
        </View>

        {/* Status line */}
        <View layout={{ flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 4 }}>
          <Dot color={stateColor} size={6} />
          <Text fontSize={TYPE.caption} color={THEME.textSecondary} numberOfLines={2} lineHeight={16}>
            {statusLog}
          </Text>
        </View>

        {/* ───────────── Instant GPU filter strip ───────────── */}
        <Surface radius={22} layout={{ paddingHorizontal: 12, paddingTop: 12, paddingBottom: 10, gap: 10 }}>
          <View layout={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingHorizontal: 4 }}>
            <Eyebrow label="PRE-ENCODE VIDEO FILTER" />
            <StatusPill label={gpuEngineLabel} color={THEME.purple} />
          </View>
          <View layout={{ flexDirection: 'row', justifyContent: 'space-between' }}>
            {VIDEO_FILTER_SWATCHES.map((f) => (
              <FilterSwatch
                key={f.id}
                label={f.label}
                colors={f.colors}
                selected={activeFilter === f.id}
                onPress={() => applyFilter(f.id)}
              />
            ))}
          </View>
        </Surface>

        {/* ───────────── Drawer sub-tabs ───────────── */}
        <SegmentedControl options={PANEL_OPTIONS} value={panel} onChange={setPanel} />

        {panel === 'e2ee' ? (
          <>
            <Surface radius={22} layout={{ padding: 16, gap: 14 }}>
              <View layout={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
                <View
                  style={{ background: withAlpha(shield.color, 0x2e), cornerRadius: 22 }}
                  layout={{ width: 44, height: 44, alignItems: 'center', justifyContent: 'center' }}
                >
                  <Icon name={shield.icon} size={22} color={shield.color} />
                </View>
                <View layout={{ flex: 1, gap: 2 }}>
                  <Text fontSize={TYPE.title} fontWeight="bold" color={THEME.textPrimary} numberOfLines={1}>
                    {shield.headline}
                  </Text>
                  <Text fontSize={11} color={THEME.textSecondary} numberOfLines={1}>
                    {`C++20 SFrame · AES-256-GCM · HKDF · epoch E${keyEpoch}`}
                  </Text>
                </View>
              </View>

              <View layout={{ flexDirection: 'row', gap: 8 }}>
                <StatusPill
                  label={dcReady ? 'SCTP CHANNEL OPEN' : 'CHANNEL WAITING'}
                  color={dcReady ? THEME.green : THEME.amber}
                  dot
                />
                <StatusPill
                  label={`PEER E2EE · ${remoteE2eeBanner.toUpperCase()}`}
                  color={remoteE2eeBanner.startsWith('ON') ? THEME.green : remoteE2eeBanner === 'OFF' ? THEME.amber : THEME.textSecondary}
                />
              </View>

              <View layout={{ flexDirection: 'row', gap: 8 }}>
                <ActionButton
                  compact
                  fill
                  icon={e2eeEnabled ? 'lock' : 'lockOpen'}
                  label={e2eeEnabled ? 'E2EE On' : 'E2EE Off'}
                  tone={e2eeEnabled ? 'success' : 'warning'}
                  onPress={toggleE2ee}
                />
                <ActionButton compact fill label={`Ratchet → E${keyEpoch + 1}`} tone="primary" onPress={ratchetLocalKey} />
                <ActionButton
                  compact
                  fill
                  label={usingWrongKey ? 'Restore Key' : 'Wrong Key'}
                  tone={usingWrongKey ? 'danger' : 'neutral'}
                  onPress={toggleWrongKey}
                />
              </View>

              {/* Composer: input + Send + Done (keyboard always dismissable) */}
              <View layout={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                <Surface
                  radius={14}
                  background={THEME.surfaceSunken}
                  outerLayout={{ flex: 1 }}
                  layout={{ paddingHorizontal: 12, paddingVertical: 6 }}
                >
                  <TextInput
                    ref={messageInputRef}
                    placeholder="Type an encrypted message…"
                    onTextChanged={(ev) => setDraftMessage(ev.text)}
                    layout={{ height: 30 }}
                  />
                </Surface>
                <ActionButton compact label="Send" tone="primary" onPress={() => sendMessage()} />
                {keyboardInset > 0 ? <ActionButton compact label="Done" onPress={dismissKeyboard} /> : null}
              </View>

              <View layout={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
                <Chip label="Quick Ping" selected={false} onPress={() => sendMessage('')} />
                <Chip label="Hello NitroUI!" selected={false} onPress={() => sendMessage(`Hello from ${deviceLabel}!`)} />
                <Chip
                  label="Verify Cipher"
                  selected={false}
                  onPress={() => sendMessage(`SFrame AES-256-GCM verify @ E${keyEpoch}`)}
                />
              </View>

              <View layout={{ flexDirection: 'row', gap: 6 }}>
                <MetricTile label="ENCRYPTED" value={`${cryptorStats?.encryptedFrames ?? 0}`} accent={THEME.cyan} />
                <MetricTile label="DECRYPTED" value={`${cryptorStats?.decryptedFrames ?? 0}`} accent={THEME.green} />
                <MetricTile
                  label="AUTH FAIL"
                  value={`${cryptorStats?.decryptionFailures ?? 0}`}
                  accent={(cryptorStats?.decryptionFailures ?? 0) > 0 ? THEME.red : THEME.textSecondary}
                />
                <MetricTile label="RATCHETS" value={`${cryptorStats?.keyRatchets ?? 0}`} accent={THEME.purple} />
              </View>
            </Surface>

            <SectionCard
              eyebrow="WIRE INSPECTOR"
              title="Live packet proof"
              subtitle="What your app sees vs. the raw bytes on the network"
              rightBadge={`${chatLog.length} PKT`}
              rightBadgeColor={THEME.accent}
            >
              {chatLog.length === 0 ? (
                <View style={{ background: THEME.surfaceSunken, cornerRadius: 14 }} layout={{ padding: 16, gap: 4, alignItems: 'center' }}>
                  <Text fontSize={13} fontWeight="semibold" color={THEME.textSecondary} textAlign="center">
                    No packets yet
                  </Text>
                  <Text fontSize={TYPE.caption} color={THEME.textMuted} textAlign="center">
                    Send a message, then flip E2EE off to watch the wire bytes turn readable.
                  </Text>
                </View>
              ) : (
                <View layout={{ gap: 10 }}>
                  {chatLog.map((item) => (
                    <PacketCard key={item.id} item={item} />
                  ))}
                </View>
              )}
            </SectionCard>
          </>
        ) : null}

        {panel === 'media' ? (
          <Surface radius={22} layout={{ padding: 16, gap: 18 }}>
            <AudioLevelMeter level={micLevel.level} active={isMicOn && localAudioTrack !== undefined} />

            <View layout={{ gap: 8 }}>
              <Eyebrow label="AUDIO OUTPUT" />
              <SegmentedControl
                options={[
                  { value: 'speaker', label: 'Speaker' },
                  { value: 'earpiece', label: 'Earpiece' },
                ]}
                value={isSpeaker ? 'speaker' : 'earpiece'}
                onChange={(v) => {
                  if ((v === 'speaker') !== isSpeaker) toggleSpeaker()
                }}
              />
            </View>

            <View layout={{ gap: 8 }}>
              <View layout={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
                <Eyebrow label="AUDIO DSP · OFF UI THREAD" />
                {activeAudioFilter !== 'none' ? <StatusPill label="ACTIVE" color={THEME.purple} dot /> : null}
              </View>
              <View layout={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
                {AUDIO_FILTERS.map((af) => (
                  <Chip
                    key={af.id}
                    label={af.label}
                    selected={activeAudioFilter === af.id}
                    color={THEME.purple}
                    onPress={() => applyAudioFilter(af.id)}
                  />
                ))}
              </View>
            </View>

            <View layout={{ gap: 8 }}>
              <Eyebrow label="CAMERA ZOOM" />
              <SegmentedControl
                options={ZOOM_OPTIONS}
                value={zoomFactor.toFixed(1)}
                onChange={(v) => applyZoom(Number(v))}
              />
            </View>

            <View layout={{ gap: 8 }}>
              <Eyebrow label="CAMERA & VIEW" />
              <View layout={{ flexDirection: 'row', gap: 8 }}>
                <ToggleTile label="TORCH" value={isTorchOn ? 'On' : 'Off'} active={isTorchOn} color={THEME.amber} onPress={toggleTorch} />
                <ToggleTile
                  label="FIT"
                  value={fit === 'cover' ? 'Cover' : 'Contain'}
                  onPress={() => setFit((f) => (f === 'cover' ? 'contain' : 'cover'))}
                />
                <ToggleTile label="NATIVE" value="PiP" onPress={triggerPiP} />
                <ToggleTile label="FRAME" value="Snapshot" onPress={takeSnapshot} />
              </View>
              {snapshotInfo !== undefined ? (
                <Text fontSize={11} fontWeight="medium" color={THEME.cyan}>
                  {snapshotInfo}
                </Text>
              ) : null}
            </View>

            <View layout={{ gap: 8 }}>
              <View layout={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
                <Eyebrow label="ROOM" />
                {isInRoom ? (
                  <Text fontSize={TYPE.micro} color={THEME.textMuted}>
                    Leave the call to switch rooms
                  </Text>
                ) : null}
              </View>
              <SegmentedControl options={ROOM_OPTIONS} value={roomName as (typeof ROOMS)[number]} onChange={setRoomName} disabled={isInRoom} />
            </View>

            <View layout={{ gap: 8 }}>
              <Eyebrow label="SIGNALING SERVER" />
              <SegmentedControl
                options={SIGNALING_OPTIONS}
                value={useUsbTunnel ? 'usb' : 'lan'}
                onChange={(v) => setUseUsbTunnel(v === 'usb')}
              />
              <Text fontSize={TYPE.micro} color={THEME.textMuted}>
                {signalingUrl}
              </Text>
            </View>
          </Surface>
        ) : null}

        {panel === 'telemetry' ? (
          <Surface radius={22} layout={{ padding: 16, gap: 14 }}>
            <View layout={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
              <Eyebrow label="LIVE WEBRTC STATS · 1 HZ" />
              <StatusPill label={stateLabel} color={stateColor} dot />
            </View>
            <View layout={{ flexDirection: 'row', gap: 8 }}>
              <MetricTile label="RTT" value={rttMs !== undefined ? `${rttMs} ms` : '—'} accent={rttColor} />
              <MetricTile label="1ST FRAME" value={firstFrameMs !== undefined ? `${firstFrameMs} ms` : '—'} accent={THEME.cyan} />
              <MetricTile label="PACKET LOSS" value={lossTotal > 0 ? `${lossPct.toFixed(1)}%` : '—'} accent={lossTotal > 0 ? lossColor : THEME.textMuted} />
            </View>
            <View layout={{ flexDirection: 'row', gap: 8 }}>
              <MetricTile label="SENT" value={`${(stats.bytesSent / (1024 * 1024)).toFixed(2)} MB`} />
              <MetricTile label="RECV" value={`${(stats.bytesReceived / (1024 * 1024)).toFixed(2)} MB`} />
              <MetricTile
                label="ICE"
                value={peerSnapshot.iceConnectionState}
                accent={peerSnapshot.iceConnectionState === 'connected' || peerSnapshot.iceConnectionState === 'completed' ? THEME.green : THEME.textSecondary}
              />
            </View>
            <View style={{ background: THEME.surfaceSunken, cornerRadius: 14 }} layout={{ paddingHorizontal: 12, paddingVertical: 8, gap: 4 }}>
              <KeyValueRow label="Connection" value={peerSnapshot.connectionState} color={stateColor} />
              <KeyValueRow label="Signaling" value={peerSnapshot.signalingState} />
              <KeyValueRow label="Role" value={role} />
              <KeyValueRow
                label="Decoded video"
                value={remoteDims !== undefined ? `${remoteDims.width}×${remoteDims.height}` : '—'}
              />
              <KeyValueRow label="Packets lost" value={`${stats.packetsLost}`} />
              <KeyValueRow label="Signaling URL" value={signalingUrl} />
            </View>
          </Surface>
        ) : null}
      </ScrollViewContent>
    </ScrollView>
  )
}

/* -------------------------------------------------------------------------- */

function PacketCard({ item }: { item: ChatLogItem }) {
  const meta = PACKET_META[item.kind]
  return (
    <View style={{ background: withAlpha(meta.color, 0x40), cornerRadius: 16 }} layout={{ padding: 1 }}>
      <View
        style={{ background: THEME.surfaceRaised, cornerRadius: 15 }}
        layout={{ padding: 12, gap: 10, flexDirection: 'row' }}
      >
        <View style={{ background: meta.color, cornerRadius: 2 }} layout={{ width: 3 }} />
        <View layout={{ flex: 1, gap: 8 }}>
          <View layout={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 6 }}>
            <View layout={{ flexDirection: 'row', alignItems: 'center', gap: 6, flexShrink: 1 }}>
              <View
                style={{ background: item.direction === 'tx' ? withAlpha(THEME.accent, 0x33) : withAlpha(THEME.textSecondary, 0x26), cornerRadius: 6 }}
                layout={{ paddingHorizontal: 6, paddingVertical: 2 }}
              >
                <Text fontSize={9} fontWeight="bold" color={item.direction === 'tx' ? THEME.accent : THEME.textSecondary}>
                  {item.direction === 'tx' ? 'SENT' : 'RECEIVED'}
                </Text>
              </View>
              <StatusPill label={meta.badge} color={meta.color} icon={meta.icon} />
            </View>
            <Text fontSize={TYPE.micro} fontWeight="semibold" color={THEME.textMuted}>
              {`${item.wireBytes} B`}
            </Text>
          </View>

          <View layout={{ gap: 2 }}>
            <Eyebrow label={meta.textLabel} color={withAlpha(meta.color, 0xcc)} />
            <Text fontSize={15} fontWeight="semibold" color={THEME.textPrimary}>
              {item.text.length > 0 ? item.text : '(empty)'}
            </Text>
          </View>

          <View layout={{ gap: 4 }}>
            <Eyebrow label="ON THE WIRE" />
            <HexDump hex={item.wireHexPreview} color={meta.color} />
          </View>
        </View>
      </View>
    </View>
  )
}
