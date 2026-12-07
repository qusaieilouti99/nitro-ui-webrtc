import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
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
import { ScreenCapture } from 'nitro-ui-webrtc-screen'
import { benchmarkDenoise, denoiseSupport, type DenoiseBenchmark } from '../audio/denoise'
import { runSanityCheck, STEPS, type CheckResult, type StepState } from '../diagnostics/sanityCheck'
import { runWebCompatCheck, W3C_STEPS } from '../diagnostics/webCompatCheck'
import { segmentationName, studioCapabilities } from '../studio/studio'
import { BackRow, Badge, Banner, Body, Button, Display, Dot, Mono, Rule, Section, Title, type Signal } from '../ui/kit'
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

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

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

/** What the screen package can do on this device, asked once. */
function readScreen(): { picture: boolean; sound: boolean } {
  let picture = false
  let sound = false
  try {
    picture = ScreenCapture.isSupported()
  } catch {}
  try {
    sound = ScreenCapture.isAudioCaptureSupported()
  } catch {}
  return { picture, sound }
}

/** `video/H264` becomes `H264`. */
function codecName(capability: RtpCodecCapability): string {
  return capability.mimeType.slice(capability.mimeType.indexOf('/') + 1)
}

/**
 * Chromium lists a codec once per profile. This names each codec once, in
 * Chromium's order, with a count where there is more than one profile:
 * `H264 ×4  VP8  VP9 ×2  AV1`.
 */
function codecLine(capabilities: readonly RtpCodecCapability[]): string {
  const profiles = new Map<string, number>()
  for (const capability of capabilities) {
    const name = codecName(capability)
    profiles.set(name, (profiles.get(name) ?? 0) + 1)
  }
  return [...profiles].map(([name, count]) => (count > 1 ? `${name} ×${count}` : name)).join('   ')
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

interface Check {
  steps: readonly StepState[]
  running: boolean
  result: CheckResult | undefined
  start: () => void
}

/**
 * Runs a stepped check and keeps its progress. The check closes what it opened
 * even if this screen is left while it runs: only the reporting stops.
 */
function useCheck(titles: readonly string[], run: (report: (step: number, state: StepState) => void) => Promise<CheckResult>): Check {
  const waiting = useRef<readonly StepState[]>(titles.map(() => ({ status: 'waiting' }))).current
  const [steps, setSteps] = useState(waiting)
  const [running, setRunning] = useState(false)
  const [result, setResult] = useState<CheckResult | undefined>(undefined)
  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])

  const inFlight = useRef(false)
  const start = useCallback(() => {
    if (inFlight.current) return
    inFlight.current = true
    setRunning(true)
    setResult(undefined)
    setSteps(waiting)
    run((index, state) => {
      if (mounted.current) setSteps((current) => current.map((step, i) => (i === index ? state : step)))
    })
      .then((outcome) => {
        if (mounted.current) setResult(outcome)
      })
      .catch(() => {})
      .finally(() => {
        inFlight.current = false
        if (mounted.current) setRunning(false)
      })
  }, [run, waiting])

  return { steps, running, result, start }
}

/**
 * The test bench: which parts of the stack this build links, what the native
 * side is holding right now, two loopbacks that exercise it end to end, and
 * what this device can encode, decode, play through and capture from.
 */
