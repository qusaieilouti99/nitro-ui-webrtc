import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Platform } from 'nitro-ui-core'
import { WebSocket } from 'nitro-networking'
import {
  Image,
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
import callEndIcon from '../assets/icons/call-end.svg'
import callIcon from '../assets/icons/call.svg'
import flipCameraIcon from '../assets/icons/flip-camera.svg'
import lockOpenIcon from '../assets/icons/lock-open.svg'
import lockIcon from '../assets/icons/lock.svg'
import micOffIcon from '../assets/icons/mic-off.svg'
import micIcon from '../assets/icons/mic.svg'
import videocamOffIcon from '../assets/icons/videocam-off.svg'
import videocamIcon from '../assets/icons/videocam.svg'
import { ActionButton } from '../components/ActionButton'
import {
  AudioLevelMeter,
  Card,
  Chip,
  Hairline,
  ListRow,
  RoundCallButton,
  SegmentedControl,
  StatCell,
  StatusPill,
  THEME,
} from '../components/DesignSystem'

const LAN_SIGNALING_URL = 'ws://192.168.100.38:9090'
const USB_SIGNALING_URL = 'ws://127.0.0.1:9090'
const ROOMS = ['demo', 'studio', 'e2ee'] as const
const ZOOM_PRESETS = [1.0, 1.5, 2.0, 3.0] as const
const PARTICIPANT_KEY_ID = 'room-demo'
const VALID_PASSPHRASE = 'nitro-ui-webrtc-e2ee-room-demo-2026'
const WRONG_PASSPHRASE = 'wrong-key-for-tamper-verification!!'

const VIDEO_FILTERS: readonly { key: VideoFilterType; label: string }[] = [
  { key: 'none', label: 'Original' },
  { key: 'blur', label: 'Blur' },
  { key: 'noir', label: 'Noir' },
  { key: 'sepia', label: 'Sepia' },
  { key: 'pixelate', label: 'Pixelate' },
  { key: 'vivid', label: 'Vivid' },
  { key: 'invert', label: 'Invert' },
]

const AUDIO_FILTERS: readonly { key: AudioFilterType; label: string }[] = [
  { key: 'none', label: 'Off' },
  { key: 'noise-gate', label: 'Noise Gate' },
  { key: 'high-pass', label: 'High-Pass' },
  { key: 'voice-clarity', label: 'Clarity' },
  { key: 'gain-boost', label: 'Boost' },
  { key: 'robot', label: 'Robot' },
]

const PANEL_TABS = [
  { key: 'filters' as const, label: 'Filters' },
  { key: 'e2ee' as const, label: 'E2EE' },
  { key: 'controls' as const, label: 'Controls' },
  { key: 'stats' as const, label: 'Stats' },
]

interface ChatLogItem {
  id: number
  direction: 'tx' | 'rx'
  statusLabel: string
  statusColor: number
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
  const gpuEngineLabel = Platform.OS === 'ios' ? 'Metal GPU' : 'OpenGL ES 2.0'

  const [panelTab, setPanelTab] = useState<'filters' | 'e2ee' | 'controls' | 'stats'>('filters')
  const [roomName, setRoomName] = useState<string>('demo')
  const [useUsbTunnel, setUseUsbTunnel] = useState(false)
  const signalingUrl = useUsbTunnel ? USB_SIGNALING_URL : LAN_SIGNALING_URL

  const [roomState, setRoomState] = useState<'idle' | 'joining' | 'waiting' | 'connected'>('idle')
  const [role, setRole] = useState<string>('')
  const [remoteName, setRemoteName] = useState<string>('Waiting for peer')
  const [statusNote, setStatusNote] = useState<string>('Ready to join a peer-to-peer WebRTC call.')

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

  const [e2eeEnabled, setE2eeEnabled] = useState(true)
  const [usingWrongKey, setUsingWrongKey] = useState(false)
  const [keyEpoch, setKeyEpoch] = useState(0)
  const [remoteE2eeBanner, setRemoteE2eeBanner] = useState<string>('Unknown')
  const [dcReady, setDcReady] = useState(false)
  const [draftMessage, setDraftMessage] = useState('')
  const [chatLog, setChatLog] = useState<ChatLogItem[]>([])
  const [cryptorStats, setCryptorStats] = useState<FrameCryptorStats | undefined>(undefined)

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

  const pipTapGestures = useMemo(() => {
    const tap = new TapGestureRecognizer()
    tap.onTap = () => setSwapViews((prev) => !prev)
    return [tap]
  }, [])

  const stageTapGestures = useMemo(() => {
    const tap = new TapGestureRecognizer()
    tap.onTap = () => {
      Keyboard.dismiss({ animated: true }).catch(() => {})
    }
    return [tap]
  }, [])

  const appendChatLog = useCallback((entry: Omit<ChatLogItem, 'id'>) => {
    const item: ChatLogItem = { ...entry, id: logSeqRef.current++ }
    setChatLog((prev) => [item, ...prev].slice(0, 5))
  }, [])

  const refreshCryptorStats = useCallback(() => {
    const c = cryptorRef.current
    if (c !== undefined) setCryptorStats(c.getStats())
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
    return { keyProvider: keyProviderRef.current, cryptor: cryptorRef.current! }
  }, [])

  const sendSignal = useCallback((payload: Record<string, unknown>) => {
    wsRef.current?.send(JSON.stringify(payload)).catch(() => {})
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
    setRole('')
    setRemoteName('Waiting for peer')
    setRemoteE2eeBanner('Unknown')
    setStatusNote('Call ended and tracks released.')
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
      if (localAudioRef.current !== undefined) {
        AudioProcessor.clearFilter('*')
        localAudioRef.current.stop()
      }
    }
  }, [])

  const attachDataChannel = useCallback(
    (dc: DataChannel) => {
      rawDcRef.current = dc
      const { cryptor } = ensureCryptoReady()
      const enc = new EncryptedDataChannel(dc, cryptor, e2eeEnabledRef.current)
      encryptedDcRef.current = enc

      if (dc.readyState === 'open') setDcReady(true)
      dc.addOnStateChangeListener((state) => {
        if (state === 'open') {
          setDcReady(true)
          setStatusNote('Connected with encrypted DataChannel open.')
        } else if (state === 'closed' || state === 'closing') {
          setDcReady(false)
        }
      })
      enc.addOnMessageListener((evt: EncryptedMessageEvent) => {
        refreshCryptorStats()
        if (evt.wireEncrypted && evt.verified) {
          appendChatLog({
            direction: 'rx',
            statusLabel: 'Received · AES-256-GCM verified',
            statusColor: THEME.green,
            text: evt.text ?? '',
            wireHexPreview: evt.wireHexPreview,
            wireBytes: evt.wireBytes,
          })
        } else if (!evt.wireEncrypted) {
          appendChatLog({
            direction: 'rx',
            statusLabel: 'Received · Plaintext',
            statusColor: THEME.amber,
            text: evt.text ?? '',
            wireHexPreview: evt.wireHexPreview,
            wireBytes: evt.wireBytes,
          })
        } else {
          appendChatLog({
            direction: 'rx',
            statusLabel: 'Rejected · Auth failed',
            statusColor: THEME.red,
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
      setStatusNote(`Paired with ${peerDisplayName} as ${assignedRole}.`)

      const connection = new PeerConnection({
        iceServers: [{ urls: ['stun:stun.l.google.com:19302'] }],
      })
      pcRef.current = connection
      setPc(connection)

      connection.addOnIceCandidateListener((candidate) => {
        if (candidate !== undefined) sendSignal({ type: 'ice', candidate })
      })
      connection.addOnTrackListener((event) => {
        if (event.track.kind === 'video') setRemoteVideoTrack(event.track as VideoTrack)
      })
      connection.addOnDataChannelListener((dc) => attachDataChannel(dc))

      if (localVideoRef.current !== undefined) connection.addTrack(localVideoRef.current, ['room-stream'])
      if (localAudioRef.current !== undefined) connection.addTrack(localAudioRef.current, ['room-stream'])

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

      sendSignal({ type: 'e2ee-status', enabled: e2eeEnabledRef.current, keyEpoch })
    },
    [attachDataChannel, keyEpoch, sendSignal, teardownPeer]
  )

  const joinRoom = useCallback(async () => {
    leaveRoom()
    setRoomState('joining')
    setStatusNote(`Connecting to room "${roomName}"...`)
    ensureCryptoReady()

    try {
      await AudioSession.configure({ mode: 'video-chat', defaultToSpeaker: true, allowBluetooth: true })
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
        setStatusNote(`Joined room "${roomName}". Waiting for the second device.`)
        ws.send(JSON.stringify({ type: 'join', room: roomName, peerName: deviceLabel })).catch(() => {})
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
            setStatusNote(`Peer error: ${err instanceof Error ? err.message : String(err)}`)
          })
        } else if (msgType === 'offer') {
          const conn = pcRef.current
          const sdp = msg.sdp as SessionDescription | undefined
          if (conn === undefined || sdp === undefined) return
          ;(async () => {
            await conn.setRemoteDescription(sdp)
            hasRemoteDescRef.current = true
            for (const c of pendingIceRef.current) await conn.addIceCandidate(c).catch(() => {})
            pendingIceRef.current = []
            const answer = await conn.createAnswer()
            await conn.setLocalDescription(answer)
            sendSignal({ type: 'answer', sdp: answer })
          })().catch((err) => {
            setStatusNote(`Offer error: ${err instanceof Error ? err.message : String(err)}`)
          })
        } else if (msgType === 'answer') {
          const conn = pcRef.current
          const sdp = msg.sdp as SessionDescription | undefined
          if (conn === undefined || sdp === undefined) return
          ;(async () => {
            await conn.setRemoteDescription(sdp)
            hasRemoteDescRef.current = true
            for (const c of pendingIceRef.current) await conn.addIceCandidate(c).catch(() => {})
            pendingIceRef.current = []
          })().catch((err) => {
            setStatusNote(`Answer error: ${err instanceof Error ? err.message : String(err)}`)
          })
        } else if (msgType === 'ice') {
          const conn = pcRef.current
          const candidate = msg.candidate as IceCandidate | undefined
          if (conn === undefined || candidate === undefined) return
          if (!hasRemoteDescRef.current) pendingIceRef.current.push(candidate)
          else conn.addIceCandidate(candidate).catch(() => {})
        } else if (msgType === 'e2ee-status') {
          const enabled = msg.enabled === true
          const epoch = typeof msg.keyEpoch === 'number' ? msg.keyEpoch : 0
          setRemoteE2eeBanner(enabled ? `On (E${epoch})` : 'Off')
        } else if (msgType === 'peer-left') {
          teardownPeer()
          setRoomState('waiting')
          setRemoteName('Waiting for peer')
          setRemoteE2eeBanner('Unknown')
          setStatusNote('Remote device left. Waiting for reconnect.')
        }
      })

      ws.addOnErrorListener((err) => setStatusNote(`Signaling error: ${err.message}`))
      ws.addOnClosedListener(() => {
        if (wsRef.current === ws) wsRef.current = undefined
      })
    } catch (err) {
      setRoomState('idle')
      setStatusNote(`Join error: ${err instanceof Error ? err.message : String(err)}`)
    }
  }, [createPeerForRole, deviceLabel, ensureCryptoReady, leaveRoom, roomName, sendSignal, signalingUrl, teardownPeer])

  const toggleE2ee = useCallback(() => {
    const next = !e2eeEnabledRef.current
    e2eeEnabledRef.current = next
    setE2eeEnabled(next)
    if (encryptedDcRef.current !== undefined) encryptedDcRef.current.enabled = next
    else if (cryptorRef.current !== undefined) cryptorRef.current.enabled = next
    sendSignal({ type: 'e2ee-status', enabled: next, keyEpoch })
    setStatusNote(next ? 'End-to-end encryption enabled.' : 'Encryption turned off (plaintext).')
  }, [keyEpoch, sendSignal])

  const ratchetLocalKey = useCallback(() => {
    const { keyProvider } = ensureCryptoReady()
    keyProvider.ratchetSharedKey(0)
    const nextEpoch = keyEpoch + 1
    setKeyEpoch(nextEpoch)
    sendSignal({ type: 'e2ee-status', enabled: e2eeEnabledRef.current, keyEpoch: nextEpoch })
    setStatusNote(`Key ratcheted to Epoch ${nextEpoch}.`)
  }, [ensureCryptoReady, keyEpoch, sendSignal])

  const toggleWrongKey = useCallback(() => {
    const { keyProvider } = ensureCryptoReady()
    const nextWrong = !usingWrongKey
    setUsingWrongKey(nextWrong)
    keyProvider.setSharedKey(deriveKey32(nextWrong ? WRONG_PASSPHRASE : VALID_PASSPHRASE), 0)
    if (!nextWrong) setKeyEpoch(0)
    setStatusNote(nextWrong ? 'Wrong key loaded. Incoming packets will fail auth.' : 'Valid room key restored.')
  }, [ensureCryptoReady, usingWrongKey])

  const sendMessage = useCallback(
    (customText?: string) => {
      const enc = encryptedDcRef.current
      if (enc === undefined) {
        setStatusNote('Connect both devices before sending messages.')
        return
      }
      const trimmed = (customText ?? draftMessage).trim()
      const seq = pingSeqRef.current++
      const text = trimmed.length > 0 ? trimmed : `Ping #${seq} from ${deviceLabel}`
      const res = enc.sendText(text)
      refreshCryptorStats()
      appendChatLog({
        direction: 'tx',
        statusLabel: res.encrypted ? 'Sent · AES-256-GCM sealed' : 'Sent · Plaintext',
        statusColor: res.encrypted ? THEME.ink : THEME.amber,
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
    [appendChatLog, deviceLabel, draftMessage, refreshCryptorStats]
  )

  const applyFilter = useCallback((filter: VideoFilterType) => {
    setActiveFilter(filter)
    const vt = localVideoRef.current
    if (vt === undefined) return
    if (filter === 'none') VideoProcessor.clearFilter(vt.id)
    else VideoProcessor.setFilter(vt.id, filter, 0.85)
  }, [])

  const applyAudioFilter = useCallback((filter: AudioFilterType) => {
    setActiveAudioFilter(filter)
    if (filter === 'none') AudioProcessor.clearFilter('*')
    else AudioProcessor.setFilter('*', filter, 0.75)
  }, [])

  const applyZoom = useCallback((factor: number) => {
    setZoomFactor(factor)
    localVideoRef.current?.setZoom(factor).catch(() => {})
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
    localVideoRef.current
      ?.switchCamera()
      .then(() => setZoomFactor(1.0))
      .catch(() => {})
  }, [])

  const toggleTorch = useCallback(() => {
    const next = !isTorchOn
    localVideoRef.current
      ?.setTorch(next)
      .then(() => setIsTorchOn(next))
      .catch(() => setStatusNote('Torch is available on the rear camera.'))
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
      .then(() => setStatusNote('Entered Picture-in-Picture.'))
      .catch((err) => setStatusNote(`PiP: ${err instanceof Error ? err.message : String(err)}`))
  }, [])

  const takeSnapshot = useCallback(() => {
    remoteViewRef.current
      ?.captureFrameToFile()
      .then((path) => setSnapshotInfo(`Saved ${path.split('/').pop() ?? path}`))
      .catch((err) => setSnapshotInfo(`Snapshot error: ${err instanceof Error ? err.message : String(err)}`))
  }, [])

  const primaryTrack = swapViews ? localVideoTrack : remoteVideoTrack
  const pipTrack = swapViews ? remoteVideoTrack : localVideoTrack
  const inRoom = roomState !== 'idle'
  const isConnected = peerSnapshot.connectionState === 'connected'

  const roomPillLabel = isConnected
    ? 'Connected'
    : roomState === 'waiting'
      ? 'Waiting'
      : roomState === 'joining'
        ? 'Connecting'
        : 'Ready'
  const roomPillDot = isConnected
    ? THEME.greenBright
    : roomState === 'waiting' || roomState === 'joining'
      ? THEME.nitro
      : THEME.inkMuted

  const e2eeLabel = usingWrongKey ? 'Key Mismatch' : e2eeEnabled ? `E2EE · E${keyEpoch}` : 'Plaintext'
  const e2eeDot = usingWrongKey ? THEME.red : e2eeEnabled ? THEME.greenBright : 0xf59e0bff

  const hudSubtitle =
    swapViews
      ? 'Local preview'
      : isConnected
        ? `${remoteDims ? `${remoteDims.width}×${remoteDims.height}` : 'Live'}${stats.currentRoundTripTimeMs !== undefined ? ` · ${stats.currentRoundTripTimeMs} ms` : ''}`
        : `Room "${roomName}"`

  return (
    <ScrollView layout={{ flex: 1 }} style={{ background: THEME.bg }} showsVerticalScrollIndicator={false}>
      <ScrollViewContent
        layout={{
          paddingTop: embedded ? 8 : insets.top + 12,
          paddingBottom: insets.bottom + 32 + keyboardInset,
          paddingHorizontal: 16,
          gap: 14,
        }}
      >
        {/* Minimal editorial header */}
        <View layout={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 12 }}>
          <View layout={{ flex: 1, gap: 2 }}>
            <Text fontSize={24} fontWeight="bold" color={THEME.ink} numberOfLines={1}>
              Live Room
            </Text>
            <Text fontSize={13} color={THEME.inkSecondary} numberOfLines={1}>
              {`${deviceLabel} · ${roomName}${role ? ` · ${role}` : ''}`}
            </Text>
          </View>
          <StatusPill label={roomPillLabel} dotColor={roomPillDot} />
        </View>

        {/* Crisp dark video canvas contrasting cleanly against bone paper */}
        <View
          style={{ background: THEME.stageBg, cornerRadius: 24 }}
          layout={{ height: 420, width: '100%', overflow: 'hidden', position: 'relative' }}
          gestureRecognizers={stageTapGestures}
        >
          <RTCVideoView
            ref={remoteViewRef}
            track={primaryTrack}
            mirror={swapViews}
            objectFit={fit}
            enablePiP={true}
            onFirstFrameRendered={() => {
              if (joinedAtRef.current > 0) {
                setFirstFrameMs(Math.round(performance.now() - joinedAtRef.current))
              }
            }}
            onVideoSizeChanged={setRemoteDims}
            layout={{ position: 'absolute', top: 0, left: 0, right: 0, bottom: 0 }}
          />

          {/* Quiet, clean empty / waiting state */}
          {primaryTrack === undefined ? (
            <View
              layout={{
                position: 'absolute',
                top: 0,
                left: 0,
                right: 0,
                bottom: 0,
                alignItems: 'center',
                justifyContent: 'center',
                paddingHorizontal: 32,
                paddingBottom: pipTrack !== undefined ? 156 : 56,
                gap: 8,
              }}
            >
              <View
                style={{ background: 0x2c2420ff, cornerRadius: 28 }}
                layout={{ width: 56, height: 56, alignItems: 'center', justifyContent: 'center', marginBottom: 4 }}
              >
                <Image
                  image={roomState === 'waiting' ? callIcon : videocamIcon}
                  resizeMode="contain"
                  style={{ tintColor: THEME.white }}
                  layout={{ width: 24, height: 24 }}
                />
              </View>
              <Text fontSize={18} fontWeight="semibold" color={THEME.white}>
                {roomState === 'waiting' ? 'Waiting for second phone' : 'Ready to connect'}
              </Text>
              <Text fontSize={13} color={0xb8b0a8ff}>
                {roomState === 'waiting'
                  ? `Join room "${roomName}" on your other device.`
                  : 'Upstream Chromium WebRTC · Nitro v1'}
              </Text>
            </View>
          ) : null}

          {/* Minimal top HUD */}
          <View
            layout={{
              position: 'absolute',
              top: 12,
              left: 12,
              right: 12,
              flexDirection: 'row',
              justifyContent: 'space-between',
              alignItems: 'center',
              gap: 8,
            }}
          >
            <View
              style={{ background: THEME.scrim, cornerRadius: 12 }}
              layout={{ paddingHorizontal: 10, paddingVertical: 6 }}
            >
              <Text fontSize={12} fontWeight="semibold" color={THEME.white} numberOfLines={1}>
                {swapViews ? deviceLabel : roomState === 'idle' ? 'Live Room' : remoteName}
              </Text>
              <Text fontSize={11} color={0xd6d0c8ff} numberOfLines={1}>
                {hudSubtitle}
              </Text>
            </View>

            <StatusPill
              label={e2eeLabel}
              dotColor={e2eeDot}
              textColor={THEME.white}
              bgColor={THEME.scrim}
            />
          </View>

          {/* Floating rounded local PiP */}
          {pipTrack !== undefined ? (
            <View
              style={{ background: 0xffffff33, cornerRadius: 16 }}
              layout={{
                position: 'absolute',
                bottom: 84,
                right: 12,
                width: 96,
                height: 136,
                padding: 1.5,
              }}
              gestureRecognizers={pipTapGestures}
            >
              <View
                style={{ background: 0x0f0c0aff, cornerRadius: 14.5 }}
                layout={{ flex: 1, overflow: 'hidden', position: 'relative' }}
              >
                <RTCVideoView
                  track={pipTrack}
                  mirror={!swapViews}
                  objectFit="cover"
                  layout={{ flex: 1 }}
                />
                {!isCamOn && !swapViews ? (
                  <View
                    style={{ background: 0x1a120ee0 }}
                    layout={{
                      position: 'absolute',
                      top: 0,
                      left: 0,
                      right: 0,
                      bottom: 0,
                      alignItems: 'center',
                      justifyContent: 'center',
                    }}
                  >
                    <Text fontSize={11} color={0xb8b0a8ff}>
                      Cam Off
                    </Text>
                  </View>
                ) : null}
                <View
                  style={{ background: THEME.scrim, cornerRadius: 6 }}
                  layout={{ position: 'absolute', bottom: 6, left: 6, paddingHorizontal: 6, paddingVertical: 2 }}
                >
                  <Text fontSize={10} fontWeight="semibold" color={THEME.white}>
                    {swapViews ? 'Peer' : 'You'}
                  </Text>
                </View>
              </View>
            </View>
          ) : null}

          {/* Floating bottom call dock */}
          <View
            layout={{
              position: 'absolute',
              bottom: 14,
              left: 14,
              right: 14,
              flexDirection: 'row',
              justifyContent: 'center',
              alignItems: 'center',
              gap: 12,
            }}
          >
            {inRoom ? (
              <>
                <RoundCallButton
                  icon={isMicOn ? micIcon : micOffIcon}
                  variant={isMicOn ? 'glass' : 'activeLight'}
                  onPress={toggleMic}
                />
                <RoundCallButton
                  icon={isCamOn ? videocamIcon : videocamOffIcon}
                  variant={isCamOn ? 'glass' : 'activeLight'}
                  onPress={toggleCam}
                />
                <RoundCallButton icon={flipCameraIcon} variant="glass" onPress={flipCamera} />
                <RoundCallButton
                  icon={e2eeEnabled ? lockIcon : lockOpenIcon}
                  variant={usingWrongKey ? 'red' : e2eeEnabled ? 'green' : 'amber'}
                  onPress={toggleE2ee}
                />
                <RoundCallButton icon={callEndIcon} variant="red" onPress={leaveRoom} />
              </>
            ) : (
              <>
                <RoundCallButton
                  icon={e2eeEnabled ? lockIcon : lockOpenIcon}
                  variant={e2eeEnabled ? 'green' : 'amber'}
                  onPress={toggleE2ee}
                />
                <ActionButton
                  label="Join Live Room"
                  tone="primary"
                  icon={callIcon}
                  onPress={() => void joinRoom()}
                />
              </>
            )}
          </View>
        </View>

        {/* Quiet status line */}
        <Text fontSize={12} color={THEME.inkSecondary} numberOfLines={2}>
          {statusNote}
        </Text>

        {/* Clean 4-tab focused drawer */}
        <SegmentedControl items={PANEL_TABS} value={panelTab} onChange={setPanelTab} />

        {/* 1. Filters */}
        {panelTab === 'filters' ? (
          <Card title="Video Filters" trailing={gpuEngineLabel}>
            <Text fontSize={13} color={THEME.inkSecondary}>
              Pre-encode GPU pipeline. Remote devices receive the processed stream at full frame rate.
            </Text>
            <View layout={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
              {VIDEO_FILTERS.map((f) => (
                <Chip
                  key={f.key}
                  label={f.label}
                  selected={activeFilter === f.key}
                  onPress={() => applyFilter(f.key)}
                />
              ))}
            </View>
          </Card>
        ) : null}

        {/* 2. E2EE */}
        {panelTab === 'e2ee' ? (
          <View layout={{ gap: 14 }}>
            <Card
              title="End-to-End Encryption"
              trailing={`C++20 SFrame · Epoch ${keyEpoch}`}
            >
              <View layout={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                <StatusPill
                  label={dcReady ? 'DataChannel Open' : 'DataChannel Waiting'}
                  dotColor={dcReady ? THEME.greenBright : THEME.inkMuted}
                />
                <StatusPill label={`Peer: ${remoteE2eeBanner}`} />
              </View>

              <View layout={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                <ActionButton
                  compact
                  label={e2eeEnabled ? 'E2EE: On' : 'E2EE: Off'}
                  tone={e2eeEnabled ? 'success' : 'warning'}
                  onPress={toggleE2ee}
                />
                <ActionButton
                  compact
                  label={`Ratchet → E${keyEpoch + 1}`}
                  tone="dark"
                  onPress={ratchetLocalKey}
                />
                <ActionButton
                  compact
                  label={usingWrongKey ? 'Restore Key' : 'Wrong Key'}
                  tone={usingWrongKey ? 'danger' : 'neutral'}
                  onPress={toggleWrongKey}
                />
              </View>

              <View layout={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                <View
                  style={{ background: THEME.border, cornerRadius: 12 }}
                  layout={{ flex: 1, padding: 1 }}
                >
                  <View
                    style={{ background: THEME.surfaceSubtle, cornerRadius: 11 }}
                    layout={{ paddingHorizontal: 12, paddingVertical: 8 }}
                  >
                    <TextInput
                      ref={messageInputRef}
                      placeholder="Send a message..."
                      onTextChanged={(ev) => setDraftMessage(ev.text)}
                      layout={{ height: 22 }}
                    />
                  </View>
                </View>
                <ActionButton compact label="Send" tone="primary" onPress={() => sendMessage()} />
                {keyboardInset > 0 ? (
                  <ActionButton
                    compact
                    label="Done"
                    tone="neutral"
                    onPress={() => void Keyboard.dismiss({ animated: true }).catch(() => {})}
                  />
                ) : null}
              </View>

              <View layout={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                <Chip label="Ping" onPress={() => sendMessage('')} />
                <Chip label="Hello" onPress={() => sendMessage(`Hello from ${deviceLabel}!`)} />
                <Chip label="Verify" onPress={() => sendMessage(`SFrame verify @ E${keyEpoch}`)} />
              </View>
            </Card>

            <View layout={{ gap: 10 }}>
              <View layout={{ flexDirection: 'row', gap: 10 }}>
                <StatCell label="Encrypted" value={`${cryptorStats?.encryptedFrames ?? 0}`} />
                <StatCell label="Decrypted" value={`${cryptorStats?.decryptedFrames ?? 0}`} valueColor={THEME.green} />
              </View>
              <View layout={{ flexDirection: 'row', gap: 10 }}>
                <StatCell
                  label="Auth Failures"
                  value={`${cryptorStats?.decryptionFailures ?? 0}`}
                  valueColor={(cryptorStats?.decryptionFailures ?? 0) > 0 ? THEME.red : THEME.ink}
                />
                <StatCell label="Auto-Ratchets" value={`${cryptorStats?.keyRatchets ?? 0}`} valueColor={THEME.nitro} />
              </View>
            </View>

            <Card title="Wire Inspector" trailing={`${chatLog.length} recent`}>
              {chatLog.length === 0 ? (
                <Text fontSize={13} color={THEME.inkSecondary}>
                  Send a message to inspect plaintext vs AES-256-GCM wire bytes live.
                </Text>
              ) : (
                <View layout={{ gap: 12 }}>
                  {chatLog.map((item, idx) => (
                    <View key={item.id} layout={{ gap: 4 }}>
                      {idx > 0 ? <Hairline /> : null}
                      <View
                        layout={{
                          flexDirection: 'row',
                          justifyContent: 'space-between',
                          alignItems: 'center',
                          paddingTop: idx > 0 ? 8 : 0,
                        }}
                      >
                        <Text fontSize={12} fontWeight="semibold" color={item.statusColor}>
                          {item.statusLabel}
                        </Text>
                        <Text fontSize={12} color={THEME.inkMuted}>
                          {`${item.wireBytes} B`}
                        </Text>
                      </View>
                      <Text fontSize={14} fontWeight="medium" color={THEME.ink}>
                        {item.text}
                      </Text>
                      <View
                        style={{ background: THEME.surfaceSubtle, cornerRadius: 8 }}
                        layout={{ paddingHorizontal: 10, paddingVertical: 6 }}
                      >
                        <Text fontSize={11} color={THEME.inkSecondary}>
                          {`Wire: ${item.wireHexPreview}`}
                        </Text>
                      </View>
                    </View>
                  ))}
                </View>
              )}
            </Card>
          </View>
        ) : null}

        {/* 3. Controls */}
        {panelTab === 'controls' ? (
          <View layout={{ gap: 14 }}>
            <Card title="Audio & DSP">
              <AudioLevelMeter level={micLevel.level} active={isMicOn && localAudioTrack !== undefined} />
              <View layout={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                {AUDIO_FILTERS.map((af) => (
                  <Chip
                    key={af.key}
                    label={af.label}
                    selected={activeAudioFilter === af.key}
                    onPress={() => applyAudioFilter(af.key)}
                  />
                ))}
              </View>
            </Card>

            <Card title="Camera & View">
              <View layout={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                {ZOOM_PRESETS.map((z) => (
                  <Chip
                    key={z}
                    label={`${z.toFixed(1)}×`}
                    selected={zoomFactor === z}
                    onPress={() => applyZoom(z)}
                  />
                ))}
              </View>
              <View layout={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                <ActionButton compact label={isSpeaker ? 'Speaker' : 'Earpiece'} onPress={toggleSpeaker} />
                <ActionButton compact label={isTorchOn ? 'Torch: On' : 'Torch'} onPress={toggleTorch} />
                <ActionButton
                  compact
                  label={`Fit: ${fit}`}
                  onPress={() => setFit((f) => (f === 'cover' ? 'contain' : 'cover'))}
                />
                <ActionButton compact label="PiP" onPress={triggerPiP} />
                <ActionButton compact label="Snapshot" onPress={takeSnapshot} />
              </View>
              {snapshotInfo !== undefined ? (
                <Text fontSize={12} color={THEME.inkSecondary}>
                  {snapshotInfo}
                </Text>
              ) : null}
            </Card>

            <Card title="Room & Signaling">
              <View layout={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                {ROOMS.map((r) => (
                  <Chip
                    key={r}
                    label={r}
                    selected={roomName === r}
                    onPress={() => {
                      if (!inRoom) setRoomName(r)
                    }}
                  />
                ))}
                <Chip
                  label={useUsbTunnel ? 'USB 127.0.0.1' : 'LAN .100.38'}
                  selected={useUsbTunnel}
                  onPress={() => setUseUsbTunnel((v) => !v)}
                />
              </View>
            </Card>
          </View>
        ) : null}

        {/* 4. Stats */}
        {panelTab === 'stats' ? (
          <View layout={{ gap: 12 }}>
            <View layout={{ flexDirection: 'row', gap: 10 }}>
              <StatCell
                label="Round-Trip Time"
                value={stats.currentRoundTripTimeMs !== undefined ? `${stats.currentRoundTripTimeMs} ms` : '--'}
                valueColor={THEME.green}
              />
              <StatCell
                label="First Frame"
                value={firstFrameMs !== undefined ? `${firstFrameMs} ms` : '--'}
              />
            </View>
            <View layout={{ flexDirection: 'row', gap: 10 }}>
              <StatCell label="Sent" value={`${(stats.bytesSent / 1024).toFixed(0)} KB`} />
              <StatCell label="Received" value={`${(stats.bytesReceived / 1024).toFixed(0)} KB`} />
            </View>
            <Card title="Connection Details" padding={0}>
              <ListRow title="ICE State" value={peerSnapshot.iceConnectionState} showDivider />
              <ListRow title="Signaling" value={peerSnapshot.signalingState} showDivider />
              <ListRow title="Packets Lost" value={`${stats.packetsLost}`} />
            </Card>
          </View>
        ) : null}
      </ScrollViewContent>
    </ScrollView>
  )
}
