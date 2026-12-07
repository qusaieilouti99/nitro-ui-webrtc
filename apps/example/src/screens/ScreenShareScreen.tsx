import { useEffect, useMemo, useRef, useState } from 'react'
import { Platform } from 'nitro-ui-core'
import { Keyboard, ScrollView, ScrollViewContent, View, useKeyboardInset } from 'nitro-ui-renderer'
import { AudioSession, MediaDevices, type AudioTrack, type VideoTrack } from 'nitro-ui-webrtc'
import { useAudioLevel, useConnectionStats, usePeerConnectionState, useUserMedia } from 'nitro-ui-webrtc/hooks'
import { ScreenCapture, type ScreenCaptureStatus } from 'nitro-ui-webrtc-screen'
import { RTCVideoView, type VideoDimensions } from 'nitro-ui-webrtc-view'
import { denoiseSupport, microphoneConstraints, setDenoise, useDenoise } from '../audio/denoise'
import { clock } from '../call/stats'
import { useTrackLoopback } from '../screen/useTrackLoopback'
import {
  BackRow,
  Badge,
  Banner,
  Body,
  Button,
  Chain,
  Display,
  Dot,
  Field,
  LevelBars,
  Mono,
  Rule,
  Section,
  Segmented,
  SettingRow,
  Stage,
  StageTag,
  Title,
  Toggle,
} from '../ui/kit'
import { color, radius } from '../ui/theme'
import { usePagePadding } from '../ui/usePagePadding'
import { useTap } from '../ui/useTap'

const PICTURE = { width: 1280, height: 720, fps: 30 } as const

/** How loud the shared sound sits against the voice. 1 leaves it as captured. */
const GAINS = [
  { value: '0.25', label: '0.25×', gain: 0.25 },
  { value: '0.5', label: '0.5×', gain: 0.5 },
  { value: '1', label: '1.0×', gain: 1 },
  { value: '1.5', label: '1.5×', gain: 1.5 },
  { value: '2', label: '2.0×', gain: 2 },
] as const

type GainValue = (typeof GAINS)[number]['value']

/** Remembered while the app runs, so the ids are typed once. */
let lastAppGroup = ''
let lastExtension = ''

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** A track id is `ext-video-` and a UUID. The first eight hex digits are enough to tell two apart. */
function shortId(id: string): string {
  return /[0-9a-f]{8}/i.exec(id)?.[0] ?? id.slice(0, 8)
}

function audioSupported(): boolean {
  try {
    return ScreenCapture.isAudioCaptureSupported()
  } catch {
    return false
  }
}

/**
 * Adopts the capture's native track as a `VideoTrack`. It is the same kind of
 * object a camera gives, so it can be drawn, filtered and sent like one.
 */
function useScreenTrack(trackId: string | undefined): VideoTrack | undefined {
  const track = useMemo(() => {
    if (trackId === undefined) return undefined
    try {
      return MediaDevices.getVideoTrack(trackId)
    } catch {
      return undefined
    }
  }, [trackId])

  // `readyState` is read while rendering, so render again when the track ends.
  const [, setEnded] = useState(0)
  useEffect(() => {
    if (track === undefined) return
    const subscription = track.addOnEndedListener(() => setEnded((count) => count + 1))
    return () => subscription.remove()
  }, [track])

  return track
}

/**
 * The screen as a video track, and what the phone is playing mixed into the
 * microphone. The share is sent through a loopback on this phone, so the
 * picture and the mix on the far side are the real, encoded ones.
 *
 * Leaving the screen stops the capture, closes both connections, detaches the
 * noise suppressor, stops the microphone and gives the audio session back.
 */
