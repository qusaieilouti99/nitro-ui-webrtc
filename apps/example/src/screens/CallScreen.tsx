import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Platform } from 'nitro-ui-core'
import { useNavigation } from 'nitro-ui-navigation'
import { Keyboard, Text, View, useKeyboardInset, useSafeAreaInsets, type ViewRef } from 'nitro-ui-renderer'
import { AudioSession, type AudioRoute, type VideoTrack } from 'nitro-ui-webrtc'
import { useAudioRoute, useConnectionStats, usePeerConnectionState, useUserMedia } from 'nitro-ui-webrtc/hooks'
import { clearVideoProcessor } from 'nitro-ui-webrtc-processors'
import { RTCVideoView, type NativeRTCVideoView, type VideoFit } from 'nitro-ui-webrtc-view'
import { SIGNALING_SERVER } from '../../.nitro/signaling-host'
import callEndIcon from '../assets/icons/call-end.svg'
import flipCameraIcon from '../assets/icons/flip-camera.svg'
import micOffIcon from '../assets/icons/mic-off.svg'
import micIcon from '../assets/icons/mic.svg'
import videocamOffIcon from '../assets/icons/videocam-off.svg'
import videocamIcon from '../assets/icons/videocam.svg'
import { denoiseSupport, microphoneConstraints, useDenoise } from '../audio/denoise'
import { AudioPanel } from '../call/AudioPanel'
import type { ReceivedMessage } from '../call/CallEnd'
import { useCallSession } from '../call/CallSession'
import { DECK_HEIGHT, Deck, TOOLS, TYPING_HEIGHT, type Tool } from '../call/Deck'
import { EncryptionPanel } from '../call/EncryptionPanel'
import { MessagesPanel } from '../call/MessagesPanel'
import { BackButton, Flash, MicButton, PeerMeter, RailButton, Readings, SelfView, ShutterButton, SnapshotThumb } from '../call/stage'
import { bitrate, clock, readFigures } from '../call/stats'
import { StudioPanel } from '../call/StudioPanel'
import { ViewPanel } from '../call/ViewPanel'
import { activeStages, useStudio, useStudioPipeline } from '../studio/studio'
import { Banner, Body, Button, DockButton, Field, Segmented, StagePill, StageTag, type Signal } from '../ui/kit'
import { useSlide } from '../ui/motion'
import { color, radius } from '../ui/theme'
import { useTap } from '../ui/useTap'

type Mode = 'loopback' | 'room'

const MODES = [
  { value: 'loopback', label: 'This phone' },
  { value: 'room', label: 'Two phones' },
] as const

/** How long an arriving message stays over the video. */
const CAPTION_MS = 5000

/** How long a confirmation, or the frame just saved, stays over the video. */
const PILL_MS = 3200

/** The stage keeps this much clear at its edges. */
const EDGE = 12

/** Remembered while the app runs, so the address is typed once. Starts prefilled from the build host. */
let lastServerAddress = SIGNALING_SERVER

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** A short confirmation that clears itself. Showing another one restarts the clock. */
function usePill(): [{ text: string; problem: boolean } | undefined, (text: string, problem?: boolean) => void] {
  const [pill, setPill] = useState<{ text: string; problem: boolean } | undefined>(undefined)
  useEffect(() => {
    if (pill === undefined) return
    const timer = setTimeout(() => setPill(undefined), PILL_MS)
    return () => clearTimeout(timer)
  }, [pill])
  const show = useCallback((text: string, problem: boolean = false) => setPill({ text, problem }), [])
  return [pill, show]
}

/** Whole seconds since `running` became true. */
function useElapsed(running: boolean): number {
  const [seconds, setSeconds] = useState(0)
  useEffect(() => {
    if (!running) {
      setSeconds(0)
      return
    }
    const started = Date.now()
    const timer = setInterval(() => setSeconds(Math.floor((Date.now() - started) / 1000)), 1000)
    return () => clearInterval(timer)
  }, [running])
  return seconds
}

/**
 * The call. Video fills the screen and never changes size: the tools live on a
 * paper deck that slides over the bottom, and the picture shifts up under it so
 * whoever is on camera stays in view.
 *
 * Hooks clean up in the order they are declared, so leaving the screen ends
 * the call first, then clears the camera's pipeline, stops both tracks,
 * detaches and disposes the noise suppressor, and gives the audio session back.
 */
