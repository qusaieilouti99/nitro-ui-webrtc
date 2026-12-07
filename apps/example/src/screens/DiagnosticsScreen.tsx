import { useEffect, useRef, useState, type ReactNode } from 'react'
import { ScrollView, ScrollViewContent, View } from 'nitro-ui-renderer'
import {
  MediaDevices,
  RtpTransceiver,
  WebRTCDebug,
  type MediaDeviceInfo,
  type MediaPermissions,
  type RtpCodecCapability,
  type WebRTCDebugStats,
} from 'nitro-ui-webrtc'
import { useAudioRoute } from 'nitro-ui-webrtc/hooks'
import { runSanityCheck, STEPS, type CheckResult, type StepState } from '../diagnostics/sanityCheck'
import { Leg } from '../messages/parts'
import { BackRow, Body, Button, Display, Label, Mono, Rule } from '../ui/kit'
import { color } from '../ui/theme'
import { usePagePadding } from '../ui/usePagePadding'

/** How often the native handle counts are read. Reading them is a cheap synchronous call. */
const COUNT_MS = 250

/** The five things the native side counts, in the order a call creates them. */
const HANDLES: readonly { key: keyof WebRTCDebugStats; label: string }[] = [
  { key: 'activePeerConnections', label: 'Peer connections' },
  { key: 'activeDataChannels', label: 'Data channels' },
  { key: 'activeVideoTracks', label: 'Video tracks' },
  { key: 'activeAudioTracks', label: 'Audio tracks' },
  { key: 'activeVideoViews', label: 'Video views' },
]

const WAITING: readonly StepState[] = STEPS.map(() => ({ status: 'waiting' }))

function readStats(): WebRTCDebugStats | undefined {
  try {
    return WebRTCDebug.getStats()
  } catch {
    return undefined
  }
}

/** The native counts, read on a timer. A new object is kept only when a number moved. */
function useDebugStats(): WebRTCDebugStats | undefined {
  const [stats, setStats] = useState(readStats)
  useEffect(() => {
    const timer = setInterval(() => {
      const next = readStats()
      setStats((current) =>
        current !== undefined && next !== undefined && HANDLES.every(({ key }) => current[key] === next[key]) ? current : next
      )
    }, COUNT_MS)
    return () => clearInterval(timer)
  }, [])
  return stats
}

/** `video/H264` becomes `H264`. */
function codecName(capability: RtpCodecCapability): string {
  return capability.mimeType.slice(capability.mimeType.indexOf('/') + 1)
}

/**
 * Chromium lists a codec once per profile. This names each codec once, in
 * Chromium's order, with a count where there is more than one profile:
 * `H264 ×4 · VP8 · VP9 ×2 · AV1`.
 */
function codecLine(capabilities: readonly RtpCodecCapability[]): string {
  const profiles = new Map<string, number>()
  for (const capability of capabilities) {
    const name = codecName(capability)
    profiles.set(name, (profiles.get(name) ?? 0) + 1)
  }
  return [...profiles].map(([name, count]) => (count > 1 ? `${name} ×${count}` : name)).join(' · ')
}

/** The video codecs for one direction, without the repair formats Chromium lists beside them. */
function readCodecs(direction: 'send' | 'receive'): readonly RtpCodecCapability[] {
  try {
    const all = direction === 'send' ? RtpTransceiver.getSenderCapabilities('video') : RtpTransceiver.getReceiverCapabilities('video')
    return all.filter((capability) => !/^(rtx|red|ulpfec|flexfec-03)$/i.test(codecName(capability)))
  } catch {
    return []
  }
}

/** 1234.5 becomes "1,235 ms". */
function milliseconds(ms: number): string {
  return `${String(Math.round(ms)).replace(/\B(?=(\d{3})+(?!\d))/g, ',')} ms`
}

/**
 * The test bench: what the native side is holding right now, a loopback that
 * exercises the whole stack in a few hundred milliseconds, and what this
 * device can encode, decode, play through and capture from.
 */
