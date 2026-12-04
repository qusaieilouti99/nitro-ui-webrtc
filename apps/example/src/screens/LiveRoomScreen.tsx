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
  MetricTile,
  ScreenHeader,
  SectionCard,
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

const FILTERS: readonly VideoFilterType[] = [
  'none',
  'blur',
  'noir',
  'sepia',
  'pixelate',
  'vivid',
  'invert',
]

const AUDIO_FILTERS: readonly AudioFilterType[] = [
  'none',
  'noise-gate',
  'high-pass',
  'voice-clarity',
  'gain-boost',
  'robot',
]

interface ChatLogItem {
  id: number
  direction: 'tx' | 'rx'
  badge: string
  badgeColor: number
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
  const gpuEngineLabel = Platform.OS === 'ios' ? 'Metal CoreImage' : 'OpenGL ES 2.0 GPU'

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
            badge: 'RX AES-256-GCM VERIFIED',
            badgeColor: THEME.green,
            text: evt.text ?? '',
            wireHexPreview: evt.wireHexPreview,
            wireBytes: evt.wireBytes,
          })
        } else if (!evt.wireEncrypted) {
          appendChatLog({
            direction: 'rx',
            badge: 'RX PLAINTEXT (UNENCRYPTED)',
            badgeColor: THEME.amber,
            text: evt.text ?? '',
            wireHexPreview: evt.wireHexPreview,
            wireBytes: evt.wireBytes,
          })
        } else {
          appendChatLog({
            direction: 'rx',
            badge: 'RX LOCKED / AUTH FAILED',
            badgeColor: THEME.red,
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
        badge: res.encrypted ? 'TX AES-256-GCM' : 'TX PLAINTEXT',
        badgeColor: res.encrypted ? THEME.cyan : THEME.amber,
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

  const stateBadgeColor =
    peerSnapshot.connectionState === 'connected'
      ? THEME.green
      : roomState === 'waiting' || roomState === 'joining'
        ? THEME.amber
        : THEME.textMuted

  const e2eeShieldColor = usingWrongKey
    ? THEME.red
    : e2eeEnabled
      ? THEME.green
      : THEME.amber
  const e2eeShieldLabel = usingWrongKey
    ? 'WRONG KEY'
    : e2eeEnabled
      ? `E2EE E${keyEpoch}`
      : 'PLAINTEXT'

  return (
    <ScrollView layout={{ flex: 1 }} style={{ background: THEME.bg }}>
      <ScrollViewContent
        layout={{
          paddingTop: embedded ? 6 : insets.top + 12,
          paddingBottom: insets.bottom + 36 + keyboardInset,
          paddingHorizontal: 14,
          gap: 12,
        }}
      >
        <ScreenHeader
          title="Live Room"
          subtitle={`${deviceLabel} • room "${roomName}" • role: ${role}`}
          badge={peerSnapshot.connectionState.toUpperCase()}
          badgeColor={stateBadgeColor}
          rightSlot={
            <ActionButton
              compact
              label={useUsbTunnel ? 'USB :9090' : 'LAN .100.38'}
              tone="neutral"
              onPress={() => setUseUsbTunnel((v) => !v)}
            />
          }
        />

        <Text fontSize={12} color={THEME.textSecondary}>
          {statusLog}
        </Text>

        {/* Cinematic Remote + Swappable Floating PiP Video Stage */}
        <View
          style={{ background: THEME.border, cornerRadius: 22 }}
          layout={{ padding: 1 }}
          gestureRecognizers={stageTapGestures}
        >
          <View
            style={{ background: 0x0e1018ff, cornerRadius: 21 }}
            layout={{ height: 370, width: '100%', overflow: 'hidden', position: 'relative' }}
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
                  paddingHorizontal: 28,
                  gap: 6,
                }}
              >
                <Text fontSize={16} color={THEME.textPrimary}>
                  {roomState === 'waiting'
                    ? 'Waiting for second phone…'
                    : 'Ready for Live WebRTC Call'}
                </Text>
                <Text fontSize={12} color={THEME.textMuted}>
                  {roomState === 'waiting'
                    ? `Open the app on your other device and join room "${roomName}".`
                    : 'Pure Chromium WebRTC • Hardware VideoToolbox / MediaCodec'}
                </Text>
              </View>
            ) : null}

            {/* Top Translucent HUD */}
            <View
              layout={{
                position: 'absolute',
                top: 10,
                left: 10,
                right: 10,
                flexDirection: 'row',
                justifyContent: 'space-between',
                alignItems: 'flex-start',
                gap: 8,
              }}
            >
              <View
                style={{ background: 0x090a0fcc, cornerRadius: 12 }}
                layout={{ paddingHorizontal: 10, paddingVertical: 6, gap: 2 }}
              >
                <Text fontSize={12} color={THEME.textPrimary}>
                  {`${swapViews ? deviceLabel : remoteName}${remoteDims && !swapViews ? ` • ${remoteDims.width}×${remoteDims.height}` : ''}`}
                </Text>
                <Text fontSize={10} color={THEME.textSecondary}>
                  {`Peer E2EE: ${remoteE2eeBanner} • Tap PiP to swap`}
                </Text>
              </View>

              <StatusPill
                label={e2eeShieldLabel}
                color={e2eeShieldColor}
                bgColor={0x090a0fdd}
              />
            </View>

            {/* Bottom-left active filter / zoom pill */}
            {activeFilter !== 'none' || zoomFactor > 1.0 ? (
              <View
                layout={{
                  position: 'absolute',
                  bottom: 12,
                  left: 12,
                  flexDirection: 'row',
                  gap: 6,
                }}
              >
                {activeFilter !== 'none' ? (
                  <StatusPill
                    label={`FILTER: ${activeFilter.toUpperCase()}`}
                    color={THEME.purple}
                    bgColor={0x090a0fdd}
                  />
                ) : null}
                {zoomFactor > 1.0 ? (
                  <StatusPill
                    label={`${zoomFactor.toFixed(1)}× ZOOM`}
                    color={THEME.cyan}
                    bgColor={0x090a0fdd}
                  />
                ) : null}
              </View>
            ) : null}

            {/* Swappable Floating PiP */}
            <View
              style={{ background: 0xffffff44, cornerRadius: 16 }}
              layout={{
                position: 'absolute',
                bottom: 12,
                right: 12,
                width: 112,
                height: 156,
                padding: 1.5,
              }}
              gestureRecognizers={pipTapGestures}
            >
              <View
                style={{ background: 0x0b0d14ff, cornerRadius: 14.5 }}
                layout={{ flex: 1, overflow: 'hidden', position: 'relative' }}
              >
                <RTCVideoView
                  track={pipTrack}
                  mirror={pipMirror}
                  objectFit="cover"
                  layout={{ flex: 1 }}
                />
                {!isCamOn && !swapViews ? (
                  <View
                    style={{ background: 0x090a0fcc }}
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
                    <Text fontSize={11} color={THEME.textSecondary}>
                      Cam Off
                    </Text>
                  </View>
                ) : null}
              </View>
            </View>
          </View>
        </View>

        {/* Primary Call Action Bar — Hero controls right below the video stage */}
        <View layout={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
          {roomState === 'idle' ? (
            <ActionButton label="Join Live Room" tone="primary" onPress={() => void joinRoom()} />
          ) : (
            <ActionButton label="Leave" tone="danger" onPress={leaveRoom} />
          )}
          <ActionButton
            compact
            label={e2eeEnabled ? 'E2EE: ON' : 'E2EE: OFF'}
            tone={e2eeEnabled ? 'success' : 'warning'}
            onPress={toggleE2ee}
          />
          <ActionButton compact label="Flip" onPress={flipCamera} />
          <ActionButton
            compact
            label={isMicOn ? 'Mic' : 'Muted'}
            tone={isMicOn ? 'neutral' : 'danger'}
            onPress={toggleMic}
          />
          <ActionButton
            compact
            label={isCamOn ? 'Cam' : 'Cam Off'}
            tone={isCamOn ? 'neutral' : 'danger'}
            onPress={toggleCam}
          />
        </View>

        {/* Pre-Encode GPU Video Filters */}
        <SectionCard
          title="Pre-Encode Video Processors"
          subtitle="Runs off the UI thread before Chromium encodes — remote phone sees filters live"
          rightBadge={gpuEngineLabel}
          rightBadgeColor={THEME.purple}
        >
          <View layout={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
            {FILTERS.map((f) => (
              <ActionButton
                key={f}
                compact
                label={f.toUpperCase()}
                tone={activeFilter === f ? 'primary' : 'neutral'}
                onPress={() => applyFilter(f)}
              />
            ))}
          </View>
        </SectionCard>

        {/* Live E2EE Section */}
        <SectionCard
          title="Live E2EE Channel"
          subtitle="Shared C++20 SFrame + AES-256-GCM + HKDF-SHA256 key ratcheting"
          rightBadge={dcReady ? 'SCTP OPEN' : 'WAITING'}
          rightBadgeColor={dcReady ? THEME.green : THEME.amber}
        >
          <View layout={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
            <ActionButton
              compact
              label={e2eeEnabled ? 'E2EE: ON' : 'E2EE: OFF'}
              tone={e2eeEnabled ? 'success' : 'warning'}
              onPress={toggleE2ee}
            />
            <ActionButton
              compact
              label={`Ratchet (+1 → E${keyEpoch + 1})`}
              tone="primary"
              onPress={ratchetLocalKey}
            />
            <ActionButton
              compact
              label={usingWrongKey ? 'Restore Key' : 'Wrong Key Test'}
              tone={usingWrongKey ? 'danger' : 'neutral'}
              onPress={toggleWrongKey}
            />
          </View>

          {/* Custom message input + Send + Keyboard Dismiss ("Done") */}
          <View layout={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
            <View
              style={{ background: THEME.cardAlt, cornerRadius: 12 }}
              layout={{ flex: 1, paddingHorizontal: 12, paddingVertical: 8 }}
            >
              <TextInput
                ref={messageInputRef}
                placeholder="Type an encrypted message…"
                onTextChanged={(ev) => setDraftMessage(ev.text)}
                layout={{ height: 24 }}
              />
            </View>
            <ActionButton compact label="Send" tone="primary" onPress={() => sendMessage()} />
            {keyboardInset > 0 ? (
              <ActionButton
                compact
                label="Done"
                tone="neutral"
                onPress={() => {
                  Keyboard.dismiss({ animated: true }).catch(() => {})
                }}
              />
            ) : null}
          </View>

          <View layout={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
            <ActionButton compact label="Quick Ping" onPress={() => sendMessage('')} />
            <ActionButton
              compact
              label="Hello NitroUI!"
              onPress={() => sendMessage(`Hello from ${deviceLabel}!`)}
            />
            <ActionButton
              compact
              label="Verify Cipher"
              onPress={() => sendMessage(`SFrame AES-256-GCM verify @ E${keyEpoch}`)}
            />
          </View>

          {/* Live C++20 Crypto KPIs */}
          <View layout={{ flexDirection: 'row', gap: 8 }}>
            <MetricTile
              label="ENCRYPTED"
              value={`${cryptorStats?.encryptedFrames ?? 0}`}
              accent={THEME.cyan}
            />
            <MetricTile
              label="DECRYPTED"
              value={`${cryptorStats?.decryptedFrames ?? 0}`}
              accent={THEME.green}
            />
            <MetricTile
              label="AUTH FAILS"
              value={`${cryptorStats?.decryptionFailures ?? 0}`}
              accent={(cryptorStats?.decryptionFailures ?? 0) > 0 ? THEME.red : THEME.textSecondary}
            />
            <MetricTile
              label="RATCHETS"
              value={`${cryptorStats?.keyRatchets ?? 0}`}
              accent={THEME.purple}
            />
          </View>

          {chatLog.length === 0 ? (
            <Text fontSize={12} color={THEME.textMuted}>
              Send a message to compare AES-256-GCM wire ciphertext vs plaintext live across phones.
            </Text>
          ) : (
            <View layout={{ gap: 6 }}>
              {chatLog.map((item) => (
                <View
                  key={item.id}
                  style={{ background: THEME.cardAlt, cornerRadius: 12 }}
                  layout={{ padding: 10, gap: 3 }}
                >
                  <View layout={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
                    <Text fontSize={11} color={item.badgeColor}>
                      {item.badge}
                    </Text>
                    <Text fontSize={10} color={THEME.textMuted}>
                      {`${item.wireBytes} B`}
                    </Text>
                  </View>
                  <Text fontSize={13} color={THEME.textPrimary}>
                    {item.text}
                  </Text>
                  <Text fontSize={10} color={THEME.textMuted}>
                    {`Wire: ${item.wireHexPreview}`}
                  </Text>
                </View>
              ))}
            </View>
          )}
        </SectionCard>

        {/* Secondary Hardware Controls + Live Mic Level */}
        <SectionCard
          title="Camera, Audio & Room"
          subtitle="Speaker/earpiece, torch, zoom, native PiP, PNG snapshots & rooms"
          rightBadge={isSpeaker ? 'SPEAKER' : 'EARPIECE'}
          rightBadgeColor={THEME.cyan}
        >
          <AudioLevelMeter level={micLevel.level} active={isMicOn && localAudioTrack !== undefined} />

          {/* Pluggable Native Audio DSP Filters */}
          <View layout={{ gap: 6 }}>
            <Text fontSize={11} color={THEME.textMuted}>
              Audio DSP (off UI thread):
            </Text>
            <View layout={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
              {AUDIO_FILTERS.map((af) => (
                <ActionButton
                  key={af}
                  compact
                  label={af.toUpperCase()}
                  tone={activeAudioFilter === af ? 'primary' : 'neutral'}
                  onPress={() => applyAudioFilter(af)}
                />
              ))}
            </View>
          </View>

          <View layout={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
            <ActionButton compact label={isSpeaker ? 'Speaker' : 'Earpiece'} onPress={toggleSpeaker} />
            <ActionButton
              compact
              label={isTorchOn ? 'Torch: ON' : 'Torch'}
              tone={isTorchOn ? 'warning' : 'neutral'}
              onPress={toggleTorch}
            />
            <ActionButton
              compact
              label={`Fit: ${fit}`}
              onPress={() => setFit((f) => (f === 'cover' ? 'contain' : 'cover'))}
            />
            <ActionButton compact label="PiP" onPress={triggerPiP} />
            <ActionButton compact label="Snapshot" onPress={takeSnapshot} />
          </View>

          {/* Zoom + Room Presets */}
          <View layout={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 6 }}>
            <View layout={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
              <Text fontSize={11} color={THEME.textMuted}>
                Zoom:
              </Text>
              {ZOOM_PRESETS.map((z) => (
                <ActionButton
                  key={z}
                  compact
                  label={`${z.toFixed(1)}×`}
                  tone={zoomFactor === z ? 'primary' : 'neutral'}
                  onPress={() => applyZoom(z)}
                />
              ))}
            </View>
            {roomState === 'idle' ? (
              <View layout={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                <Text fontSize={11} color={THEME.textMuted}>
                  Room:
                </Text>
                {ROOMS.map((r) => (
                  <ActionButton
                    key={r}
                    compact
                    label={r}
                    tone={roomName === r ? 'primary' : 'neutral'}
                    onPress={() => setRoomName(r)}
                  />
                ))}
              </View>
            ) : null}
          </View>

          {snapshotInfo !== undefined ? (
            <Text fontSize={11} color={THEME.cyan}>
              {snapshotInfo}
            </Text>
          ) : null}
        </SectionCard>

        {/* Live WebRTC Telemetry KPIs */}
        <SectionCard
          title="WebRTC Telemetry"
          subtitle={`ICE: ${peerSnapshot.iceConnectionState} • Signaling: ${peerSnapshot.signalingState} • Lost: ${stats.packetsLost}`}
        >
          <View layout={{ flexDirection: 'row', gap: 8 }}>
            <MetricTile
              label="RTT"
              value={stats.currentRoundTripTimeMs !== undefined ? `${stats.currentRoundTripTimeMs} ms` : '—'}
              accent={THEME.green}
            />
            <MetricTile
              label="1ST FRAME"
              value={firstFrameMs !== undefined ? `${firstFrameMs} ms` : '—'}
              accent={THEME.cyan}
            />
            <MetricTile
              label="SENT"
              value={`${Math.round(stats.bytesSent / 1024)} KB`}
            />
            <MetricTile
              label="RECV"
              value={`${Math.round(stats.bytesReceived / 1024)} KB`}
            />
          </View>
        </SectionCard>
      </ScrollViewContent>
    </ScrollView>
  )
}
