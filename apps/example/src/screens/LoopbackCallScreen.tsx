import { useCallback, useEffect, useRef, useState } from 'react'
import { ScrollView, ScrollViewContent, Text, View, useSafeAreaInsets } from 'nitro-ui-renderer'
import {
  AudioSession,
  PeerConnection,
  RTCVideoView,
  useAudioLevel,
  useConnectionStats,
  usePeerConnectionState,
  useUserMedia,
  type VideoDimensions,
  type VideoFit,
  type VideoTrack,
} from 'nitro-ui-webrtc'
import { VideoProcessor, type VideoFilterType } from 'nitro-ui-webrtc-processors'
import { ActionButton } from '../components/ActionButton'
import {
  AudioLevelMeter,
  Card,
  Chip,
  StatCell,
  StatusPill,
  THEME,
} from '../components/DesignSystem'

const LOOPBACK_FILTERS: readonly { key: VideoFilterType; label: string }[] = [
  { key: 'none', label: 'Original' },
  { key: 'blur', label: 'Blur' },
  { key: 'noir', label: 'Noir' },
  { key: 'sepia', label: 'Sepia' },
  { key: 'pixelate', label: 'Pixelate' },
  { key: 'vivid', label: 'Vivid' },
  { key: 'invert', label: 'Invert' },
]

