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
  MetricTile,
  ScreenHeader,
  SectionCard,
  StatusPill,
  THEME,
} from '../components/DesignSystem'

const LOOPBACK_FILTERS: readonly VideoFilterType[] = [
  'none',
  'blur',
  'noir',
  'sepia',
  'pixelate',
  'vivid',
  'invert',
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

  return (
    <ScrollView layout={{ flex: 1 }} style={{ background: THEME.bg }}>
      <ScrollViewContent
        layout={{
          paddingTop: embedded ? 6 : insets.top + 12,
          paddingBottom: insets.bottom + 36,
          paddingHorizontal: 14,
          gap: 12,
        }}
      >
        <ScreenHeader
          title="Loopback Lab"
          subtitle="Full encode → SRTP → decode loopback on a single device"
          badge={peerSnapshot.connectionState.toUpperCase()}
          badgeColor={peerSnapshot.connectionState === 'connected' ? THEME.green : THEME.textMuted}
        />

        <Text fontSize={12} color={THEME.textSecondary}>
          {statusLog}
        </Text>

        {error !== undefined ? (
          <View style={{ background: 0x451218ff, cornerRadius: 12 }} layout={{ padding: 12 }}>
            <Text fontSize={12} color={0xffb4b4ff}>
              {error.message}
            </Text>
          </View>
        ) : null}

        {/* Side-by-side Local vs Decoded Remote Views */}
        <View layout={{ flexDirection: 'row', gap: 10 }}>
          <View style={{ background: THEME.border, cornerRadius: 18 }} layout={{ flex: 1, padding: 1 }}>
            <View
              style={{ background: 0x0e1018ff, cornerRadius: 17 }}
              layout={{ height: 240, overflow: 'hidden', position: 'relative' }}
            >
              <RTCVideoView
                track={videoTrack}
                mirror={mirror}
                objectFit={fit}
                layout={{ flex: 1 }}
              />
              <View layout={{ position: 'absolute', top: 8, left: 8 }}>
                <StatusPill label="LOCAL" color={THEME.cyan} bgColor={0x090a0fcc} />
              </View>
            </View>
          </View>

          <View style={{ background: THEME.border, cornerRadius: 18 }} layout={{ flex: 1, padding: 1 }}>
            <View
              style={{ background: 0x0e1018ff, cornerRadius: 17 }}
              layout={{ height: 240, overflow: 'hidden', position: 'relative' }}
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
              <View layout={{ position: 'absolute', top: 8, left: 8 }}>
                <StatusPill
                  label={remoteDims ? `DECODED ${remoteDims.width}×${remoteDims.height}` : 'DECODED'}
                  color={THEME.green}
                  bgColor={0x090a0fcc}
                />
              </View>
            </View>
          </View>
        </View>

        <SectionCard title="Loopback Controls">
          <View layout={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
            <ActionButton
              compact
              label={isLoading ? 'Starting…' : videoTrack ? 'Stop Media' : 'Start Media'}
              tone={videoTrack ? 'danger' : 'primary'}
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
              compact
              label={callerPc ? 'Hang Up' : 'Start Loopback'}
              tone={callerPc ? 'danger' : 'success'}
              onPress={() => {
                if (callerPc !== undefined) {
                  hangup()
                } else {
                  startLoopbackCall().catch(() => {})
                }
              }}
            />
            <ActionButton compact label="Flip Cam" onPress={() => void switchCamera().catch(() => {})} />
            <ActionButton
              compact
              label={isAudioEnabled ? 'Mic: ON' : 'Mic: OFF'}
              tone={isAudioEnabled ? 'neutral' : 'danger'}
              onPress={toggleAudio}
            />
            <ActionButton
              compact
              label={isVideoEnabled ? 'Cam: ON' : 'Cam: OFF'}
              tone={isVideoEnabled ? 'neutral' : 'danger'}
              onPress={toggleVideo}
            />
            <ActionButton compact label={`Mirror: ${mirror ? 'ON' : 'OFF'}`} onPress={() => setMirror((m) => !m)} />
            <ActionButton compact label={`Fit: ${fit}`} onPress={() => setFit((f) => (f === 'cover' ? 'contain' : 'cover'))} />
          </View>

          <AudioLevelMeter level={micLevel.level} active={isAudioEnabled && audioTrack !== undefined} />
        </SectionCard>

        <SectionCard title="Pre-Encode Video Filters" subtitle="Verify processed frames survive encode → decode loopback">
          <View layout={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
            {LOOPBACK_FILTERS.map((f) => (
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

        <SectionCard title="Loopback Telemetry" subtitle={`ICE: ${peerSnapshot.iceConnectionState} • Signaling: ${peerSnapshot.signalingState}`}>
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
            <MetricTile label="SENT" value={`${Math.round(stats.bytesSent / 1024)} KB`} />
            <MetricTile label="RECV" value={`${Math.round(stats.bytesReceived / 1024)} KB`} />
          </View>
        </SectionCard>
      </ScrollViewContent>
    </ScrollView>
  )
}
