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
import { MetricTile, ScreenHeader, SectionCard, StatusPill, THEME } from '../components/DesignSystem'

export function AudioDiagnosticsScreen() {
  const insets = useSafeAreaInsets()
  const { routes, selectRoute, refresh } = useAudioRoute()
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([])
  const [debugStats, setDebugStats] = useState<WebRTCDebugStats>(() => WebRTCDebug.getStats())
  const [compatStatus, setCompatStatus] = useState<string>('Not run yet')
  const [compatPass, setCompatPass] = useState<boolean | undefined>(undefined)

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
    setCompatPass(undefined)
    setCompatStatus('Running W3C globalThis.RTCPeerConnection loopback check…')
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
      setCompatPass(true)
      setCompatStatus(`globalThis.RTCPeerConnection echoed "${echoed}"`)
    } catch (err) {
      setCompatPass(false)
      setCompatStatus(err instanceof Error ? err.message : String(err))
    } finally {
      a.close()
      b.close()
      setDebugStats(WebRTCDebug.getStats())
    }
  }, [])

  return (
    <ScrollView layout={{ flex: 1 }} style={{ background: THEME.bg }}>
      <ScrollViewContent
        layout={{
          paddingTop: insets.top + 12,
          paddingBottom: insets.bottom + 36,
          paddingHorizontal: 14,
          gap: 12,
        }}
      >
        <ScreenHeader
          title="Diagnostics"
          subtitle={debugStats.platformEngine}
          badge={`Chromium ${debugStats.chromiumMilestone}`}
          badgeColor={THEME.cyan}
        />

        <SectionCard
          title="Live Resource Leak Inspector"
          subtitle="Native HybridObject counters decrement immediately on .close() / .stop()"
        >
          <View layout={{ flexDirection: 'row', gap: 8 }}>
            <MetricTile
              label="PEERS"
              value={`${debugStats.activePeerConnections}`}
              accent={debugStats.activePeerConnections === 0 ? THEME.green : THEME.cyan}
            />
            <MetricTile
              label="VIDEO TRK"
              value={`${debugStats.activeVideoTracks}`}
            />
            <MetricTile
              label="AUDIO TRK"
              value={`${debugStats.activeAudioTracks}`}
            />
          </View>
          <View layout={{ flexDirection: 'row', gap: 8 }}>
            <MetricTile
              label="DATA CH"
              value={`${debugStats.activeDataChannels}`}
            />
            <MetricTile
              label="VIDEO VIEWS"
              value={`${debugStats.activeVideoViews}`}
            />
          </View>
          <ActionButton
            compact
            label="Refresh Counters & Devices"
            onPress={() => {
              reloadAll().catch(() => {})
            }}
          />
        </SectionCard>

        <SectionCard
          title="Audio Session & Routes"
          subtitle="First-class output routing and Voice AI / Video Call presets"
        >
          <View layout={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
            {routes.map((route) => (
              <ActionButton
                key={route.id}
                compact
                label={`${route.isActive ? '● ' : ''}${route.name}`}
                tone={route.isActive ? 'primary' : 'neutral'}
                onPress={() => {
                  selectRoute(route.kind).catch(() => {})
                }}
              />
            ))}
          </View>
          <View layout={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
            <ActionButton
              compact
              label="Preset: Voice AI"
              onPress={() => {
                AudioSession.configure({ mode: 'voice-chat', defaultToSpeaker: true }).catch(() => {})
              }}
            />
            <ActionButton
              compact
              label="Preset: Video Call"
              onPress={() => {
                AudioSession.configure({ mode: 'video-chat', defaultToSpeaker: true }).catch(() => {})
              }}
            />
          </View>
        </SectionCard>

        <SectionCard
          title="W3C web-compat Shim"
          subtitle="Drop-in compatibility for OpenAI Realtime, Gemini Live, mediasoup, Cloudflare Calls"
          rightBadge={compatPass === undefined ? 'READY' : compatPass ? 'PASS' : 'FAIL'}
          rightBadgeColor={
            compatPass === undefined ? THEME.textMuted : compatPass ? THEME.green : THEME.red
          }
        >
          <Text fontSize={12} color={THEME.textSecondary}>
            {compatStatus}
          </Text>
          <ActionButton
            compact
            label="Run W3C Compat Self-Test"
            tone="primary"
            onPress={() => {
              runWebCompatCheck().catch(() => {})
            }}
          />
        </SectionCard>

        <SectionCard
          title={`Hardware Devices (${devices.length})`}
          subtitle="Enumerated natively via AVCaptureDevice (iOS) / Camera2 & AudioManager (Android)"
        >
          <View layout={{ gap: 6 }}>
            {devices.map((d) => (
              <View
                key={`${d.kind}-${d.deviceId}`}
                style={{ background: THEME.cardAlt, cornerRadius: 10 }}
                layout={{
                  paddingHorizontal: 10,
                  paddingVertical: 8,
                  flexDirection: 'row',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  gap: 8,
                }}
              >
                <View layout={{ flex: 1 }}>
                  <Text fontSize={12} color={THEME.textPrimary}>
                    {d.label}
                  </Text>
                  <Text fontSize={10} color={THEME.textMuted}>
                    {d.deviceId}
                  </Text>
                </View>
                <StatusPill
                  label={d.facing ? `${d.kind} · ${d.facing}` : d.kind}
                  color={d.kind === 'videoinput' ? THEME.cyan : THEME.purple}
                />
              </View>
            ))}
          </View>
        </SectionCard>
      </ScrollViewContent>
    </ScrollView>
  )
}
