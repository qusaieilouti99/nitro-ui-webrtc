import { useCallback, useEffect, useRef, useState } from 'react'
import { ScrollView, ScrollViewContent, Text, View, useSafeAreaInsets } from 'nitro-ui-renderer'
import {
  AudioSession,
  PeerConnection,
  RTCVideoView,
  useConnectionStats,
  usePeerConnectionState,
  useUserMedia,
  type VideoDimensions,
  type VideoFit,
  type VideoTrack,
} from 'nitro-ui-webrtc'
import { ActionButton } from '../components/ActionButton'

export function LoopbackCallScreen() {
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
  const [firstFrameMs, setFirstFrameMs] = useState<number | undefined>(undefined)
  const [remoteDims, setRemoteDims] = useState<VideoDimensions | undefined>(undefined)
  const [statusLog, setStatusLog] = useState<string>('Idle — tap Start Media, then Start Loopback Call.')
  const callStartedAtRef = useRef<number>(0)

  const peerSnapshot = usePeerConnectionState(callerPc)
  const stats = useConnectionStats(callerPc, 1000)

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
    setStatusLog('Call ended.')
  }, [callerPc])

  useEffect(() => {
    return () => {
      if (calleePcRef.current !== undefined) {
        calleePcRef.current.close()
      }
    }
  }, [])

  const startLoopbackCall = useCallback(async () => {
    hangup()
    setStatusLog('Configuring AudioSession + creating Caller & Callee PeerConnections...')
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
        if (candidate !== undefined) {
          callee.addIceCandidate(candidate).catch(() => {})
        }
      })
      callee.addOnIceCandidateListener((candidate) => {
        if (candidate !== undefined) {
          caller.addIceCandidate(candidate).catch(() => {})
        }
      })

      callee.addOnTrackListener((event) => {
        if (event.track.kind === 'video') {
          setRemoteVideoTrack(event.track as VideoTrack)
        }
      })

      if (videoTrack !== undefined) {
        caller.addTrack(videoTrack, ['local-stream'])
      }
      if (audioTrack !== undefined) {
        caller.addTrack(audioTrack, ['local-stream'])
      }

      const offer = await caller.createOffer({
        offerToReceiveAudio: true,
        offerToReceiveVideo: true,
      })
      await caller.setLocalDescription(offer)
      await callee.setRemoteDescription(offer)

      const answer = await callee.createAnswer()
      await callee.setLocalDescription(answer)
      await caller.setRemoteDescription(answer)

      setStatusLog('Loopback SDP negotiated! Streaming local → Chromium WebRTC → remote view.')
    } catch (err) {
      setStatusLog(`Call error: ${err instanceof Error ? err.message : String(err)}`)
    }
  }, [audioTrack, videoTrack, hangup])

  return (
    <ScrollView
      layout={{ flex: 1 }}
      style={{ background: 0x0b0b0fff }}
    >
      <ScrollViewContent
        layout={{
          paddingTop: insets.top + 16,
          paddingBottom: insets.bottom + 32,
          paddingHorizontal: 16,
          gap: 14,
        }}
      >
        <Text fontSize={24} color="white">
          Loopback Call Lab
        </Text>
        <Text fontSize={13} color={0x9e9ea7ff}>
          {statusLog}
        </Text>

        {error !== undefined ? (
          <View style={{ background: 0x5c1919ff, cornerRadius: 12 }} layout={{ padding: 12 }}>
            <Text fontSize={13} color={0xffb4b4ff}>
              {error.message}
            </Text>
          </View>
        ) : null}

        <View layout={{ flexDirection: 'row', gap: 10 }}>
          <View
            style={{ background: 0x18181fff, cornerRadius: 18 }}
            layout={{ flex: 1, height: 220, overflow: 'hidden' }}
          >
            <RTCVideoView
              track={videoTrack}
              mirror={mirror}
              objectFit={fit}
              enablePiP
              layout={{ flex: 1 }}
            />
            <View
              style={{ background: 0x00000099, cornerRadius: 8 }}
              layout={{ position: 'absolute', left: 8, bottom: 8, paddingHorizontal: 8, paddingVertical: 4 }}
            >
              <Text fontSize={11} color="white">
                Local Camera
              </Text>
            </View>
          </View>

          <View
            style={{ background: 0x18181fff, cornerRadius: 18 }}
            layout={{ flex: 1, height: 220, overflow: 'hidden' }}
          >
            <RTCVideoView
              track={remoteVideoTrack}
              mirror={false}
              objectFit={fit}
              onFirstFrameRendered={() => {
                if (callStartedAtRef.current > 0) {
                  setFirstFrameMs(Math.round(performance.now() - callStartedAtRef.current))
                }
              }}
              onVideoSizeChanged={(dims) => {
                setRemoteDims(dims)
              }}
              layout={{ flex: 1 }}
            />
            <View
              style={{ background: 0x00000099, cornerRadius: 8 }}
              layout={{ position: 'absolute', left: 8, bottom: 8, paddingHorizontal: 8, paddingVertical: 4 }}
            >
              <Text fontSize={11} color="white">
                {remoteDims === undefined
                  ? 'Remote Loopback'
                  : `Remote ${remoteDims.width}×${remoteDims.height}`}
              </Text>
            </View>
          </View>
        </View>

        <View layout={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
          <ActionButton
            label={isLoading ? 'Starting...' : videoTrack === undefined ? 'Start Media' : 'Stop Media'}
            tone={videoTrack === undefined ? 'primary' : 'neutral'}
            onPress={() => {
              if (videoTrack === undefined) {
                start().catch(() => {})
              } else {
                hangup()
                stop()
              }
            }}
          />
          <ActionButton
            label={callerPc === undefined ? 'Start Loopback' : 'Hang Up'}
            tone={callerPc === undefined ? 'primary' : 'danger'}
            onPress={() => {
              if (callerPc === undefined) {
                startLoopbackCall().catch(() => {})
              } else {
                hangup()
              }
            }}
          />
          <ActionButton
            label="Flip Camera"
            onPress={() => {
              switchCamera().catch(() => {})
            }}
          />
          <ActionButton
            label={isAudioEnabled ? 'Mute Mic' : 'Unmute Mic'}
            onPress={toggleAudio}
          />
          <ActionButton
            label={isVideoEnabled ? 'Hide Cam' : 'Show Cam'}
            onPress={toggleVideo}
          />
          <ActionButton
            label={`Mirror: ${mirror ? 'ON' : 'OFF'}`}
            onPress={() => setMirror((v) => !v)}
          />
          <ActionButton
            label={`Fit: ${fit}`}
            onPress={() => setFit((v) => (v === 'cover' ? 'contain' : 'cover'))}
          />
        </View>

        <View
          style={{ background: 0x16161dff, cornerRadius: 16 }}
          layout={{ padding: 14, gap: 6 }}
        >
          <Text fontSize={15} color="white">
            Live Telemetry
          </Text>
          <Text fontSize={12} color={0xb4b4c0ff}>
            {`PC: ${peerSnapshot.connectionState} | ICE: ${peerSnapshot.iceConnectionState} | Gathering: ${peerSnapshot.iceGatheringState}`}
          </Text>
          <Text fontSize={12} color={0xb4b4c0ff}>
            {`Signaling: ${peerSnapshot.signalingState} | First Frame: ${firstFrameMs === undefined ? '—' : `${firstFrameMs} ms`}`}
          </Text>
          <Text fontSize={12} color={0xb4b4c0ff}>
            {`Sent: ${(stats.bytesSent / 1024).toFixed(1)} KB | Recv: ${(stats.bytesReceived / 1024).toFixed(1)} KB | RTT: ${stats.currentRoundTripTimeMs === undefined ? '—' : `${stats.currentRoundTripTimeMs} ms`} | Lost: ${stats.packetsLost}`}
          </Text>
        </View>
      </ScrollViewContent>
    </ScrollView>
  )
}
