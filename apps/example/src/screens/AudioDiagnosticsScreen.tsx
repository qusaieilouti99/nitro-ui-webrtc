import { useCallback, useEffect, useMemo, useState } from 'react'
import { ScrollView, ScrollViewContent, Text, View, useSafeAreaInsets } from 'nitro-ui-renderer'
import {
  AudioSession,
  MediaDevices,
  RtpTransceiver,
  WebRTCDebug,
  useAudioRoute,
  type MediaDeviceInfo,
  type RtpCodecCapability,
  type WebRTCDebugStats,
} from 'nitro-ui-webrtc'
import { RTCPeerConnection, registerWebRTCGlobals } from 'nitro-ui-webrtc/web-compat'
import { ActionButton } from '../components/ActionButton'
import { Card, Chip, ListRow, StatCell, StatusPill, THEME } from '../components/DesignSystem'

const CODEC_ORDER = ['AV1', 'H265', 'H264', 'VP9', 'VP8'] as const
const CODEC_DESC: Record<string, { detail: string; tag?: string }> = {
  AV1: { detail: 'Royalty-free next-gen', tag: 'SVC' },
  H265: { detail: 'HEVC hardware codec', tag: 'HW' },
  H264: { detail: 'AVC hardware codec', tag: 'HW' },
  VP9: { detail: 'SVC-capable codec', tag: 'SVC' },
  VP8: { detail: 'Baseline WebRTC codec' },
}

