import { useEffect, useState } from 'react'
import { View } from 'nitro-ui-renderer'
import type { AudioRoute } from 'nitro-ui-webrtc'
import type { NoiseSuppressionStats } from 'nitro-ui-webrtc-noise-suppression'
import { ATTENUATION_PRESETS, POST_FILTERS, setDenoise, type Denoise } from '../audio/denoise'
import { Badge, Banner, Body, Chain, Chip, Mono, Rule, Segmented, SettingRow, StatStrip, Title, Toggle } from '../ui/kit'
import { color } from '../ui/theme'
import type { CallSession, CallState } from './CallSession'
import { grouped } from './stats'

/** The suppressor's counters, read twice a second while one is attached. */
export function useDenoiseStats(denoise: Denoise, watching: boolean): NoiseSuppressionStats | undefined {
  const [stats, setStats] = useState<NoiseSuppressionStats | undefined>(undefined)
  const { attached, readStats } = denoise
  useEffect(() => {
    if (!attached || !watching) {
      setStats(undefined)
      return
    }
    const read = () => setStats(readStats())
    read()
    const timer = setInterval(read, 500)
    return () => clearInterval(timer)
  }, [attached, watching, readStats])
  return stats
}

/** The limit, the post-filter and the live counters. Shared by the call and the screen share. */
export function DenoiseControls({ denoise }: { denoise: Denoise }) {
  const { settings, support } = denoise
  const stats = useDenoiseStats(denoise, true)
  const preset = ATTENUATION_PRESETS.find((entry) => entry.db === settings.attenuationDb) ?? ATTENUATION_PRESETS[1]
  const filter = POST_FILTERS.find((entry) => entry.beta === settings.postFilterBeta) ?? POST_FILTERS[1]

  if (!support.usable) return <Banner kind="note">{support.reason ?? 'Neural noise suppression is not available in this build.'}</Banner>

  return (
    <View layout={{ gap: 10 }}>
      <View layout={{ gap: 6 }}>
        <View layout={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
          <Title size={14}>Most it may remove</Title>
          <Mono size={12} tone={color.muted}>{`${preset.db} dB`}</Mono>
        </View>
        <Segmented
          fill
          options={ATTENUATION_PRESETS}
          value={preset.value}
          onChange={(value) => setDenoise({ attenuationDb: ATTENUATION_PRESETS.find((entry) => entry.value === value)?.db ?? 40 })}
        />
        <Body size={12.5}>{preset.note}</Body>
      </View>
      <View layout={{ height: 40, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
        <Title size={14}>Post-filter beta</Title>
        <Segmented
          options={POST_FILTERS}
          value={filter.value}
          onChange={(value) => setDenoise({ postFilterBeta: POST_FILTERS.find((entry) => entry.value === value)?.beta ?? 0.02 })}
        />
      </View>
      <StatStrip
        items={[
          { label: 'processed', value: stats !== undefined ? grouped(stats.processedFrames) : '—' },
          { label: 'bypassed', value: stats !== undefined ? grouped(stats.bypassedFrames) : '—' },
          { label: 'local SNR', value: stats !== undefined && stats.processedFrames > 0 ? `${stats.lastLocalSnrDb.toFixed(1)} dB` : '—' },
          { label: 'per frame', value: stats !== undefined && stats.processedFrames > 0 ? `${Math.round(stats.averageProcessTimeUs)} µs` : '—' },
        ]}
      />
      {stats !== undefined && stats.errorFrames > 0 ? (
        <Banner>{`${grouped(stats.errorFrames)} frames came back unusable and were sent as captured.`}</Banner>
      ) : null}
    </View>
  )
}

/**
 * What happens to the microphone before the encoder, and where the call's
 * sound comes out. The switch bypasses the model on the live suppressor, so it
 * takes effect mid-call with nothing renegotiated.
 */
export function AudioPanel({
  denoise,
  call,
  session,
  routes,
  onRoute,
}: {
  denoise: Denoise
  call: CallState
  session: CallSession
  /** From `AudioSession.getAvailableRoutes()`, kept current by its route change listener. */
  routes: readonly AudioRoute[]
  onRoute: (route: AudioRoute) => void
}) {
  const { support, settings, attached } = denoise
  const running = attached && settings.enabled

  return (
    <View layout={{ gap: 12 }}>
      <View layout={{ gap: 8 }}>
        <View layout={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
          <View layout={{ flex: 1, gap: 3 }}>
            <Title size={16}>Neural denoise</Title>
            <Badge signal={!support.usable ? 'off' : running ? 'live' : 'ready'}>
              {!support.usable ? 'DeepFilterNet3 unavailable' : running ? 'DeepFilterNet3 running' : 'DeepFilterNet3 ready'}
            </Badge>
          </View>
          <Toggle value={support.usable && settings.enabled} disabled={!support.usable} onChange={(enabled) => setDenoise({ enabled })} />
        </View>
        <Chain
          stages={[
            { name: 'Mic', state: 'idle' },
            { name: 'Echo cancel', state: 'on' },
            { name: 'DeepFilterNet3', state: !support.usable ? 'off' : running ? 'on' : 'idle' },
            { name: 'Opus', state: 'idle' },
          ]}
        />
        {support.usable ? (
          <Body size={12.5}>
            {running
              ? "Chromium's own suppressor is off for this microphone, so the switch is a true before and after."
              : 'Bypassed. The far end hears the microphone as echo cancellation left it.'}
          </Body>
        ) : null}
        {denoise.problem !== undefined ? <Banner>{denoise.problem}</Banner> : null}
      </View>

      <DenoiseControls denoise={denoise} />

      <Rule />
      <View layout={{ gap: 8 }}>
        <Title size={14}>{routes.length === 1 ? 'Sound comes out of' : `Sound comes out of one of ${routes.length}`}</Title>
        {routes.length === 0 ? (
          <Body size={13}>The system has not reported an output yet.</Body>
        ) : (
          <View layout={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
            {routes.map((route) => (
              <Chip key={route.id} label={route.name} selected={route.isActive} onPress={() => onRoute(route)} />
            ))}
          </View>
        )}
      </View>

      {call.phase === 'calling' && call.loopback ? (
        <>
          <Rule />
          <SettingRow tight title="Hear the far end" note="Your own voice after it was encoded, sent and decoded. Use headphones.">
            <Toggle value={call.monitor} onChange={(monitor) => session.setMonitor(monitor)} />
          </SettingRow>
        </>
      ) : null}
    </View>
  )
}
