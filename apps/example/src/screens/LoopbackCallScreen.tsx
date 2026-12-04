import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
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
import { Platform } from 'nitro-ui-core'
import { ActionButton } from '../components/ActionButton'
import {
  AudioLevelMeter,
  CallButton,
  Eyebrow,
  FilterSwatch,
  Icon,
  MetricTile,
  ScreenHeader,
  SectionCard,
  StatusPill,
  Surface,
  THEME,
  ToggleTile,
  TYPE,
  VIDEO_FILTER_SWATCHES,
  withAlpha,
} from '../components/DesignSystem'

const PIPELINE = ['Camera', 'Encode', 'DTLS/SRTP', 'Decode', 'Render'] as const

/** One half of the side-by-side local vs decoded comparison. */
function VideoTile({
  label,
  detail,
  color,
  children,
}: {
  label: string
  detail?: string
  color: number
  children: ReactNode
}) {
  return (
    <View style={{ background: THEME.hairline, cornerRadius: 22 }} layout={{ flex: 1, padding: 1 }}>
      <View
        style={{ background: 0x07080cff, cornerRadius: 21 }}
        layout={{ height: 260, overflow: 'hidden', position: 'relative' }}
      >
        {children}
        <View
          style={{ background: { type: 'linear-gradient', colors: [0x00000099, 0x00000000] } }}
          layout={{ position: 'absolute', top: 0, left: 0, right: 0, height: 70 }}
        />
        <View layout={{ position: 'absolute', top: 10, left: 10, right: 10, gap: 4 }}>
          <StatusPill label={label} color={color} dot bgColor={0x0a0c12cc} />
          {detail !== undefined ? (
            <Text fontSize={10} fontWeight="semibold" color={0xffffffcc}>
              {detail}
            </Text>
          ) : null}
        </View>
      </View>
    </View>
  )
}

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
  const [statusLog, setStatusLog] = useState<string>(
    'Single-device Chromium loopback — tap Start Media, then Start Loopback Call.'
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
    setStatusLog('Loopback call ended.')
  }, [callerPc])

  useEffect(() => {
    return () => {
      if (calleePcRef.current !== undefined) {
        calleePcRef.current.close()
      }
    }
  }, [])

  const applyFilter = useCallback(
    (filter: VideoFilterType) => {
      setActiveFilter(filter)
      if (videoTrack === undefined) return
      if (filter === 'none') {
        VideoProcessor.clearFilter(videoTrack.id)
      } else {
        VideoProcessor.setFilter(videoTrack.id, filter, 0.85)
      }
    },
    [videoTrack]
  )

  const startLoopbackCall = useCallback(async () => {
    hangup()
    setStatusLog('Negotiating local Caller ↔ Callee PeerConnections…')
    callStartedAtRef.current = performance.now()

    try {
      await AudioSession.configure({ mode: 'video-chat', defaultToSpeaker: true, allowBluetooth: true })
      await AudioSession.setActive(true)

      const caller = new PeerConnection({
        iceServers: [{ urls: ['stun:stun.l.google.com:19302'] }],
      })
      const callee = new PeerConnection({
        iceServers: [{ urls: ['stun:stun.l.google.com:19302'] }],
      })
      calleePcRef.current = callee
      setCallerPc(caller)

      caller.addOnIceCandidateListener((candidate) => {
        if (candidate !== undefined) callee.addIceCandidate(candidate).catch(() => {})
      })
      callee.addOnIceCandidateListener((candidate) => {
        if (candidate !== undefined) caller.addIceCandidate(candidate).catch(() => {})
      })

      callee.addOnTrackListener((event) => {
        if (event.track.kind === 'video') {
          setRemoteVideoTrack(event.track as VideoTrack)
        }
      })

      if (videoTrack !== undefined) caller.addTrack(videoTrack, ['local-stream'])
      if (audioTrack !== undefined) caller.addTrack(audioTrack, ['local-stream'])

      const offer = await caller.createOffer({
        offerToReceiveAudio: true,
        offerToReceiveVideo: true,
      })
      await caller.setLocalDescription(offer)
      await callee.setRemoteDescription(offer)

      const answer = await callee.createAnswer()
      await callee.setLocalDescription(answer)
      await caller.setRemoteDescription(answer)

      setStatusLog('Loopback live — streaming Camera → Encoder → DTLS/SRTP → Decoder → RTCVideoView.')
    } catch (err) {
      setStatusLog(`Call error: ${err instanceof Error ? err.message : String(err)}`)
    }
  }, [audioTrack, videoTrack, hangup])

  const isLive = callerPc !== undefined
  const isConnected = peerSnapshot.connectionState === 'connected'
  const hasMedia = videoTrack !== undefined
  const stageStep = !hasMedia ? 0 : !isLive ? 1 : isConnected && remoteVideoTrack !== undefined ? PIPELINE.length : 3
  const gpuEngineLabel = Platform.OS === 'ios' ? 'Metal GPU' : 'OpenGL ES 2.0 GPU'

  return (
    <ScrollView layout={{ flex: 1 }} style={{ background: THEME.bg }} showsVerticalScrollIndicator={false}>
      <ScrollViewContent
        layout={{
          paddingTop: embedded ? 10 : insets.top + 12,
          paddingBottom: insets.bottom + 36,
          paddingHorizontal: 16,
          gap: 14,
        }}
      >
        <ScreenHeader
          title="Loopback"
          subtitle="Full encode → SRTP → decode round-trip on one device"
          badge={isConnected ? 'CONNECTED' : isLive ? peerSnapshot.connectionState.toUpperCase() : 'IDLE'}
          badgeColor={isConnected ? THEME.green : isLive ? THEME.amber : THEME.textMuted}
        />

        {error !== undefined ? (
          <Surface radius={16} background={withAlpha(THEME.red, 0x22)} hairline={withAlpha(THEME.red, 0x55)} layout={{ padding: 12 }}>
            <Text fontSize={TYPE.caption} fontWeight="medium" color={0xffb4b4ff}>
              {error.message}
            </Text>
          </Surface>
        ) : null}

        {/* Local vs decoded, side by side */}
        <View layout={{ flexDirection: 'row', gap: 10 }}>
          <VideoTile label="LOCAL" detail="Pre-encode" color={THEME.cyan}>
            <RTCVideoView track={videoTrack} mirror={mirror} objectFit={fit} layout={{ flex: 1 }} />
            {!hasMedia ? (
              <View layout={{ position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, alignItems: 'center', justifyContent: 'center', gap: 6 }}>
                <Icon name="cam" size={26} color={THEME.textMuted} />
                <Text fontSize={11} fontWeight="medium" color={THEME.textMuted}>
                  Camera idle
                </Text>
              </View>
            ) : null}
          </VideoTile>
          <VideoTile
            label="DECODED"
            detail={remoteDims ? `${remoteDims.width}×${remoteDims.height}` : 'After SRTP'}
            color={THEME.green}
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
            {remoteVideoTrack === undefined ? (
              <View layout={{ position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, alignItems: 'center', justifyContent: 'center', gap: 6 }}>
                <Icon name="call" size={24} color={THEME.textMuted} />
                <Text fontSize={11} fontWeight="medium" color={THEME.textMuted}>
                  No call yet
                </Text>
              </View>
            ) : null}
          </VideoTile>
        </View>

        {/* Pipeline progress */}
        <Surface radius={18} layout={{ paddingHorizontal: 12, paddingVertical: 10, gap: 8 }}>
          <View layout={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
            {PIPELINE.map((step, i) => {
              const done = i < stageStep
              return (
                <View key={step} layout={{ flex: 1, gap: 5 }}>
                  <View
                    style={{ background: done ? THEME.green : THEME.surfaceRaised, cornerRadius: 2 }}
                    layout={{ height: 4 }}
                  />
                  <Text fontSize={9} fontWeight="semibold" color={done ? THEME.textPrimary : THEME.textMuted} numberOfLines={1}>
                    {step}
                  </Text>
                </View>
              )
            })}
          </View>
          <Text fontSize={11} color={THEME.textSecondary} numberOfLines={2}>
            {statusLog}
          </Text>
        </Surface>

        {/* Primary actions */}
        <View layout={{ flexDirection: 'row', gap: 10 }}>
          <ActionButton
            fill
            icon="cam"
            label={isLoading ? 'Starting…' : hasMedia ? 'Stop Media' : 'Start Media'}
            tone={hasMedia ? 'neutral' : 'primary'}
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
            icon={isLive ? 'callEnd' : 'call'}
            label={isLive ? 'Hang Up' : 'Start Loopback'}
            tone={isLive ? 'danger' : 'success'}
            onPress={() => {
              if (callerPc !== undefined) {
                hangup()
              } else {
                startLoopbackCall().catch(() => {})
              }
            }}
          />
        </View>

        <SectionCard eyebrow="CONTROLS" title="Capture & view">
          <View layout={{ flexDirection: 'row', justifyContent: 'center', gap: 16 }}>
            <View style={{ background: THEME.surfaceSunken, cornerRadius: 40 }} layout={{ flexDirection: 'row', gap: 14, padding: 8 }}>
              <CallButton icon={isAudioEnabled ? 'mic' : 'micOff'} tone={isAudioEnabled ? 'glass' : 'off'} size={48} onPress={toggleAudio} />
              <CallButton icon={isVideoEnabled ? 'cam' : 'camOff'} tone={isVideoEnabled ? 'glass' : 'off'} size={48} onPress={toggleVideo} />
              <CallButton icon="flip" size={48} onPress={() => void switchCamera().catch(() => {})} />
            </View>
          </View>
          <View layout={{ flexDirection: 'row', gap: 8 }}>
            <ToggleTile label="MIRROR" value={mirror ? 'On' : 'Off'} active={mirror} onPress={() => setMirror((m) => !m)} />
            <ToggleTile
              label="FIT"
              value={fit === 'cover' ? 'Cover' : 'Contain'}
              onPress={() => setFit((f) => (f === 'cover' ? 'contain' : 'cover'))}
            />
          </View>
          <AudioLevelMeter level={micLevel.level} active={isAudioEnabled && audioTrack !== undefined} />
        </SectionCard>

        <Surface radius={22} layout={{ paddingHorizontal: 12, paddingTop: 12, paddingBottom: 10, gap: 10 }}>
          <View layout={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingHorizontal: 4 }}>
            <Eyebrow label="FILTER SURVIVES ENCODE → DECODE" />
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

        <SectionCard
          eyebrow="TELEMETRY"
          title="Loopback stats"
          subtitle={`ICE ${peerSnapshot.iceConnectionState} · signaling ${peerSnapshot.signalingState}`}
        >
          <View layout={{ flexDirection: 'row', gap: 8 }}>
            <MetricTile
              label="RTT"
              value={stats.currentRoundTripTimeMs !== undefined ? `${stats.currentRoundTripTimeMs} ms` : '—'}
              accent={THEME.green}
            />
            <MetricTile label="1ST FRAME" value={firstFrameMs !== undefined ? `${firstFrameMs} ms` : '—'} accent={THEME.cyan} />
          </View>
          <View layout={{ flexDirection: 'row', gap: 8 }}>
            <MetricTile label="SENT" value={`${(stats.bytesSent / (1024 * 1024)).toFixed(2)} MB`} />
            <MetricTile label="RECV" value={`${(stats.bytesReceived / (1024 * 1024)).toFixed(2)} MB`} />
          </View>
        </SectionCard>
      </ScrollViewContent>
    </ScrollView>
  )
}