export function DiagnosticsScreen() {
  const page = usePagePadding(8, 32)
  const stats = useDebugStats()
  const { routes } = useAudioRoute()

  const [steps, setSteps] = useState(WAITING)
  const [running, setRunning] = useState(false)
  const [result, setResult] = useState<CheckResult | undefined>(undefined)
  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])

  const run = () => {
    if (running) return
    setRunning(true)
    setResult(undefined)
    setSteps(WAITING)
    // The check closes what it opened even if this screen is left while it runs.
    runSanityCheck((index, state) => {
      if (mounted.current) setSteps((current) => current.map((step, i) => (i === index ? state : step)))
    })
      .then((outcome) => {
        if (mounted.current) setResult(outcome)
      })
      .catch(() => {})
      .finally(() => {
        if (mounted.current) setRunning(false)
      })
  }

  const [sendCodecs] = useState(() => readCodecs('send'))
  const [receiveCodecs] = useState(() => readCodecs('receive'))

  // Cameras and microphones, read again whenever the audio routes change under us.
  const [devices, setDevices] = useState<readonly MediaDeviceInfo[] | undefined>(undefined)
  const [permissions, setPermissions] = useState<MediaPermissions | undefined>(undefined)
  useEffect(() => {
    let left = false
    MediaDevices.enumerateDevices()
      .then((found) => {
        if (!left) setDevices(found)
      })
      .catch(() => {
        if (!left) setDevices([])
      })
    MediaDevices.checkPermissions()
      .then((granted) => {
        if (!left) setPermissions(granted)
      })
      .catch(() => {})
    return () => {
      left = true
    }
  }, [routes])

  const failedAt = steps.findIndex((step) => step.status === 'failed')

  return (
    <ScrollView style={{ background: color.paper }} showsVerticalScrollIndicator={false} contentInsetAdjustmentBehavior="never">
      <ScrollViewContent layout={page}>
        <BackRow />
        <View layout={{ gap: 10, paddingTop: 12, paddingBottom: 24 }}>
          <Display>Diagnostics</Display>
          <Body>What the native side is holding right now, and a loopback that proves the stack from end to end.</Body>
        </View>

        <Rule marks />
        <Section title="Native handles" aside={stats !== undefined ? `Chromium ${stats.chromiumMilestone}` : undefined}>
          {stats === undefined ? (
            <Body>The native module did not answer.</Body>
          ) : (
            <>
              <View layout={{ gap: 18 }}>
                <View layout={{ flexDirection: 'row', gap: 12 }}>
                  {HANDLES.slice(0, 3).map(({ key, label }) => (
                    <Figure key={key} value={stats[key] as number} label={label} />
                  ))}
                </View>
                <View layout={{ flexDirection: 'row', gap: 12 }}>
                  {HANDLES.slice(3).map(({ key, label }) => (
                    <Figure key={key} value={stats[key] as number} label={label} />
                  ))}
                  <View layout={{ flex: 1 }} />
                </View>
              </View>
              <View layout={{ gap: 6 }}>
                <Body size={13}>
                  Read four times a second. A handle stays counted until it is closed, stopped or garbage collected.
                </Body>
                <Body size={13}>
                  {stats.supportsNativeFrameEncryption
                    ? 'This build links frame encryption hooks, so audio and video can be sealed.'
                    : 'This build links stock Chromium: messages can be sealed, audio and video cannot.'}
                </Body>
                <Body size={13}>
                  {stats.supportsNativeAudioProcessing
                    ? 'This build links NitroAudioBridge (NWA1) hooks for post-AEC neural noise suppression.'
                    : 'This build does not include NitroAudioBridge (NWA1) hooks yet; standard Chromium audio processing is active.'}
                </Body>
              </View>
            </>
          )}
        </Section>

        <Rule marks />
        <Section title="Loopback check" aside={running ? 'Running' : result === undefined ? undefined : result.passed ? 'Passed' : 'Failed'}>
          <Body>
            Two real peer connections on this phone and a DataChannel between them. No camera, no microphone, no network
            beyond this device.
          </Body>
          <View layout={{ flexDirection: 'row' }}>
            <Button
              label={running ? 'Running…' : result === undefined ? 'Run loopback check' : 'Run it again'}
              disabled={running}
              onPress={run}
            />
          </View>

          <View>
            {STEPS.map((title, index) => (
              <View key={title}>
                <Rule />
                <StepRow number={index + 1} title={title} state={steps[index]} />
              </View>
            ))}
            <Rule />
          </View>

          {result !== undefined ? (
            <Body tone={result.passed ? color.ink : color.danger} weight="medium">
              {result.passed
                ? `Passed in ${milliseconds(result.totalMs)}. Nothing was left behind.`
                : failedAt === STEPS.length - 1
                  ? `Failed after ${milliseconds(result.totalMs)}: ${result.left.peerConnections} peer connections and ${result.left.dataChannels} data channels leaked.`
                  : `Failed at step ${failedAt + 1} after ${milliseconds(result.totalMs)}.`}
            </Body>
          ) : null}
        </Section>

        <Rule marks />
        <Section title="This device">
          <View layout={{ gap: 12 }}>
            <Leg label={`Encodes · ${sendCodecs.length}`}>
              <Mono>{sendCodecs.length > 0 ? codecLine(sendCodecs) : 'No video codecs reported.'}</Mono>
            </Leg>
            <Leg label={`Decodes · ${receiveCodecs.length}`}>
              <Mono>{receiveCodecs.length > 0 ? codecLine(receiveCodecs) : 'No video codecs reported.'}</Mono>
            </Leg>
          </View>

          <Rule />
          <View layout={{ gap: 8 }}>
            <Label>{routes.length === 1 ? 'Audio routes · 1' : `Audio routes · ${routes.length}`}</Label>
            {routes.length === 0 ? (
              <Body size={13}>The system has not reported an audio route.</Body>
            ) : (
              routes.map((route) => <Entry key={route.id} name={route.name} detail={route.kind} marked={route.isActive} />)
            )}
          </View>

          <Rule />
          <View layout={{ gap: 8 }}>
            <Label>{devices === undefined ? 'Capture devices' : `Capture devices · ${devices.length}`}</Label>
            {devices === undefined ? (
              <Body size={13}>Asking the system…</Body>
            ) : devices.length === 0 ? (
              <Body size={13}>The system did not report a camera or a microphone.</Body>
            ) : (
              devices.map((device) => (
                <Entry
                  key={`${device.kind}/${device.deviceId}`}
                  name={device.label.length > 0 ? device.label : device.deviceId}
                  detail={device.facing !== undefined ? `${device.kind} · ${device.facing}` : device.kind}
                />
              ))
            )}
            {permissions !== undefined ? (
              <Body size={13}>{`Camera permission: ${permissions.camera}. Microphone permission: ${permissions.microphone}.`}</Body>
            ) : null}
          </View>
        </Section>
      </ScrollViewContent>
    </ScrollView>
  )
}