export function AudioDiagnosticsScreen() {
  const insets = useSafeAreaInsets()
  const { routes, selectRoute, refresh } = useAudioRoute()
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([])
  const [debugStats, setDebugStats] = useState<WebRTCDebugStats>(() => WebRTCDebug.getStats())
  const [videoCodecs, setVideoCodecs] = useState<RtpCodecCapability[]>([])
  const [compatStatus, setCompatStatus] = useState<string>('Run a W3C RTCPeerConnection loopback check.')
  const [compatPass, setCompatPass] = useState<boolean | undefined>(undefined)

  const reloadAll = useCallback(async () => {
    refresh()
    setDebugStats(WebRTCDebug.getStats())
    try {
      setVideoCodecs(RtpTransceiver.getCapabilities('video'))
    } catch {
      setVideoCodecs([])
    }
    try {
      setDevices(await MediaDevices.enumerateDevices())
    } catch {
      setDevices([])
    }
  }, [refresh])

  useEffect(() => {
    reloadAll().catch(() => {})
  }, [reloadAll])

  const groupedCodecs = useMemo(() => {
    const counts = new Map<string, number>()
    const resilience = new Set<string>()
    for (const c of videoCodecs) {
      const sub = (c.mimeType.split('/')[1] ?? c.mimeType).toUpperCase()
      if (sub === 'RTX' || sub === 'RED' || sub === 'ULPFEC' || sub === 'FLEXFEC-03') {
        resilience.add(sub)
      } else {
        counts.set(sub, (counts.get(sub) ?? 0) + 1)
      }
    }
    const primary = [...counts.entries()].sort((a, b) => {
      const ia = CODEC_ORDER.indexOf(a[0] as (typeof CODEC_ORDER)[number])
      const ib = CODEC_ORDER.indexOf(b[0] as (typeof CODEC_ORDER)[number])
      return (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib)
    })
    return { primary, resilience: [...resilience] }
  }, [videoCodecs])

  const runWebCompatCheck = useCallback(async () => {
    setCompatPass(undefined)
    setCompatStatus('Running W3C globalThis.RTCPeerConnection loopback...')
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

  const totalLive =
    debugStats.activePeerConnections +
    debugStats.activeVideoTracks +
    debugStats.activeAudioTracks +
    debugStats.activeDataChannels

  return (
    <ScrollView layout={{ flex: 1 }} style={{ background: THEME.bg }} showsVerticalScrollIndicator={false}>
      <ScrollViewContent
        layout={{
          paddingTop: insets.top + 12,
          paddingBottom: insets.bottom + 36,
          paddingHorizontal: 16,
          gap: 16,
        }}
      >
        <View layout={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 12 }}>
          <View layout={{ flex: 1, gap: 2 }}>
            <Text fontSize={24} fontWeight="bold" color={THEME.ink}>
              Diagnostics
            </Text>
            <Text fontSize={13} color={THEME.inkSecondary}>
              {debugStats.platformEngine}
            </Text>
          </View>
          <StatusPill
            label={`Chromium ${debugStats.chromiumMilestone}`}
            dotColor={THEME.nitro}
          />
        </View>

        {/* Clean editorial grouped codec list (zero rainbow boxes!) */}
        <Card
          title="Negotiable Video Codecs"
          trailing={`${groupedCodecs.primary.length} codecs`}
          padding={0}
        >
          {groupedCodecs.primary.map(([name, count], idx) => {
            const meta = CODEC_DESC[name]
            return (
              <ListRow
                key={name}
                title={name}
                subtitle={meta?.detail ?? 'Video codec'}
                accentTag={meta?.tag}
                value={`${count} ${count === 1 ? 'profile' : 'profiles'}`}
                showDivider={idx < groupedCodecs.primary.length - 1 || groupedCodecs.resilience.length > 0}
              />
            )
          })}
          {groupedCodecs.resilience.length > 0 ? (
            <ListRow
              title="Packet Resilience"
              subtitle="Error correction & retransmission"
              value={groupedCodecs.resilience.join(' · ')}
            />
          ) : null}
        </Card>

        {/* Resource Leak Inspector */}
        <View layout={{ gap: 8 }}>
          <View layout={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingHorizontal: 2 }}>
            <Text fontSize={14} fontWeight="semibold" color={THEME.ink}>
              Resource Leak Inspector
            </Text>
            <StatusPill
              label={totalLive === 0 ? 'Clean' : 'Active'}
              dotColor={totalLive === 0 ? THEME.greenBright : THEME.nitro}
            />
          </View>
          <View layout={{ flexDirection: 'row', gap: 10 }}>
            <StatCell
              label="Peers"
              value={`${debugStats.activePeerConnections}`}
              valueColor={debugStats.activePeerConnections === 0 ? THEME.green : THEME.ink}
            />
            <StatCell label="Video" value={`${debugStats.activeVideoTracks}`} />
            <StatCell label="Audio" value={`${debugStats.activeAudioTracks}`} />
          </View>
          <View layout={{ flexDirection: 'row', gap: 10 }}>
            <StatCell label="DataChannels" value={`${debugStats.activeDataChannels}`} />
            <StatCell label="Video Views" value={`${debugStats.activeVideoViews}`} />
          </View>
          <ActionButton compact label="Refresh Counters" onPress={() => void reloadAll().catch(() => {})} />
        </View>

        {/* Audio Routes */}
        <Card title="Audio Session & Routes">
          <View layout={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
            {routes.map((route) => (
              <Chip
                key={route.id}
                label={route.name}
                selected={route.isActive}
                onPress={() => void selectRoute(route.kind).catch(() => {})}
              />
            ))}
          </View>
          <View layout={{ flexDirection: 'row', gap: 8 }}>
            <ActionButton
              compact
              label="Voice AI Preset"
              onPress={() =>
                void AudioSession.configure({ mode: 'voice-chat', defaultToSpeaker: true }).catch(() => {})
              }
            />
            <ActionButton
              compact
              label="Video Call Preset"
              onPress={() =>
                void AudioSession.configure({ mode: 'video-chat', defaultToSpeaker: true }).catch(() => {})
              }
            />
          </View>
        </Card>

        {/* W3C web-compat */}
        <Card
          title="W3C web-compat Shim"
          trailing={compatPass === undefined ? 'Ready' : compatPass ? 'Pass' : 'Fail'}
        >
          <Text fontSize={13} color={compatPass === true ? THEME.green : compatPass === false ? THEME.red : THEME.inkSecondary}>
            {compatStatus}
          </Text>
          <ActionButton
            compact
            label="Run W3C Compat Self-Test"
            tone="primary"
            onPress={() => void runWebCompatCheck().catch(() => {})}
          />
        </Card>

        {/* Hardware Devices */}
        <Card title="Hardware Devices" trailing={`${devices.length} found`} padding={0}>
          {devices.map((d, idx) => (
            <ListRow
              key={`${d.kind}-${d.deviceId}`}
              title={d.label}
              subtitle={d.deviceId}
              value={d.facing ? `${d.kind === 'videoinput' ? 'Camera' : 'Mic'} · ${d.facing}` : d.kind === 'videoinput' ? 'Camera' : 'Mic'}
              showDivider={idx < devices.length - 1}
            />
          ))}
        </Card>
      </ScrollViewContent>
    </ScrollView>
  )
}