export function DiagnosticsScreen() {
  const page = usePagePadding(8, 32)
  const stats = useDebugStats()
  const { routes } = useAudioRoute()

  const [video] = useState(studioCapabilities)
  const [noise] = useState(denoiseSupport)
  const [screen] = useState(readScreen)

  const loopback = useCheck(STEPS, runSanityCheck)
  const w3c = useCheck(W3C_STEPS, runWebCompatCheck)
  // Both checks count native handles before and after, so they take turns.
  const busy = loopback.running || w3c.running

  // One suppressor, 300 frames, off the audio thread: what a frame costs on this phone.
  const [timing, setTiming] = useState(false)
  const timingRef = useRef(false)
  const [benchmark, setBenchmark] = useState<DenoiseBenchmark | undefined>(undefined)
  const [benchmarkProblem, setBenchmarkProblem] = useState<string | undefined>(undefined)
  const here = useRef(true)
  useEffect(() => {
    here.current = true
    return () => {
      here.current = false
    }
  }, [])
  const timeDenoise = () => {
    if (timingRef.current) return
    timingRef.current = true
    setTiming(true)
    setBenchmarkProblem(undefined)
    benchmarkDenoise(300, () => !here.current)
      .then((measured) => {
        if (here.current) setBenchmark(measured)
      })
      .catch((error) => {
        if (here.current) setBenchmarkProblem(describe(error))
      })
      .finally(() => {
        timingRef.current = false
        if (here.current) setTiming(false)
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

  const w3cSignal: Signal = w3c.result === undefined ? 'ready' : w3c.result.passed ? 'live' : 'problem'

  return (
    <ScrollView style={{ background: color.paper }} showsVerticalScrollIndicator={false} contentInsetAdjustmentBehavior="never">
      <ScrollViewContent layout={page}>
        <BackRow />
        <View layout={{ gap: 10, paddingTop: 12, paddingBottom: 24 }}>
          <Display>Diagnostics</Display>
          <Body>
            Which parts of the stack this build links, what the native side is holding right now, and two loopbacks that
            prove it from end to end.
          </Body>
        </View>

        <Rule marks />
        <Section title="The stack" aside={<Mono size={12} tone={color.muted}>7 packages</Mono>}>
          <View>
            <Rule />
            <Package name="nitro-ui-webrtc">
              {stats === undefined ? (
                <Badge signal="problem">The native module did not answer</Badge>
              ) : (
                <>
                  <Badge signal="ready">{`Chromium ${stats.chromiumMilestone}`}</Badge>
                  <Badge signal="ready">{stats.platformEngine}</Badge>
                </>
              )}
            </Package>
            <Rule />
            <Package name="nitro-ui-webrtc-view">
              <Badge signal={stats !== undefined && stats.activeVideoViews > 0 ? 'live' : 'ready'}>
                {stats !== undefined && stats.activeVideoViews > 0 ? `${stats.activeVideoViews} views drawing` : 'RTCVideoView'}
              </Badge>
              <Badge signal="ready">Frame snapshots</Badge>
            </Package>
            <Rule />
            <Package name="nitro-ui-webrtc-processors">
              <Badge signal={video.supportsPersonSegmentation ? 'ready' : 'off'}>{segmentationName(video.segmentationBackend)}</Badge>
              <Badge signal={video.supportsGpuPipeline ? 'ready' : 'off'}>GPU pipeline</Badge>
              <Badge signal={video.supportsVirtualBackground ? 'ready' : 'off'}>Virtual background</Badge>
              <Badge signal={video.supportsLowLightEnhancement ? 'ready' : 'off'}>Low light</Badge>
              <Badge signal={video.supportsBeauty ? 'ready' : 'off'}>Touch-up</Badge>
            </Package>
            <Rule />
            <Package
              name="nitro-ui-webrtc-noise-suppression"
              below={
                <View layout={{ gap: 8 }}>
                  <View layout={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
                    <Button
                      compact
                      kind="outline"
                      label={timing ? 'Timing…' : benchmark === undefined ? 'Time processFrame()' : 'Time it again'}
                      disabled={timing || !noise.ready}
                      onPress={timeDenoise}
                    />
                    {benchmark !== undefined ? (
                      <View layout={{ flexShrink: 1 }}>
                        <Mono lines={1}>{`${Math.round(benchmark.microsPerFrame)} µs a frame`}</Mono>
                      </View>
                    ) : null}
                  </View>
                  {benchmark !== undefined ? (
                    <Body size={13}>
                      {`Mean of ${benchmark.frames} frames of 10 ms audio, ${benchmark.realtimeFactor >= 10 ? Math.round(benchmark.realtimeFactor) : benchmark.realtimeFactor.toFixed(1)} times faster than real time.`}
                    </Body>
                  ) : !noise.usable && noise.reason !== undefined ? (
                    <Body size={13}>{noise.reason}</Body>
                  ) : null}
                  {benchmarkProblem !== undefined ? <Banner>{benchmarkProblem}</Banner> : null}
                </View>
              }
            >
              <Badge signal={noise.hooks ? 'ready' : 'off'}>NWA1 audio hooks</Badge>
              <Badge signal={noise.ready ? 'ready' : 'off'}>{noise.backend === 'DeepFilterNet3' ? 'DeepFilterNet3' : 'No denoise backend'}</Badge>
            </Package>
            <Rule />
            <Package name="nitro-ui-webrtc-screen">
              <Badge signal={screen.picture ? 'ready' : 'off'}>Screen capture</Badge>
              <Badge signal={screen.sound ? 'ready' : 'off'}>Screen audio</Badge>
            </Package>
            <Rule />
            <Package name="nitro-ui-webrtc-e2ee">
              <Badge signal="ready">Sealed messages</Badge>
              <Badge signal={stats?.supportsNativeFrameEncryption === true ? 'ready' : 'off'}>Frame encryption hooks</Badge>
            </Package>
            <Rule />
            <Package name="nitro-ui-webrtc-web-compat">
              <Badge signal={w3cSignal}>
                {w3c.result === undefined
                  ? 'W3C API'
                  : w3c.result.passed
                    ? `W3C check passed in ${milliseconds(w3c.result.totalMs)}`
                    : 'W3C check failed'}
              </Badge>
            </Package>
            <Rule />
          </View>
          <Body size={13}>An ink mark is linked and ready. A hollow one is not in this build or not on this device.</Body>
        </Section>

        <Rule marks />
        <Section title="Native handles" aside={<Mono size={12} tone={color.muted}>read 4× a second</Mono>}>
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
              <Body size={13}>A handle stays counted until it is closed, stopped or garbage collected. Leave a call and these return to zero.</Body>
            </>
          )}
        </Section>

        <Rule marks />
        <Section title="Loopback check" aside={<Verdict check={loopback} />}>
          <Body>
            Two real peer connections on this phone and a DataChannel between them, through the native API. No camera, no
            microphone, no network beyond this device.
          </Body>
          <View layout={{ flexDirection: 'row' }}>
            <Button
              label={loopback.running ? 'Running…' : loopback.result === undefined ? 'Run loopback check' : 'Run it again'}
              disabled={busy}
              onPress={loopback.start}
            />
          </View>
          <Steps titles={STEPS} check={loopback} />
          <Outcome check={loopback} count={STEPS.length} />
        </Section>

        <Rule marks />
        <Section title="W3C check" aside={<Verdict check={w3c} />}>
          <Body>
            The same loopback written the way a web app writes it: browser class names, on-handlers, descriptions and
            candidates passed as JSON. It runs on nitro-ui-webrtc-web-compat alone.
          </Body>
          <View layout={{ flexDirection: 'row' }}>
            <Button
              label={w3c.running ? 'Running…' : w3c.result === undefined ? 'Run W3C check' : 'Run it again'}
              disabled={busy}
              onPress={w3c.start}
            />
          </View>
          <Steps titles={W3C_STEPS} check={w3c} mono />
          <Outcome check={w3c} count={W3C_STEPS.length} />
        </Section>

        <Rule marks />
        <Section title="This device">
          <View layout={{ gap: 12 }}>
            <Listing title="Encodes" count={sendCodecs.length}>
              <Mono>{sendCodecs.length > 0 ? codecLine(sendCodecs) : 'No video codecs reported.'}</Mono>
            </Listing>
            <Listing title="Decodes" count={receiveCodecs.length}>
              <Mono>{receiveCodecs.length > 0 ? codecLine(receiveCodecs) : 'No video codecs reported.'}</Mono>
            </Listing>
          </View>

          <Rule />
          <Listing title="Audio routes" count={routes.length}>
            {routes.length === 0 ? (
              <Body size={13}>The system has not reported an audio route.</Body>
            ) : (
              routes.map((route) => <Entry key={route.id} name={route.name} detail={route.kind} marked={route.isActive} />)
            )}
          </Listing>

          <Rule />
          <Listing title="Capture devices" count={devices?.length}>
            {devices === undefined ? (
              <Body size={13}>Asking the system…</Body>
            ) : devices.length === 0 ? (
              <Body size={13}>The system did not report a camera or a microphone.</Body>
            ) : (
              devices.map((device) => (
                <Entry
                  key={`${device.kind}/${device.deviceId}`}
                  name={device.label.length > 0 ? device.label : device.deviceId}
                  detail={device.facing !== undefined ? `${device.kind} ${device.facing}` : device.kind}
                />
              ))
            )}
            {permissions !== undefined ? (
              <Body size={13}>{`Camera permission: ${permissions.camera}. Microphone permission: ${permissions.microphone}.`}</Body>
            ) : null}
          </Listing>
        </Section>
      </ScrollViewContent>
    </ScrollView>
  )
}

/** One package: its name as it is installed, then what of it is present in this build. */
function Package({ name, children, below }: { name: string; children: ReactNode; below?: ReactNode }) {
  return (
    <View layout={{ paddingVertical: 12, gap: 8 }}>
      <Mono size={13}>{name}</Mono>
      <View layout={{ flexDirection: 'row', flexWrap: 'wrap', columnGap: 16, rowGap: 6 }}>{children}</View>
      {below}
    </View>
  )
}

/** Where a check stands, level with its title. */
function Verdict({ check }: { check: Check }) {
  if (check.running) return <Badge signal="live">Running</Badge>
  if (check.result === undefined) return null
  return <Badge signal={check.result.passed ? 'ready' : 'problem'}>{check.result.passed ? 'Passed' : 'Failed'}</Badge>
}

function Steps({ titles, check, mono = false }: { titles: readonly string[]; check: Check; mono?: boolean }) {
  return (
    <View>
      {titles.map((title, index) => (
        <View key={title}>
          <Rule />
          <StepRow number={index + 1} title={title} state={check.steps[index]} mono={mono} />
        </View>
      ))}
      <Rule />
    </View>
  )
}

/** The check's result in a sentence, once it has one. */
function Outcome({ check, count }: { check: Check; count: number }) {
  const result = check.result
  if (result === undefined) return null
  const failedAt = check.steps.findIndex((step) => step.status === 'failed')
  return (
    <Body tone={result.passed ? color.ink : color.danger} weight="medium">
      {result.passed
        ? `Passed in ${milliseconds(result.totalMs)}. Nothing was left behind.`
        : failedAt === count - 1 && (result.left.peerConnections > 0 || result.left.dataChannels > 0)
          ? `Failed after ${milliseconds(result.totalMs)}: ${result.left.peerConnections} peer connections and ${result.left.dataChannels} data channels leaked.`
          : `Failed at step ${failedAt + 1} after ${milliseconds(result.totalMs)}.`}
    </Body>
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
        <Body size={12.5} lines={2}>
          {label}
        </Body>
      </View>
    </View>
  )
}

/** One step of a check: its place in the order, what it does, and how it went. */
function StepRow({ number, title, state, mono }: { number: number; title: string; state: StepState; mono: boolean }) {
  const idle = state.status === 'waiting' || state.status === 'skipped'
  const readout =
    state.status === 'passed'
      ? milliseconds(state.ms)
      : state.status === 'failed'
        ? 'failed'
        : state.status === 'running'
          ? 'running'
          : state.status === 'skipped'
            ? 'skipped'
            : '—'
  return (
    <View layout={{ flexDirection: 'row', gap: 12, paddingVertical: 10 }}>
      <View layout={{ width: 14, paddingTop: 2 }}>
        <Mono size={12} tone={state.status === 'running' ? color.accentText : color.muted}>
          {String(number)}
        </Mono>
      </View>
      <View layout={{ flex: 1, gap: 2 }}>
        {mono ? (
          <Mono size={13} tone={idle ? color.muted : color.ink}>
            {title}
          </Mono>
        ) : (
          <Body tone={idle ? color.muted : color.ink}>{title}</Body>
        )}
        {state.status === 'passed' ? <Body size={13}>{state.note}</Body> : null}
        {state.status === 'failed' ? (
          <Body size={13} tone={color.danger}>
            {state.reason}
          </Body>
        ) : null}
      </View>
      <View layout={{ paddingTop: 2 }}>
        <Mono size={12} tone={state.status === 'failed' ? color.danger : state.status === 'running' ? color.accentText : color.muted}>
          {readout}
        </Mono>
      </View>
    </View>
  )
}

/** A titled list of things the system reported, with how many there are. */
function Listing({ title, count, children }: { title: string; count: number | undefined; children: ReactNode }) {
  return (
    <View layout={{ gap: 8 }}>
      <View layout={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
        <Title>{title}</Title>
        {count !== undefined ? (
          <Mono size={12} tone={color.muted}>
            {String(count)}
          </Mono>
        ) : null}
      </View>
      {children}
    </View>
  )
}

/** A named thing the system reported, with its kind. The orange mark is the one in use. */
function Entry({ name, detail, marked = false }: { name: string; detail: string; marked?: boolean }) {
  return (
    <View layout={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
      <View layout={{ flexShrink: 1 }}>
        <Body tone={color.ink} lines={1}>
          {name}
        </Body>
      </View>
      <View layout={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
        {marked ? <Dot signal="live" /> : null}
        <Mono size={12} tone={color.muted}>
          {detail}
        </Mono>
      </View>
    </View>
  )
}