/** A titled block between two marked rules. `aside` is a mono readout level with the title. */
function Section({ title, aside, children }: { title: string; aside?: string; children: ReactNode }) {
  return (
    <View layout={{ paddingVertical: 20, gap: 14 }}>
      <View layout={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
        <Display size={24}>{title}</Display>
        {aside !== undefined ? (
          <View layout={{ flexShrink: 1 }}>
            <Label>{aside}</Label>
          </View>
        ) : null}
      </View>
      {children}
    </View>
  )
}

/** One native count, set large. It turns orange while something is alive. */
function Figure({ value, label }: { value: number; label: string }) {
  return (
    <View layout={{ flex: 1 }}>
      <Display size={36} tone={value > 0 ? color.accentText : color.ink}>
        {String(value)}
      </Display>
      {/* The serif's descender space would otherwise leave the caption adrift of its numeral. */}
      <View layout={{ marginTop: -4 }}>
        <Label lines={2}>{label}</Label>
      </View>
    </View>
  )
}

/** One step of the check: its number, what it does, and how it went. */
function StepRow({ number, title, state }: { number: number; title: string; state: StepState }) {
  const idle = state.status === 'waiting' || state.status === 'skipped'
  const readout =
    state.status === 'passed'
      ? milliseconds(state.ms)
      : state.status === 'failed'
        ? 'Failed'
        : state.status === 'running'
          ? 'Running'
          : state.status === 'skipped'
            ? 'Skipped'
            : '—'
  return (
    <View layout={{ flexDirection: 'row', gap: 12, paddingVertical: 10 }}>
      <View layout={{ width: 20, paddingTop: 3 }}>
        <Label tone={state.status === 'running' ? color.accentText : color.muted}>{`0${number}`}</Label>
      </View>
      <View layout={{ flex: 1, gap: 2 }}>
        <Body tone={idle ? color.muted : color.ink}>{title}</Body>
        {state.status === 'passed' ? <Body size={13}>{state.note}</Body> : null}
        {state.status === 'failed' ? (
          <Body size={13} tone={color.danger}>
            {state.reason}
          </Body>
        ) : null}
      </View>
      <View layout={{ paddingTop: 3 }}>
        <Label tone={state.status === 'failed' ? color.danger : state.status === 'running' ? color.accentText : color.muted}>
          {readout}
        </Label>
      </View>
    </View>
  )
}

/** A named thing the system reported, with its kind. The square marks the one in use. */
function Entry({ name, detail, marked = false }: { name: string; detail: string; marked?: boolean }) {
  return (
    <View layout={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
      <View layout={{ flexShrink: 1 }}>
        <Body tone={color.ink} lines={1}>
          {name}
        </Body>
      </View>
      <View layout={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
        {marked ? <View style={{ background: color.accent }} layout={{ width: 4, height: 4 }} /> : null}
        <Label>{detail}</Label>
      </View>
    </View>
  )
}