export function LoopbackCallScreen({ embedded = false }: { embedded?: boolean }) {
  const insets = useSafeAreaInsets()
  const {
    audioTrack,
    videoTrack,
    isLoading,
    error,
    isAudioEnabled,
    isVideoEnabled,
    start,
    stop,
    toggleAudio,
    toggleVideo,
    switchCamera,
  } = useUserMedia({
    constraints: {
      enableVideo: true,
      enableAudio: true,
      video: { facing: 'front', width: 1280, height: 720, fps: 30 },
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
    },
    autoStart: false,
  })

  const [callerPc, setCallerPc] = useState<PeerConnection | undefined>(undefined)
  const calleePcRef = useRef<PeerConnection | undefined>(undefined)
  const [remoteVideoTrack, setRemoteVideoTrack] = useState<VideoTrack | undefined>(undefined)
  const [mirror, setMirror] = useState(true)
  const [fit, setFit] = useState<VideoFit>('cover')
  const [activeFilter, setActiveFilter] = useState<VideoFilterType>('none')
  const [firstFrameMs, setFirstFrameMs] = useState<number | undefined>(undefined)
  const [remoteDims, setRemoteDims] = useState<VideoDimensions | undefined>(undefined)
  const [statusNote, setStatusNote] = useState<string>(
    'Start media, then start a local encode -> SRTP -> decode loopback.'
  )
  const callStartedAtRef = useRef<number>(0)

  const peerSnapshot = usePeerConnectionState(callerPc)
  const stats = useConnectionStats(callerPc, 1000)
  const micLevel = useAudioLevel(audioTrack)

  const hangup = useCallback(() => {
    if (callerPc !== undefined) {
      callerPc.close()
      setCallerPc(undefined)
    }
    if (calleePcRef.current !== undefined) {
      calleePcRef.current.close()
      calleePcRef.current = undefined
    }
    setRemoteVideoTrack(undefined)
    setFirstFrameMs(undefined)
    setRemoteDims(undefined)
    setStatusNote('Loopback ended.')
  }, [callerPc])

  useEffect(() => {
    return () => {
      if (calleePcRef.current !== undefined) calleePcRef.current.close()
    }
  }, [])

  const applyFilter = useCallback(
    (filter: VideoFilterType) => {
      setActiveFilter(filter)
      if (videoTrack === undefined) return
      if (filter === 'none') VideoProcessor.clearFilter(videoTrack.id)
      else VideoProcessor.setFilter(videoTrack.id, filter, 0.85)
    },
    [videoTrack]
  )

  const startLoopbackCall = useCallback(async () => {
    hangup()
    setStatusNote('Negotiating Caller <-> Callee PeerConnections...')
    callStartedAtRef.current = performance.now()

    try {
      await AudioSession.configure({ mode: 'video-chat', defaultToSpeaker: true, allowBluetooth: true })
      await AudioSession.setActive(true)

      const caller = new PeerConnection({ iceServers: [{ urls: ['stun:stun.l.google.com:19302'] }] })
      const callee = new PeerConnection({ iceServers: [{ urls: ['stun:stun.l.google.com:19302'] }] })
      calleePcRef.current = callee
      setCallerPc(caller)

      caller.addOnIceCandidateListener((c) => {
        if (c !== undefined) callee.addIceCandidate(c).catch(() => {})
      })
      callee.addOnIceCandidateListener((c) => {
        if (c !== undefined) caller.addIceCandidate(c).catch(() => {})
      })
      callee.addOnTrackListener((event) => {
        if (event.track.kind === 'video') setRemoteVideoTrack(event.track as VideoTrack)
      })

      if (videoTrack !== undefined) caller.addTrack(videoTrack, ['local-stream'])
      if (audioTrack !== undefined) caller.addTrack(audioTrack, ['local-stream'])

      const offer = await caller.createOffer({ offerToReceiveAudio: true, offerToReceiveVideo: true })
      await caller.setLocalDescription(offer)
      await callee.setRemoteDescription(offer)
      const answer = await callee.createAnswer()
      await callee.setLocalDescription(answer)
      await caller.setRemoteDescription(answer)

      setStatusNote('Loopback active.')
    } catch (err) {
      setStatusNote(`Error: ${err instanceof Error ? err.message : String(err)}`)
    }
  }, [audioTrack, videoTrack, hangup])

  return (
    <ScrollView layout={{ flex: 1 }} style={{ background: THEME.bg }} showsVerticalScrollIndicator={false}>
      <ScrollViewContent
        layout={{
          paddingTop: embedded ? 8 : insets.top + 12,
          paddingBottom: insets.bottom + 32,
          paddingHorizontal: 16,
          gap: 14,
        }}
      >
        <View layout={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 12 }}>
          <View layout={{ flex: 1, gap: 2 }}>
            <Text fontSize={24} fontWeight="bold" color={THEME.ink}>
              Loopback
            </Text>
            <Text fontSize={13} color={THEME.inkSecondary}>
              Single-device encode and decode test
            </Text>
          </View>
          <StatusPill
            label={peerSnapshot.connectionState === 'connected' ? 'Connected' : 'Idle'}
            dotColor={peerSnapshot.connectionState === 'connected' ? THEME.greenBright : THEME.inkMuted}
          />
        </View>

        {error !== undefined ? (
          <View style={{ background: THEME.redSoft, cornerRadius: 12 }} layout={{ padding: 12 }}>
            <Text fontSize={13} color={THEME.red}>
              {error.message}
            </Text>
          </View>
        ) : null}

        {/* Side-by-side Local & Decoded video frames */}
        <View layout={{ flexDirection: 'row', gap: 10 }}>
          <View
            style={{ background: THEME.stageBg, cornerRadius: 18 }}
            layout={{ flex: 1, height: 220, overflow: 'hidden', position: 'relative' }}
          >
            <RTCVideoView track={videoTrack} mirror={mirror} objectFit={fit} layout={{ flex: 1 }} />
            <View
              style={{ background: THEME.scrim, cornerRadius: 8 }}
              layout={{ position: 'absolute', top: 8, left: 8, paddingHorizontal: 8, paddingVertical: 4 }}
            >
              <Text fontSize={11} fontWeight="semibold" color={THEME.white}>
                Local
              </Text>
            </View>
          </View>

          <View
            style={{ background: THEME.stageBg, cornerRadius: 18 }}
            layout={{ flex: 1, height: 220, overflow: 'hidden', position: 'relative' }}
          >
            <RTCVideoView
              track={remoteVideoTrack}
              mirror={false}
              objectFit={fit}
              enablePiP={true}
              onFirstFrameRendered={() => {
                if (callStartedAtRef.current > 0) {
                  setFirstFrameMs(Math.round(performance.now() - callStartedAtRef.current))
                }
              }}
              onVideoSizeChanged={setRemoteDims}
              layout={{ flex: 1 }}
            />
            <View
              style={{ background: THEME.scrim, cornerRadius: 8 }}
              layout={{ position: 'absolute', top: 8, left: 8, paddingHorizontal: 8, paddingVertical: 4 }}
            >
              <Text fontSize={11} fontWeight="semibold" color={THEME.white}>
                {remoteDims ? `${remoteDims.width}×${remoteDims.height}` : 'Decoded'}
              </Text>
            </View>
          </View>
        </View>

        <Text fontSize={12} color={THEME.inkSecondary}>
          {statusNote}
        </Text>

        <View layout={{ flexDirection: 'row', gap: 10 }}>
          <ActionButton
            fill
            label={isLoading ? 'Starting...' : videoTrack ? 'Stop Media' : 'Start Media'}
            tone={videoTrack ? 'neutral' : 'dark'}
            onPress={() => {
              if (videoTrack !== undefined) {
                VideoProcessor.clearFilter(videoTrack.id)
                setActiveFilter('none')
                stop()
              } else {
                start().catch(() => {})
              }
            }}
          />
          <ActionButton
            fill
            label={callerPc ? 'End Loopback' : 'Start Loopback'}
            tone={callerPc ? 'danger' : 'primary'}
            onPress={() => {
              if (callerPc !== undefined) hangup()
              else startLoopbackCall().catch(() => {})
            }}
          />
        </View>

        <Card title="Controls">
          <AudioLevelMeter level={micLevel.level} active={isAudioEnabled && audioTrack !== undefined} />
          <View layout={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
            <ActionButton compact label="Flip Cam" onPress={() => void switchCamera().catch(() => {})} />
            <ActionButton compact label={isAudioEnabled ? 'Mic: On' : 'Mic: Off'} onPress={toggleAudio} />
            <ActionButton compact label={isVideoEnabled ? 'Cam: On' : 'Cam: Off'} onPress={toggleVideo} />
            <ActionButton compact label={`Mirror: ${mirror ? 'On' : 'Off'}`} onPress={() => setMirror((m) => !m)} />
            <ActionButton
              compact
              label={`Fit: ${fit}`}
              onPress={() => setFit((f) => (f === 'cover' ? 'contain' : 'cover'))}
            />
          </View>
        </Card>

        <Card title="Video Filters">
          <View layout={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
            {LOOPBACK_FILTERS.map((f) => (
              <Chip
                key={f.key}
                label={f.label}
                selected={activeFilter === f.key}
                onPress={() => applyFilter(f.key)}
              />
            ))}
          </View>
        </Card>

        <View layout={{ flexDirection: 'row', gap: 10 }}>
          <StatCell
            label="RTT"
            value={stats.currentRoundTripTimeMs !== undefined ? `${stats.currentRoundTripTimeMs} ms` : '--'}
          />
          <StatCell
            label="First Frame"
            value={firstFrameMs !== undefined ? `${firstFrameMs} ms` : '--'}
          />
        </View>
      </ScrollViewContent>
    </ScrollView>
  )
}