export function ScreenShareScreen() {
  const keyboardInset = useKeyboardInset()
  const page = usePagePadding(8, 32, keyboardInset)
  const [status, setStatus] = useState<ScreenCaptureStatus>(() => ScreenCapture.getStatus())
  const [problem, setProblem] = useState<string | undefined>(undefined)
  const [elapsed, setElapsed] = useState(0)
  const [swapped, setSwapped] = useState(false)
  const [size, setSize] = useState<VideoDimensions | undefined>(undefined)

  const [canShareSound] = useState(audioSupported)
  const [shareSound, setShareSound] = useState(false)
  const [gain, setGain] = useState<GainValue>('1')
  const [soundMuted, setSoundMuted] = useState(false)
  const [includeMic, setIncludeMic] = useState(false)
  const [monitor, setMonitor] = useState(false)

  const [wholePhone, setWholePhone] = useState(false)
  const [appGroup, setAppGroup] = useState(lastAppGroup)
  const [extension, setExtension] = useState(lastExtension)

  const mounted = useRef(true)
  const cleanupRef = useRef({
    stopMic: () => {},
    closeDenoise: () => {},
    closeLoopback: () => {},
    audioSessionActive: false,
  })

  // Declared first so unmount tears down in strict order:
  // 1) stop screen capture (unregisters Mix 300), 2) stop mic track,
  // 3) detach + dispose noise suppressor, 4) close loopback PCs, 5) deactivate AudioSession.
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
      try {
        const state = ScreenCapture.getStatus().state
        if (state === 'capturing' || state === 'starting') ScreenCapture.stopCapture().catch(() => {})
      } catch {}
      cleanupRef.current.stopMic()
      cleanupRef.current.closeDenoise()
      cleanupRef.current.closeLoopback()
      if (cleanupRef.current.audioSessionActive) {
        cleanupRef.current.audioSessionActive = false
        AudioSession.setActive(false).catch(() => {})
      }
    }
  }, [])

  // The microphone the shared sound rides on. It is opened only when asked for.
  const neural = denoiseSupport().usable
  const constraints = useMemo(() => ({ enableAudio: true, audio: microphoneConstraints(neural) }) as const, [neural])
  const mic = useUserMedia({ constraints, autoStart: false })
  const { start: startMic, stop: stopMic } = mic
  const micTrack = mic.audioTrack
  const denoise = useDenoise(micTrack !== undefined)

  cleanupRef.current.stopMic = stopMic
  cleanupRef.current.closeDenoise = denoise.close

  useEffect(() => {
    if (!includeMic) return
    let left = false
    const begin = async () => {
      await AudioSession.configure({ mode: 'video-chat', defaultToSpeaker: true, allowBluetooth: true }).catch(() => {})
      if (left) return
      cleanupRef.current.audioSessionActive = true
      await AudioSession.setActive(true).catch(() => {})
      if (left) {
        cleanupRef.current.audioSessionActive = false
        await AudioSession.setActive(false).catch(() => {})
        return
      }
      await startMic()
    }
    begin().catch(() => {})
    return () => {
      left = true
      stopMic()
      cleanupRef.current.closeDenoise()
      cleanupRef.current.audioSessionActive = false
      AudioSession.setActive(false).catch(() => {})
    }
  }, [includeMic, startMic, stopMic])

  useEffect(() => {
    const subscription = ScreenCapture.addOnStatusChangeListener(setStatus)
    return () => {
      subscription.remove()
    }
  }, [])

  const sharing = status.state === 'capturing'
  const starting = status.state === 'starting'

  const track = useScreenTrack(sharing ? status.activeTrackId : undefined)
  const loopback = useTrackLoopback(track, micTrack, monitor)
  cleanupRef.current.closeLoopback = loopback.close
  const peer = usePeerConnectionState(loopback.connection)
  const stats = useConnectionStats(loopback.connection, 1000)
  const received = loopback.received
  const showReceived = swapped && received !== undefined
  const connected = peer.connectionState === 'connected'

  // A running clock gives the capture something that visibly moves.
  useEffect(() => {
    if (!sharing) return
    setElapsed(0)
    const timer = setInterval(() => setElapsed((seconds) => seconds + 1), 1000)
    return () => {
      clearInterval(timer)
      setSwapped(false)
      setSize(undefined)
      setSoundMuted(false)
    }
  }, [sharing])

  const systemWide = Platform.OS === 'ios' && wholePhone && appGroup.trim().length > 0 && extension.trim().length > 0
  const level = GAINS.find((entry) => entry.value === gain)?.gain ?? 1

  const toggle = () => {
    setProblem(undefined)
    Keyboard.dismiss({ animated: true }).catch(() => {})
    if (sharing) {
      ScreenCapture.stopCapture()
        .then(() => {
          if (mounted.current) setStatus(ScreenCapture.getStatus())
        })
        .catch(() => {})
      return
    }
    lastAppGroup = appGroup
    lastExtension = extension
    // A new capture always starts unmuted, at the level it is given.
    setSoundMuted(false)
    ScreenCapture.startCapture({
      ...PICTURE,
      captureAudio: shareSound && canShareSound,
      audioGain: level,
      ...(systemWide ? { appGroupId: appGroup.trim(), broadcastExtensionBundleId: extension.trim() } : {}),
    })
      .then((next) => {
        if (!mounted.current) {
          if (next.state === 'capturing' || next.state === 'starting') ScreenCapture.stopCapture().catch(() => {})
          return
        }
        setStatus(next)
      })
      .catch((error) => {
        if (mounted.current) setProblem(describe(error))
      })
  }

  const changeGain = (next: GainValue) => {
    setGain(next)
    if (!sharing) return
    try {
      ScreenCapture.setAudioGain(GAINS.find((entry) => entry.value === next)?.gain ?? 1)
    } catch (error) {
      setProblem(describe(error))
    }
  }

  const changeMuted = (muted: boolean) => {
    setSoundMuted(muted)
    if (!sharing) return
    try {
      ScreenCapture.setAudioMuted(muted)
    } catch (error) {
      setProblem(describe(error))
    }
  }

  const swap = useTap(() => setSwapped((value) => !value))
  const disclose = useTap(() => setWholePhone((open) => !open))

  const failure =
    problem ??
    (status.state === 'error' ? status.errorMessage : undefined) ??
    (sharing && track === undefined ? 'The capture is running, but its track could not be adopted.' : undefined) ??
    loopback.problem ??
    (includeMic && mic.error !== undefined ? `The microphone did not open. ${mic.error.message}` : undefined)

  const mixing = sharing && status.audioCaptured === true
  const cleaning = denoise.attached && denoise.settings.enabled

  return (
    <ScrollView style={{ background: color.paper }} showsVerticalScrollIndicator={false} contentInsetAdjustmentBehavior="never">
      <ScrollViewContent layout={page}>
        <BackRow />
        <View layout={{ gap: 14, paddingTop: 12, paddingBottom: 20 }}>
          <Display>Screen share</Display>

          <Stage height={300}>
            <RTCVideoView
              track={showReceived ? received : track}
              objectFit="contain"
              onVideoSizeChanged={setSize}
              layout={{ position: 'absolute', top: 0, left: 0, right: 0, bottom: 0 }}
            />
            {!sharing ? (
              <View layout={{ flex: 1, alignItems: 'center', justifyContent: 'center', padding: 32 }}>
                <Body tone={color.onStageMuted}>
                  {!status.isSupported
                    ? 'Screen capture is not available on this device.'
                    : starting
                      ? 'Waiting for permission…'
                      : 'Your screen will appear here.'}
                </Body>
              </View>
            ) : (
              <View layout={{ position: 'absolute', top: 12, left: 12, right: 12, flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
                <StageTag signal="live">{clock(elapsed)}</StageTag>
                <StageTag>{showReceived ? 'Received' : 'Captured'}</StageTag>
                {size !== undefined ? <StageTag>{`${size.width}×${size.height}`}</StageTag> : null}
              </View>
            )}

            {/* The other end of the pipeline, small. Tap it to swap the two pictures. */}
            {received !== undefined ? (
              <View
                style={{ background: color.stageStrip, borderColor: 0xf3f0e84d, cornerRadius: radius.card }}
                layout={{ position: 'absolute', right: 12, bottom: 12, width: 84, height: 120, borderWidth: 1, overflow: 'hidden' }}
                gestureRecognizers={swap}
              >
                <RTCVideoView track={showReceived ? track : received} objectFit="cover" layout={{ flex: 1 }} />
              </View>
            ) : null}
          </Stage>

          <View layout={{ flexDirection: 'row' }}>
            <Button
              grow
              kind={sharing ? 'outline' : 'primary'}
              label={sharing ? 'Stop sharing' : systemWide ? 'Share the whole phone' : 'Share this screen'}
              disabled={!status.isSupported || starting}
              onPress={toggle}
            />
          </View>

          {failure !== undefined ? <Banner>{`The share did not work. ${failure}`}</Banner> : null}

          <Body size={13}>
            {received !== undefined
              ? 'The small picture went through a second peer connection on this phone: encoded, sent, decoded. Tap it to swap.'
              : Platform.OS === 'ios'
                ? 'ReplayKit captures this app. The capture becomes a video track, which is drawn here and sent like a camera.'
                : 'MediaProjection captures the screen once you allow it. The capture becomes a video track, drawn here and sent like a camera.'}
          </Body>
        </View>

        <Rule marks />
        <Section
          title="Sound"
          aside={
            mixing ? (
              <Badge signal={soundMuted ? 'ready' : 'live'}>{soundMuted ? 'Mixer muted' : 'Mixer attached'}</Badge>
            ) : sharing && shareSound ? (
              <Badge signal="problem">Picture only</Badge>
            ) : undefined
          }
        >
          <Chain
            stages={[
              { name: 'Mic', state: micTrack !== undefined ? 'on' : 'off' },
              { name: 'Echo cancel', state: micTrack !== undefined ? 'on' : 'off' },
              { name: 'Denoise 200', state: cleaning ? 'on' : denoise.support.usable && micTrack !== undefined ? 'idle' : 'off' },
              { name: 'Mix 300', state: mixing && !soundMuted ? 'on' : shareSound && canShareSound ? 'idle' : 'off' },
              { name: 'Opus', state: connected && micTrack !== undefined ? 'on' : 'idle' },
            ]}
          />
          <Body size={13}>
            There is no second audio track. What the phone plays is added to the microphone after echo cancellation and
            denoising, so neither one strips the sound being shared.
          </Body>

          <View>
            <Rule />
            <SettingRow
              title="Share what the phone plays"
              note={
                !canShareSound
                  ? Platform.OS === 'android'
                    ? 'Not on this device. It needs Android 10 and a Chromium build with the audio hooks.'
                    : 'Not in this build. It needs the Chromium build with the audio hooks.'
                  : sharing
                    ? 'Stop sharing to change this. A capture decides it when it starts.'
                    : Platform.OS === 'ios'
                      ? "This app's own sound, or the whole phone's through the broadcast extension."
                      : 'Media and game sound from every app that allows it.'
              }
            >
              <Toggle value={shareSound && canShareSound} disabled={!canShareSound || sharing || starting} onChange={setShareSound} />
            </SettingRow>

            {shareSound && canShareSound ? (
              <>
                <Rule />
                <View layout={{ paddingVertical: 10, gap: 8 }}>
                  <View layout={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
                    <Title>Shared sound level</Title>
                    <Mono size={12} tone={color.muted}>
                      {sharing ? 'live' : 'starts at'}
                    </Mono>
                  </View>
                  <Segmented fill options={GAINS} value={gain} onChange={changeGain} />
                </View>
                <Rule />
                <SettingRow tight title="Mute shared sound" note="The microphone keeps going.">
                  <Toggle value={soundMuted} disabled={!mixing} onChange={changeMuted} />
                </SettingRow>
              </>
            ) : null}

            <Rule />
            <SettingRow
              title="Include the microphone"
              note="Shared sound rides on the microphone track, so it is only sent while one is live."
            >
              <MicLevel track={micTrack} />
              <Toggle value={includeMic} onChange={setIncludeMic} />
            </SettingRow>

            {micTrack !== undefined && denoise.support.usable ? (
              <>
                <Rule />
                <SettingRow tight title="Neural denoise" note="Cleans the voice before the shared sound is added.">
                  <Toggle value={denoise.settings.enabled} onChange={(enabled) => setDenoise({ enabled })} />
                </SettingRow>
              </>
            ) : null}

            {loopback.receivedAudio !== undefined ? (
              <>
                <Rule />
                <SettingRow tight title="Hear the sent mix" note="What the far end receives, decoded. Use headphones.">
                  <MicLevel track={monitor ? loopback.receivedAudio : undefined} />
                  <Toggle value={monitor} onChange={setMonitor} />
                </SettingRow>
              </>
            ) : null}
            <Rule />
          </View>

          {sharing && status.audioWarning !== undefined ? <Banner kind="note">{status.audioWarning}</Banner> : null}
          {denoise.problem !== undefined ? <Banner>{denoise.problem}</Banner> : null}
        </Section>

        <Rule marks />
        <Section title="Pipeline">
          {/* The calls a screen share is made of, each with what it is doing right now. */}
          <View>
            <Rule />
            <Step name="ScreenCapture.startCapture()" readout={status.state} live={sharing} />
            <Rule />
            <Step
              name="MediaDevices.getVideoTrack()"
              readout={track !== undefined ? `${shortId(track.id)} ${track.readyState}` : undefined}
              live={track?.readyState === 'live'}
            />
            <Rule />
            <Step
              name="PeerConnection.addTrack()"
              readout={
                loopback.connection === undefined
                  ? undefined
                  : connected && stats.sendBitrateKbps > 0
                    ? `${stats.sendBitrateKbps} kbps`
                    : peer.connectionState
              }
              live={connected}
            />
            <Rule />
            <Step
              name="status.audioCaptured"
              readout={sharing ? String(status.audioCaptured === true) : undefined}
              live={mixing}
            />
            <Rule />
          </View>
        </Section>

        {Platform.OS === 'ios' ? (
          <>
            <Rule marks />
            <View layout={{ paddingVertical: 20, gap: 14 }}>
              <View layout={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12 }} gestureRecognizers={disclose}>
                <View layout={{ flexShrink: 1 }}>
                  <Display size={24} lines={1}>
                    Whole phone
                  </Display>
                </View>
                <Body size={14} weight="semibold" tone={color.ink}>
                  {wholePhone ? 'Hide' : systemWide ? 'On' : 'Set up'}
                </Body>
              </View>
              {wholePhone ? (
                <>
                  <Body size={13}>
                    To keep sharing while you move between apps, iOS needs a Broadcast Upload Extension in the same App Group as
                    this app. Enter both ids and the share goes through the system broadcast picker.
                  </Body>
                  <View layout={{ gap: 6 }}>
                    <Title size={14}>App Group</Title>
                    <Field defaultValue={appGroup} placeholder="group.com.yourcompany.yourapp" onChange={setAppGroup} />
                  </View>
                  <View layout={{ gap: 6 }}>
                    <Title size={14}>Extension bundle id</Title>
                    <Field defaultValue={extension} placeholder="com.yourcompany.yourapp.broadcast" onChange={setExtension} />
                  </View>
                  <Body size={13}>
                    {systemWide
                      ? sharing
                        ? 'Applies to the next share.'
                        : 'The next share uses the extension.'
                      : 'With either field empty, ReplayKit captures this app only.'}
                  </Body>
                </>
              ) : null}
            </View>
          </>
        ) : null}
      </ScrollViewContent>
    </ScrollView>
  )
}

/** Five bars beside a switch. It owns the level subscription, so only it re-renders. */
function MicLevel({ track }: { track: AudioTrack | undefined }) {
  const { level, voiceDetected } = useAudioLevel(track, 80)
  if (track === undefined) return null
  return <LevelBars level={level} tone={voiceDetected ? color.accentText : color.ink} rest={color.rule} />
}

/** One call in the pipeline: its name on the left, its live state on the right. */
function Step({ name, readout, live }: { name: string; readout: string | undefined; live: boolean }) {
  return (
    <View layout={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12, paddingVertical: 9 }}>
      <View layout={{ flexShrink: 1 }}>
        <Mono lines={1} tone={readout === undefined ? color.muted : color.ink}>
          {name}
        </Mono>
      </View>
      <View layout={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
        <Dot signal={live ? 'live' : 'off'} />
        <Mono size={12} tone={color.muted}>
          {readout ?? '—'}
        </Mono>
      </View>
    </View>
  )
}
