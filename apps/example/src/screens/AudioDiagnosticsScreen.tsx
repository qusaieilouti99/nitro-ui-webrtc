import { useCallback, useEffect, useState } from 'react'
import { Platform } from 'nitro-ui-core'
import { ScrollView, ScrollViewContent, Text, View, useSafeAreaInsets } from 'nitro-ui-renderer'
import {
  AudioSession,
  MediaDevices,
  RtpTransceiver,
  WebRTCDebug,
  useAudioRoute,
  type MediaDeviceInfo,
  type WebRTCDebugStats,
} from 'nitro-ui-webrtc'
import { RTCPeerConnection, registerWebRTCGlobals } from 'nitro-ui-webrtc/web-compat'
import { ActionButton } from '../components/ActionButton'
import {
  Dot,
  Eyebrow,
  MetricTile,
  ScreenHeader,
  SectionCard,
  StatusPill,
  THEME,
  TYPE,
  withAlpha,
} from '../components/DesignSystem'

/** Display order + brand color for the codecs we care about showcasing. */
const CODEC_META: Record<string, { color: number; note: string }> = {
  AV1: { color: THEME.purple, note: 'Next-gen · royalty-free' },
  H265: { color: THEME.pink, note: 'HEVC · hardware' },
  H264: { color: THEME.accent, note: 'AVC · hardware' },
  VP9: { color: THEME.cyan, note: 'SVC-capable' },
  VP8: { color: THEME.green, note: 'Baseline' },
}
const CODEC_ORDER = ['AV1', 'H265', 'H264', 'VP9', 'VP8']
const RESILIENCE = new Set(['RTX', 'RED', 'ULPFEC', 'FLEXFEC-03'])

interface CodecSummary {
  name: string
  profiles: number
}

function readVideoCodecs(): { primary: CodecSummary[]; resilience: string[]; error?: string } {
  try {
    const caps = RtpTransceiver.getCapabilities('video')
    const counts = new Map<string, number>()
    for (const c of caps) {
      const name = (c.mimeType.split('/')[1] ?? c.mimeType).toUpperCase()
      counts.set(name, (counts.get(name) ?? 0) + 1)
    }
    const primary: CodecSummary[] = []
    const resilience: string[] = []
    for (const [name, profiles] of counts) {
      if (RESILIENCE.has(name)) resilience.push(name)
      else primary.push({ name, profiles })
    }
    const rank = (n: string) => {
      const i = CODEC_ORDER.indexOf(n)
      return i === -1 ? CODEC_ORDER.length : i
    }
    primary.sort((a, b) => rank(a.name) - rank(b.name) || a.name.localeCompare(b.name))
    return { primary, resilience }
  } catch (err) {
    return { primary: [], resilience: [], error: err instanceof Error ? err.message : String(err) }
  }
}

