import { useCallback, useEffect, useState } from 'react'
import { ScrollView, ScrollViewContent, Text, View, useSafeAreaInsets } from 'nitro-ui-renderer'
import {
  AudioSession,
  MediaDevices,
  WebRTCDebug,
  useAudioRoute,
  type MediaDeviceInfo,
  type WebRTCDebugStats,
} from 'nitro-ui-webrtc'
import { RTCPeerConnection, registerWebRTCGlobals } from 'nitro-ui-webrtc/web-compat'
import { ActionButton } from '../components/ActionButton'

export function AudioDiagnosticsScreen() {
  const insets = useSafeAreaInsets()
  const { routes, selectRoute, refresh } = useAudioRoute()
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([])
  const [debugStats, setDebugStats] = useState<WebRTCDebugStats>(() => WebRTCDebug.getStats())
  const [compatStatus, setCompatStatus] = useState<string>('Not run yet')

  const reloadAll = useCallback(async () => {
    refresh()
    setDebugStats(WebRTCDebug.getStats())
    try {
      const list = await MediaDevices.enumerateDevices()
      setDevices(list)
    } catch {
      setDevices([])
    }
  }, [refresh])

  useEffect(() => {
    reloadAll().catch(() => {})
  }, [reloadAll])

  const runWebCompatCheck = useCallback(async () => {
    setCompatStatus('Running W3C web-compat RTCPeerConnection loopback check...')
    registerWebRTCGlobals()
    const a = new RTCPeerConnection()
    const b = new RTCPeerConnection()
    try {
      a.onicecandidate = (e) => {
        if (e.candidate !== null) b.addIceCandidate(e.candidate).catch(() => {})
      }
      b.onicecandidate = (e) => {
        if (e.candidate !== null) a.addIceCandidate(e.candidate).catch(() => {})
      }
      const received = new Promise<string>((resolve) => {
        b.ondatachannel = (ev) => {
          ev.channel.onmessage = (msg) => resolve(String(msg.data))
        }
      })
      const dc = a.createDataChannel('w3c-compat')
      dc.onopen = () => dc.send('W3C shim OK!')

      const offer = await a.createOffer()
      await a.setLocalDescription(offer)
      await b.setRemoteDescription(offer)
      const answer = await b.createAnswer()
      await b.setLocalDescription(answer)
      await a.setRemoteDescription(answer)

      const echoed = await received
      setCompatStatus(`PASS — globalThis.RTCPeerConnection echoed "${echoed}"`)
    } catch (err) {
      setCompatStatus(`FAIL — ${err instanceof Error ? err.message : String(err)}`)
    } finally {
      a.close()
      b.close()
      setDebugStats(WebRTCDebug.getStats())
    }
  }, [])

  return (
    <ScrollView layout={{ flex: 1 }} style={{ background: 0x0b0b0fff }}>
      <ScrollViewContent
        layout={{
          paddingTop: insets.top + 16,
          paddingBottom: insets.bottom + 32,
          paddingHorizontal: 16,
          gap: 14,
        }}
      >
        <Text fontSize={24} color="white">
          Audio & Diagnostics
        </Text>

        <View style={{ background: 0x16161dff, cornerRadius: 16 }} layout={{ padding: 14, gap: 8 }}>
          <Text fontSize={15} color="white">
            Engine & Resource Leak Inspector
          </Text>
          <Text fontSize={12} color={0x7dd3fcff}>
            {`${debugStats.platformEngine} — Chromium ${debugStats.chromiumMilestone}`}
          </Text>
          <Text fontSize={12} color={0xb4b4c0ff}>
            {`PeerConnections: ${debugStats.activePeerConnections} | VideoTracks: ${debugStats.activeVideoTracks} | AudioTracks: ${debugStats.activeAudioTracks}`}
          </Text>
          <Text fontSize={12} color={0xb4b4c0ff}>
            {`DataChannels: ${debugStats.activeDataChannels} | VideoViews: ${debugStats.activeVideoViews}`}
          </Text>
          <ActionButton
            label="Refresh Diagnostics"
            onPress={() => {
              reloadAll().catch(() => {})
            }}
          />
        </View>

        <View style={{ background: 0x16161dff, cornerRadius: 16 }} layout={{ padding: 14, gap: 8 }}>
          <Text fontSize={15} color="white">
            Audio Routes
          </Text>
          <View layout={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
            {routes.map((route) => (
              <ActionButton
                key={route.id}
                label={`${route.isActive ? '● ' : ''}${route.name}`}
                tone={route.isActive ? 'primary' : 'neutral'}
                onPress={() => {
                  selectRoute(route.kind).catch(() => {})
                }}
              />
            ))}
          </View>
          <View layout={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 4 }}>
            <ActionButton
              label="Mode: Voice AI"
              onPress={() => {
                AudioSession.configure({ mode: 'voice-chat', defaultToSpeaker: true }).catch(() => {})
              }}
            />
            <ActionButton
              label="Mode: Video Call"
              onPress={() => {
                AudioSession.configure({ mode: 'video-chat', defaultToSpeaker: true }).catch(() => {})
              }}
            />
          </View>
        </View>

        <View style={{ background: 0x16161dff, cornerRadius: 16 }} layout={{ padding: 14, gap: 8 }}>
          <Text fontSize={15} color="white">
            W3C web-compat Shim Verification
          </Text>
          <Text fontSize={12} color={0xb4b4c0ff}>
            {compatStatus}
          </Text>
          <ActionButton
            label="Run W3C Compat Self-Test"
            tone="primary"
            onPress={() => {
              runWebCompatCheck().catch(() => {})
            }}
          />
        </View>

        <View style={{ background: 0x16161dff, cornerRadius: 16 }} layout={{ padding: 14, gap: 6 }}>
          <Text fontSize={15} color="white">
            {`Enumerated Devices (${devices.length})`}
          </Text>
          {devices.map((d) => (
            <Text key={`${d.kind}-${d.deviceId}`} fontSize={12} color={0xb4b4c0ff}>
              {`[${d.kind}] ${d.label}${d.facing === undefined ? '' : ` (${d.facing})`}`}
            </Text>
          ))}
        </View>
      </ScrollViewContent>
    </ScrollView>
  )
}