export function CallScreen() {
  const navigation = useNavigation()
  const insets = useSafeAreaInsets()
  const keyboardInset = useKeyboardInset()
  const [mode, setMode] = useState<Mode>('loopback')
  const [serverAddress, setServerAddress] = useState(lastServerAddress)
  const [frontCamera, setFrontCamera] = useState(true)
  const [swapped, setSwapped] = useState(false)
  const [fit, setFit] = useState<VideoFit>('cover')
  const [mirror, setMirror] = useState(true)
  const [open, setOpen] = useState(false)
  const [tool, setTool] = useState<Tool>('studio')

  // Declared first, so on the way out the connections close before anything they carry is stopped.
  const [call, session] = useCallSession()

  // The pipeline is released while its track is still alive.
  const camera = useRef<VideoTrack | undefined>(undefined)
  useEffect(
    () => () => {
      const track = camera.current
      if (track === undefined) return
      try {
        clearVideoProcessor(track)
      } catch {
        // Nothing was drawn on it.
      }
    },
    []
  )

  // With the neural suppressor available, Chromium's own is left off so speech is cleaned once.
  const neural = denoiseSupport().usable
  const constraints = useMemo(
    () =>
      ({
        enableVideo: true,
        enableAudio: true,
        video: { facing: 'front', width: 1280, height: 720, fps: 30 },
        audio: microphoneConstraints(neural),
      }) as const,
    [neural]
  )
  const media = useUserMedia({ constraints, autoStart: false })
  const { videoTrack, audioTrack } = media
  camera.current = videoTrack

  const studio = useStudio()
  useStudioPipeline(videoTrack)
  const denoise = useDenoise(audioTrack !== undefined)

  const peer = usePeerConnectionState(call.connection)
  const stats = useConnectionStats(call.connection, 1000)
  const { routes, refresh: refreshRoutes } = useAudioRoute()

  // The view on the stage, for saving a rendered frame as a PNG.
  const stageView = useRef<NativeRTCVideoView | null>(null)
  const [snapshot, setSnapshot] = useState<string | undefined>(undefined)
  const [saving, setSaving] = useState(false)
  const [shot, setShot] = useState(0)
  const [thumb, setThumb] = useState<string | undefined>(undefined)
  const [pill, showPill] = usePill()

  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])

  const startMedia = media.start
  useEffect(() => {
    let left = false
    const begin = async () => {
      // Route call audio to the speaker before the microphone opens.
      await AudioSession.configure({ mode: 'video-chat', defaultToSpeaker: true, allowBluetooth: true }).catch(() => {})
      if (left) return
      await AudioSession.setActive(true).catch(() => {})
      if (left) {
        await AudioSession.setActive(false).catch(() => {})
        return
      }
      await startMedia()
    }
    begin().catch(() => {})
    return () => {
      left = true
      AudioSession.setActive(false).catch(() => {})
    }
  }, [startMedia])

  useEffect(() => {
    session.setLocalTracks(videoTrack, audioTrack)
  }, [session, videoTrack, audioTrack])

  // An arriving message shows over the video for a moment, whichever tool is open.
  const received = call.lastReceived
  const [caption, setCaption] = useState<ReceivedMessage | undefined>(undefined)
  useEffect(() => {
    setCaption(received)
    if (received === undefined) return
    const timer = setTimeout(() => setCaption(undefined), CAPTION_MS)
    return () => clearTimeout(timer)
  }, [received])

  // Chat carries a mark until the newest arrival has been seen there.
  const reading = open && tool === 'chat'
  const [seenId, setSeenId] = useState(0)
  useEffect(() => {
    if (reading && received !== undefined) setSeenId(received.id)
  }, [reading, received])
  const unseen = received !== undefined && received.id !== seenId && !reading

  // The saved frame is held in the corner for a moment.
  useEffect(() => {
    if (thumb === undefined) return
    const timer = setTimeout(() => setThumb(undefined), PILL_MS + 800)
    return () => clearTimeout(timer)
  }, [thumb])

  const idle = call.phase === 'idle'
  const live = call.phase === 'calling' && peer.connectionState === 'connected'
  const elapsed = useElapsed(live)
  const remoteVideo = call.remoteVideo
  const showRemote = remoteVideo !== undefined && !swapped
  const peerName = call.loopback ? 'Far end' : (call.peerName ?? 'The other phone')
  const figures = readFigures(stats)

  const typing = keyboardInset > 0
  const composing = open && typing
  // How far the picture and the controls move out of the deck's way.
  const covered = !open ? 0 : composing ? keyboardInset + TYPING_HEIGHT : DECK_HEIGHT + insets.bottom
  const canvas = useRef<ViewRef | null>(null)
  const controls = useRef<ViewRef | null>(null)
  useSlide(canvas, -covered / 2)
  useSlide(controls, open ? -(covered - insets.bottom) : 0)

  const ceiling = insets.top + 58
  const floor = open ? covered + (composing ? EDGE : 54 + EDGE * 2) : insets.bottom + 154

  const openTool = (next: Tool) => {
    setTool(next)
    setOpen(true)
  }
  const closeDeck = () => {
    Keyboard.dismiss({ animated: true }).catch(() => {})
    setOpen(false)
  }

  const changeMode = (next: Mode) => {
    if (next === mode) return
    session.end()
    setSwapped(false)
    setMode(next)
  }

  const start = () => {
    Keyboard.dismiss({ animated: true }).catch(() => {})
    setSwapped(false)
    if (mode === 'loopback') {
      session.startLoopback()
    } else {
      lastServerAddress = serverAddress
      session.joinRoom(serverAddress, Platform.OS === 'ios' ? 'iPhone' : 'Android phone')
    }
  }

  const flipping = useRef(false)
  const flip = () => {
    if (videoTrack === undefined || flipping.current) return
    flipping.current = true
    media
      .switchCamera()
      .then(() => {
        if (mounted.current) setFrontCamera((front) => !front)
      })
      .catch((error) => {
        if (mounted.current) showPill(describe(error), true)
      })
      .finally(() => {
        flipping.current = false
      })
  }

  const pickRoute = (route: AudioRoute) => {
    AudioSession.selectRouteById(route.id)
      // Not every switch fires a route change, so read the routes back as well.
      .then(() => {
        if (mounted.current) refreshRoutes()
      })
      .catch((error) => {
        if (mounted.current) showPill(describe(error), true)
      })
  }

  const saveSnapshot = () => {
    const view = stageView.current
    if (view === null || saving) return
    // The view waits for its next frame, which takes a moment when the picture is still.
    setSaving(true)
    setShot((count) => count + 1)
    view
      .captureFrameToFile()
      .then((path) => {
        if (!mounted.current) return
        setSnapshot(path)
        setThumb(path)
        showPill('Frame saved as PNG')
      })
      .catch((error) => {
        if (mounted.current) showPill(describe(error), true)
      })
      .finally(() => {
        if (mounted.current) setSaving(false)
      })
  }

  // Tapping the picture puts the deck and the keyboard away.
  const stageTap = useTap(() => {
    Keyboard.dismiss({ animated: true }).catch(() => {})
    setOpen(false)
  }, false)

  const stages = activeStages(studio)
  const signals: Record<Tool, Signal | undefined> = {
    studio:
      studio.problem !== undefined
        ? 'problem'
        : stages.background || stages.lighting || stages.beauty || stages.look
          ? 'live'
          : 'ready',
    audio: !denoise.support.usable ? 'off' : denoise.attached && denoise.settings.enabled ? 'live' : 'ready',
    secure: call.media === 'sealed' ? 'live' : call.phase === 'calling' && call.sealMessages ? 'ready' : 'off',
    chat: unseen ? 'live' : undefined,
    view: undefined,
  }

  const status = idle ? 'Preview' : call.phase === 'joining' ? 'Joining' : call.phase === 'waiting' ? 'Waiting' : live ? clock(elapsed) : 'Connecting'
  const notice =
    call.phase === 'waiting'
      ? 'You are in the room. Open Call on a second phone and join the same server.'
      : call.phase === 'joining'
        ? `Reaching ${serverAddress}…`
        : undefined

  const readings: string[] = []
  if (live) {
    const picture = showRemote ? (figures.received ?? figures.sent) : (figures.sent ?? figures.received)
    if (figures.videoCodec !== undefined) readings.push(figures.videoCodec)
    if (picture !== undefined) readings.push(`${picture.width}×${picture.height}`)
    if (picture?.fps !== undefined) readings.push(`${Math.round(picture.fps)} fps`)
    if (figures.roundTripMs !== undefined) readings.push(`${figures.roundTripMs} ms`)
    readings.push(bitrate(figures.sendKbps))
  }

  return (
    <View style={{ background: color.stage }} layout={{ flex: 1 }}>
      <View ref={canvas} layout={{ position: 'absolute', left: 0, right: 0, top: 0, bottom: 0 }} gestureRecognizers={stageTap}>
        <RTCVideoView
          ref={stageView}
          track={showRemote ? remoteVideo : videoTrack}
          mirror={!showRemote && frontCamera && mirror}
          objectFit={fit}
          layout={{ position: 'absolute', left: 0, right: 0, top: 0, bottom: 0 }}
        />
        {videoTrack === undefined ? (
          <View layout={{ flex: 1, alignItems: 'center', justifyContent: 'center', padding: 40 }}>
            <Body tone={color.onStageMuted}>
              {media.error !== undefined ? `The camera did not start. ${media.error.message}` : 'Starting the camera…'}
            </Body>
          </View>
        ) : !showRemote && !media.isVideoEnabled ? (
          <View style={{ background: color.stage }} layout={{ flex: 1, alignItems: 'center', justifyContent: 'center' }}>
            <Body tone={color.onStageMuted}>Your camera is off.</Body>
          </View>
        ) : null}
        <Flash shot={shot} />
      </View>

      <View
        layout={{
          position: 'absolute',
          top: insets.top + 8,
          left: insets.left + EDGE,
          right: insets.right + EDGE,
          flexDirection: 'row',
          alignItems: 'center',
          gap: 8,
        }}
      >
        <BackButton onPress={() => navigation.goBack()} />
        <View layout={{ flex: 1, flexDirection: 'row', alignItems: 'center', gap: 6 }}>
          <StageTag signal={live ? 'live' : idle ? 'ready' : 'off'}>{status}</StageTag>
          {live && call.media === 'sealed' ? <StageTag onPress={() => openTool('secure')}>Sealed</StageTag> : null}
        </View>
        <ShutterButton busy={saving} onPress={saveSnapshot} />
      </View>

      {idle ? (
        <View
          style={{ background: color.paper, cornerRadius: radius.stage }}
          layout={{ position: 'absolute', top: ceiling, left: insets.left + EDGE, right: insets.right + EDGE, padding: 14, gap: 10 }}
        >
          <Segmented options={MODES} value={mode} onChange={changeMode} fill />
          {mode === 'room' ? (
            <Field defaultValue={serverAddress} placeholder="192.168.1.x:9090" onChange={setServerAddress} />
          ) : null}
          <Body size={13}>
            {mode === 'room'
              ? 'Run bun run example:signaling on your computer, then tap Join room on both phones. Change the address if the server moved.'
              : 'This phone calls itself. Camera and microphone are encoded, sent to a second connection and decoded again.'}
          </Body>
          {call.problem !== undefined ? <Banner>{call.problem}</Banner> : null}
        </View>
      ) : (
        <View
          layout={{ position: 'absolute', top: ceiling, left: insets.left + EDGE, right: insets.right + EDGE + 108, gap: 8, alignItems: 'flex-start' }}
        >
          {call.phase === 'calling' ? (
            <PeerMeter name={peerName} track={call.remoteAudio} audible={call.monitor} onListen={() => session.setMonitor(true)} />
          ) : null}
          {notice !== undefined ? <StagePill>{notice}</StagePill> : null}
        </View>
      )}

      {remoteVideo !== undefined ? (
        <SelfView ceiling={ceiling} floor={floor} onTap={() => setSwapped((value) => !value)}>
          <RTCVideoView
            track={swapped ? remoteVideo : videoTrack}
            mirror={!swapped && frontCamera && mirror}
            objectFit="cover"
            layout={{ flex: 1 }}
          />
        </SelfView>
      ) : null}

      {pill !== undefined ? (
        <View layout={{ position: 'absolute', top: ceiling + 44, left: 24, right: 24, flexDirection: 'row', justifyContent: 'center' }}>
          <StagePill problem={pill.problem}>{pill.text}</StagePill>
        </View>
      ) : null}

      <View
        ref={controls}
        style={{ translateY: 0 }}
        layout={{ position: 'absolute', left: insets.left + EDGE, right: insets.right + EDGE, bottom: insets.bottom + EDGE, gap: 10 }}
      >
        {thumb !== undefined || caption !== undefined ? (
          <View layout={{ alignItems: 'flex-start', gap: 8, paddingRight: 96 }}>
            {thumb !== undefined ? <SnapshotThumb path={thumb} onPress={() => openTool('view')} /> : null}
            {caption !== undefined ? (
              <View style={{ background: color.scrim, cornerRadius: 12 }} layout={{ flexShrink: 1, paddingHorizontal: 12, paddingVertical: 8, gap: 2 }}>
                <Text fontSize={12} lineHeight={16} fontWeight="medium" color={caption.accepted ? color.onStageMuted : color.hangUp} numberOfLines={1}>
                  {caption.accepted ? `${peerName}, ${caption.sealed ? 'sealed' : 'plain text'}` : `${peerName}, refused`}
                </Text>
                <Body tone={color.onStage} size={14} lines={2}>
                  {caption.accepted ? caption.text : 'A message failed authentication.'}
                </Body>
              </View>
            ) : null}
          </View>
        ) : null}

        {!open && readings.length > 0 ? <Readings parts={readings} onPress={() => openTool('view')} /> : null}

        {!open ? (
          <View layout={{ flexDirection: 'row', gap: 6 }}>
            {TOOLS.map((entry) => (
              <RailButton key={entry.value} label={entry.label} signal={signals[entry.value]} onPress={() => openTool(entry.value)} />
            ))}
          </View>
        ) : null}

        {composing ? null : (
          <View layout={{ flexDirection: 'row', justifyContent: 'center', alignItems: 'center', gap: 10 }}>
            <MicButton
              track={audioTrack}
              muted={!media.isAudioEnabled}
              icon={media.isAudioEnabled ? micIcon : micOffIcon}
              onPress={media.toggleAudio}
            />
            <DockButton
              icon={media.isVideoEnabled ? videocamIcon : videocamOffIcon}
              kind={media.isVideoEnabled ? 'glass' : 'lit'}
              onPress={media.toggleVideo}
            />
            <DockButton icon={flipCameraIcon} onPress={flip} />
            {idle ? (
              <View layout={{ paddingLeft: 4 }}>
                <Button
                  kind="onStage"
                  label={mode === 'loopback' ? 'Start call' : 'Join room'}
                  disabled={(videoTrack === undefined && audioTrack === undefined) || (mode === 'room' && serverAddress.trim().length === 0)}
                  onPress={start}
                />
              </View>
            ) : (
              <DockButton icon={callEndIcon} kind="hangUp" onPress={() => session.end()} />
            )}
          </View>
        )}
      </View>

      <Deck
        open={open}
        tool={tool}
        onTool={setTool}
        onClose={closeDeck}
        marked={unseen ? CHAT_MARKED : NONE_MARKED}
        bottomInset={insets.bottom}
        keyboardInset={keyboardInset}
      >
        {tool === 'studio' ? (
          <StudioPanel track={videoTrack} snapshot={snapshot} compact={composing} />
        ) : tool === 'audio' ? (
          <AudioPanel denoise={denoise} call={call} session={session} routes={routes} onRoute={pickRoute} />
        ) : tool === 'secure' ? (
          <EncryptionPanel call={call} session={session} />
        ) : tool === 'chat' ? (
          <MessagesPanel call={call} session={session} compact={composing} />
        ) : (
          <ViewPanel
            fit={fit}
            onFit={setFit}
            mirror={mirror}
            onMirror={setMirror}
            frontCamera={frontCamera}
            snapshot={snapshot}
            saving={saving}
            onSnapshot={saveSnapshot}
            figures={figures}
            live={live}
          />
        )}
      </Deck>
    </View>
  )
}

const CHAT_MARKED: readonly Tool[] = ['chat']
const NONE_MARKED: readonly Tool[] = []