export function AudioDiagnosticsScreen() {
  const insets = useSafeAreaInsets()
  const { routes, selectRoute, refresh } = useAudioRoute()
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([])
  const [debugStats, setDebugStats] = useState<WebRTCDebugStats>(() => WebRTCDebug.getStats())
  const [compatStatus, setCompatStatus] = useState<string>('Not run yet')
  const [compatPass, setCompatPass] = useState<boolean | undefined>(undefined)
  const [codecs, setCodecs] = useState(() => readVideoCodecs())

  const reloadAll = useCallback(async () => {
    refresh()
    setDebugStats(WebRTCDebug.getStats())
    setCodecs(readVideoCodecs())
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

  const deviceLabel = Platform.OS === 'ios' ? 'iPhone 15' : 'Galaxy S24 Ultra'
  const leakFree =
    debugStats.activePeerConnections === 0 &&
    debugStats.activeVideoTracks === 0 &&
    debugStats.activeAudioTracks === 0 &&
    debugStats.activeDataChannels === 0

  return (
    <ScrollView layout={{ flex: 1 }} style={{ background: THEME.bg }} showsVerticalScrollIndicator={false}>
      <ScrollViewContent
        layout={{
          paddingTop: insets.top + 12,
          paddingBottom: insets.bottom + 36,
          paddingHorizontal: 16,
          gap: 14,
        }}
      >
        <ScreenHeader
          eyebrow={deviceLabel.toUpperCase()}
          title="Diagnostics"
          subtitle={debugStats.platformEngine}
          badge={`Chromium ${debugStats.chromiumMilestone}`}
          badgeColor={THEME.cyan}
        />

        {/* Negotiable video codecs */}
        <SectionCard
          eyebrow="RTP CAPABILITIES"
          title="Negotiable video codecs"
          subtitle="RtpTransceiver.getCapabilities('video') — the real Chromium hardware + software stack"
          rightBadge={`${codecs.primary.length} CODECS`}
          rightBadgeColor={THEME.purple}
        >
          {codecs.error !== undefined ? (
            <Text fontSize={TYPE.caption} color={THEME.red}>
              {codecs.error}
            </Text>
          ) : null}
          <View layout={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
            {codecs.primary.map((c) => {
              const meta = CODEC_META[c.name] ?? { color: THEME.textSecondary, note: 'Codec' }
              return (
                <View
                  key={c.name}
                  style={{ background: withAlpha(meta.color, 0x55), cornerRadius: 16 }}
                  layout={{ padding: 1, minWidth: 96, flexGrow: 1 }}
                >
                  <View
                    style={{ background: withAlpha(meta.color, 0x1c), cornerRadius: 15 }}
                    layout={{ paddingHorizontal: 12, paddingVertical: 10, gap: 2 }}
                  >
                    <View layout={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                      <Dot color={meta.color} size={7} />
                      <Text fontSize={18} fontWeight="bold" color={THEME.textPrimary}>
                        {c.name}
                      </Text>
                    </View>
                    <Text fontSize={TYPE.micro} fontWeight="medium" color={THEME.textSecondary} numberOfLines={1}>
                      {`${meta.note} · ${c.profiles} ${c.profiles === 1 ? 'profile' : 'profiles'}`}
                    </Text>
                  </View>
                </View>
              )
            })}
          </View>
          {codecs.resilience.length > 0 ? (
            <View layout={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 6 }}>
              <Eyebrow label="RESILIENCE" />
              {codecs.resilience.map((r) => (
                <StatusPill key={r} label={r} color={THEME.textSecondary} />
              ))}
            </View>
          ) : null}
        </SectionCard>

        <SectionCard
          eyebrow="MEMORY"
          title="Resource leak inspector"
          subtitle="Native HybridObject counters drop immediately on .close() / .stop()"
          rightBadge={leakFree ? 'CLEAN' : 'ACTIVE'}
          rightBadgeColor={leakFree ? THEME.green : THEME.cyan}
        >
          <View layout={{ flexDirection: 'row', gap: 8 }}>
            <MetricTile
              label="PEERS"
              value={`${debugStats.activePeerConnections}`}
              accent={debugStats.activePeerConnections === 0 ? THEME.green : THEME.cyan}
            />
            <MetricTile label="VIDEO TRK" value={`${debugStats.activeVideoTracks}`} />
            <MetricTile label="AUDIO TRK" value={`${debugStats.activeAudioTracks}`} />
          </View>
          <View layout={{ flexDirection: 'row', gap: 8 }}>
            <MetricTile label="DATA CH" value={`${debugStats.activeDataChannels}`} />
            <MetricTile label="VIDEO VIEWS" value={`${debugStats.activeVideoViews}`} />
          </View>
          <ActionButton
            compact
            label="Refresh counters, codecs & devices"
            onPress={() => {
              reloadAll().catch(() => {})
            }}
          />
        </SectionCard>

        <SectionCard
          eyebrow="AUDIO"
          title="Session & routes"
          subtitle="First-class output routing with Voice AI and Video Call presets"
        >
          <View layout={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
            {routes.map((route) => (
              <ActionButton
                key={route.id}
                compact
                label={route.name}
                tone={route.isActive ? 'primary' : 'neutral'}
                onPress={() => {
                  selectRoute(route.kind).catch(() => {})
                }}
              />
            ))}
          </View>
          <View layout={{ flexDirection: 'row', gap: 8 }}>
            <ActionButton
              compact
              fill
              label="Voice AI preset"
              onPress={() => {
                AudioSession.configure({ mode: 'voice-chat', defaultToSpeaker: true }).catch(() => {})
              }}
            />
            <ActionButton
              compact
              fill
              label="Video Call preset"
              onPress={() => {
                AudioSession.configure({ mode: 'video-chat', defaultToSpeaker: true }).catch(() => {})
              }}
            />
          </View>
        </SectionCard>

        <SectionCard
          eyebrow="WEB-COMPAT"
          title="W3C RTCPeerConnection shim"
          subtitle="Drop-in for OpenAI Realtime, Gemini Live, mediasoup, Cloudflare Calls"
          rightBadge={compatPass === undefined ? 'READY' : compatPass ? 'PASS' : 'FAIL'}
          rightBadgeColor={compatPass === undefined ? THEME.textMuted : compatPass ? THEME.green : THEME.red}
        >
          <View style={{ background: THEME.surfaceSunken, cornerRadius: 14 }} layout={{ padding: 12 }}>
            <Text
              fontSize={TYPE.caption}
              fontWeight="medium"
              color={compatPass === undefined ? THEME.textSecondary : compatPass ? THEME.green : THEME.red}
            >
              {compatStatus}
            </Text>
          </View>
          <ActionButton
            label="Run W3C Compat Self-Test"
            tone="primary"
            onPress={() => {
              runWebCompatCheck().catch(() => {})
            }}
          />
        </SectionCard>

        <SectionCard
          eyebrow="HARDWARE"
          title={`Capture devices (${devices.length})`}
          subtitle="AVCaptureDevice (iOS) · Camera2 & AudioManager (Android)"
        >
          <View style={{ background: THEME.surfaceSunken, cornerRadius: 14 }} layout={{ paddingVertical: 4 }}>
            {devices.map((d, i) => (
              <View key={`${d.kind}-${d.deviceId}`}>
                {i > 0 ? <View style={{ background: THEME.hairline }} layout={{ height: 1, marginLeft: 12 }} /> : null}
                <View
                  layout={{
                    paddingHorizontal: 12,
                    paddingVertical: 9,
                    flexDirection: 'row',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    gap: 8,
                  }}
                >
                  <View layout={{ flex: 1, gap: 2 }}>
                    <Text fontSize={13} fontWeight="semibold" color={THEME.textPrimary} numberOfLines={1}>
                      {d.label}
                    </Text>
                    <Text fontSize={10} color={THEME.textMuted} numberOfLines={1}>
                      {d.deviceId}
                    </Text>
                  </View>
                  <StatusPill
                    label={d.facing ? `${d.kind} · ${d.facing}` : d.kind}
                    color={d.kind === 'videoinput' ? THEME.cyan : THEME.purple}
                  />
                </View>
              </View>
            ))}
          </View>
        </SectionCard>
      </ScrollViewContent>
    </ScrollView>
  )
}
