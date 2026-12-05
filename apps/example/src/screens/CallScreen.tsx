import { useCallback, useEffect, useRef, useState } from 'react'
import { Platform } from 'nitro-ui-core'
import { Keyboard, View, useKeyboardInset } from 'nitro-ui-renderer'
import { AudioSession, type AudioRoute, type AudioTrack } from 'nitro-ui-webrtc'
import {
  useAudioLevel,
  useAudioRoute,
  useConnectionStats,
  usePeerConnectionState,
  useUserMedia,
} from 'nitro-ui-webrtc/hooks'
import { clearVideoFilter } from 'nitro-ui-webrtc-processors'
import { RTCVideoView, type NativeRTCVideoView, type VideoDimensions } from 'nitro-ui-webrtc-view'
import callEndIcon from '../assets/icons/call-end.svg'
import flipCameraIcon from '../assets/icons/flip-camera.svg'
import micOffIcon from '../assets/icons/mic-off.svg'
import micIcon from '../assets/icons/mic.svg'
import videocamOffIcon from '../assets/icons/videocam-off.svg'
import videocamIcon from '../assets/icons/videocam.svg'
import type { ReceivedMessage } from '../call/CallEnd'
import { useCallSession } from '../call/CallSession'
import { EncryptionPanel } from '../call/EncryptionPanel'
import { LookPanel } from '../call/LookPanel'
import { MessagesPanel } from '../call/MessagesPanel'
import { OutputPanel } from '../call/OutputPanel'
import { applyLook, useLook } from '../look'
import {
  BackRow,
  Body,
  Button,
  Display,
  DockButton,
  Field,
  Label,
  Rule,
  Segmented,
  Stage,
  StagePill,
  StageTag,
  Tabs,
} from '../ui/kit'
import { color, radius } from '../ui/theme'
import { usePagePadding } from '../ui/usePagePadding'
import { useTap } from '../ui/useTap'

type Mode = 'loopback' | 'room'
type Panel = 'look' | 'messages' | 'encryption' | 'output'

const MODES = [
  { value: 'loopback', label: 'This phone' },
  { value: 'room', label: 'Two phones' },
] as const

const PANELS = [
  { value: 'look', label: 'Look' },
  { value: 'messages', label: 'Messages' },
  { value: 'encryption', label: 'Encryption' },
  { value: 'output', label: 'Output' },
] as const

/** Every panel gets this much room, so the video keeps its exact size from tab to tab. */
const PANEL_HEIGHT = 180

/** Resting tray height reserved in normal flex flow (Tabs 34 + gap 12 + PANEL_HEIGHT 180). */
const TRAY_REST_HEIGHT = 34 + 12 + PANEL_HEIGHT

/** How long an arriving message stays over the video. */
const CAPTION_MS = 5000

/** How long a confirmation stays over the video. */
const PILL_MS = 3200

const CAMERA = {
  enableVideo: true,
  enableAudio: true,
  video: { facing: 'front', width: 1280, height: 720, fps: 30 },
  audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
} as const

/** Remembered while the app runs, so the address is typed once. */
let lastServerAddress = ''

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

export function CallScreen() {
  const keyboardInset = useKeyboardInset()
  const typing = keyboardInset > 0
  const page = usePagePadding(8, 16)
  const [mode, setMode] = useState<Mode>('loopback')
  const [panel, setPanel] = useState<Panel>('look')
  const [serverAddress, setServerAddress] = useState(lastServerAddress)
  const [frontCamera, setFrontCamera] = useState(true)
  const [swapped, setSwapped] = useState(false)
  const [remoteSize, setRemoteSize] = useState<VideoDimensions | undefined>(undefined)

  const media = useUserMedia({ constraints: CAMERA, autoStart: false })
  const [call, session] = useCallSession()
  const look = useLook()
  const peer = usePeerConnectionState(call.connection)
  const stats = useConnectionStats(call.connection, 1000)
  const { routes, activeRoute, refresh: refreshRoutes } = useAudioRoute()

  // The view on the stage, for the two things only the native view can do: float and save a frame.
  const stageView = useRef<NativeRTCVideoView | null>(null)
  const [pictureInPicture, setPictureInPicture] = useState(false)
  const [snapshot, setSnapshot] = useState<string | undefined>(undefined)
  const [saving, setSaving] = useState(false)
  const [pill, showPill] = usePill()

  const startMedia = media.start
  useEffect(() => {
    let left = false
    const open = async () => {
      // Route call audio to the speaker before the microphone opens.
      await AudioSession.configure({ mode: 'video-chat', defaultToSpeaker: true, allowBluetooth: true }).catch(() => {})
      await AudioSession.setActive(true).catch(() => {})
      if (!left) await startMedia()
    }
    open().catch(() => {})
    return () => {
      left = true
      AudioSession.setActive(false).catch(() => {})
    }
  }, [startMedia])

  const { videoTrack, audioTrack } = media
  useEffect(() => {
    session.setLocalTracks(videoTrack, audioTrack)
  }, [session, videoTrack, audioTrack])

  // The look is drawn before the encoder, so changing it mid-call needs no renegotiation.
  useEffect(() => {
    if (videoTrack === undefined) return
    applyLook(videoTrack, look)
    return () => clearVideoFilter(videoTrack)
  }, [videoTrack, look])

  // An arriving message shows over the video for a moment, whichever panel is open.
  const received = call.lastReceived
  const [caption, setCaption] = useState<ReceivedMessage | undefined>(undefined)
  useEffect(() => {
    setCaption(received)
    if (received === undefined) return
    const timer = setTimeout(() => setCaption(undefined), CAPTION_MS)
    return () => clearTimeout(timer)
  }, [received])

  // The Messages tab carries a mark until the newest arrival has been seen there.
  const [seenId, setSeenId] = useState(0)
  useEffect(() => {
    if (panel === 'messages' && received !== undefined) setSeenId(received.id)
  }, [panel, received])
  const unseen = received !== undefined && received.id !== seenId && panel !== 'messages'

  const inCall = call.phase !== 'idle'
  const live = call.phase === 'calling' && peer.connectionState === 'connected'
  const remoteVideo = call.remoteVideo
  const showRemote = remoteVideo !== undefined && !swapped
  const status =
    call.phase === 'idle'
      ? 'Preview'
      : call.phase === 'joining'
        ? 'Joining'
        : call.phase === 'waiting'
          ? 'Waiting'
          : live
            ? 'Live'
            : 'Connecting'
  const peerLabel = call.loopback ? 'Peer' : (call.peerName ?? 'The other phone')

  // One line under the video, only when the call has something to say.
  const notice =
    call.problem ??
    (mode === 'room' && call.phase === 'calling'
      ? `In a call with ${call.peerName ?? 'the other phone'}. Tap the small picture to swap views.`
      : call.phase === 'waiting'
        ? 'You are in the room. Open Call on a second phone and join the same server.'
        : call.phase === 'joining'
          ? `Reaching ${serverAddress}…`
          : mode === 'loopback' && call.phase === 'idle'
            ? 'This phone calls itself: your camera is encoded, sent to a second connection, and decoded again.'
            : undefined)

  const changeMode = (next: Mode) => {
    if (next === mode) return
    session.end()
    setSwapped(false)
    setMode(next)
  }

  const start = () => {
    Keyboard.dismiss({ animated: true }).catch(() => {})
    setSwapped(false)
    setRemoteSize(undefined)
    if (mode === 'loopback') {
      session.startLoopback()
    } else {
      lastServerAddress = serverAddress
      session.joinRoom(serverAddress, Platform.OS === 'ios' ? 'iPhone' : 'Android phone')
    }
  }

  const flip = () => {
    media
      .switchCamera()
      .then(() => setFrontCamera((front) => !front))
      .catch(() => {})
  }

  const pickRoute = (route: AudioRoute) => {
    AudioSession.selectRouteById(route.id)
      // Not every switch fires a route change, so read the routes back as well.
      .then(refreshRoutes)
      .catch((error) => showPill(describe(error), true))
  }

  const togglePictureInPicture = () => {
    const view = stageView.current
    if (view === null) return
    if (pictureInPicture) {
      setPictureInPicture(false)
      view.stopPiP().catch(() => {})
      return
    }
    view
      .startPiP()
      .then(() => {
        // Android shrinks the whole app into the window, and the system closes it again.
        setPictureInPicture(Platform.OS === 'ios')
        showPill('Picture in picture')
      })
      .catch((error) => showPill(describe(error), true))
  }

  const saveSnapshot = () => {
    const view = stageView.current
    if (view === null || saving) return
    // The view waits for the next frame, which takes a moment when the picture is still.
    setSaving(true)
    view
      .captureFrameToFile()
      .then((path) => {
        setSnapshot(path)
        showPill('Saved as PNG')
      })
      .catch((error) => showPill(describe(error), true))
      .finally(() => setSaving(false))
  }

  const dismissKeyboard = useTap(() => {
    Keyboard.dismiss({ animated: true }).catch(() => {})
  }, false)
  const swap = useTap(() => setSwapped((value) => !value))

  // With adjustNothing on Android, keeping the tray's resting height reserved in normal flex
  // flow guarantees <Stage flex={1}> fits cleanly in BOTH "This phone" and "Two phones" modes
  // AND never resizes by even 1px when the keyboard slides open (zero video flicker).
  const composing = typing && panel === 'messages'

  return (
    <View style={{ background: color.paper }} layout={{ flex: 1 }}>
      <View layout={{ ...page, flex: 1, gap: 12 }}>
        <BackRow />
        <View layout={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
          <Display>Call</Display>
          <Segmented options={MODES} value={mode} onChange={changeMode} />
        </View>

        {/* Above the video, so the keyboard never covers the field. */}
        {mode === 'room' && call.phase === 'idle' ? (
          <View layout={{ gap: 6 }}>
            <Label>Signaling server</Label>
            <Field defaultValue={serverAddress} placeholder="192.168.1.x:9090" onChange={setServerAddress} />
            <Body size={13}>
              Run bun run example:signaling on your computer and enter its address on both phones. A simulator can use
              localhost:9090.
            </Body>
          </View>
        ) : null}

        <Stage>
        <View layout={{ flex: 1 }} gestureRecognizers={dismissKeyboard}>
          {/* With `enablePiP`, iOS also floats the video by itself when the app is left mid-call. */}
          <RTCVideoView
            ref={stageView}
            track={showRemote ? remoteVideo : videoTrack}
            mirror={!showRemote && frontCamera}
            objectFit="cover"
            enablePiP={call.phase === 'calling'}
            onVideoSizeChanged={showRemote ? setRemoteSize : undefined}
            layout={{ position: 'absolute', top: 0, left: 0, right: 0, bottom: 0 }}
          />

          {videoTrack === undefined ? (
            <View layout={{ flex: 1, alignItems: 'center', justifyContent: 'center', padding: 32 }}>
              <Body tone={color.onStageMuted}>
                {media.error !== undefined ? `The camera did not start. ${media.error.message}` : 'Starting the camera…'}
              </Body>
            </View>
          ) : !showRemote && !media.isVideoEnabled ? (
            <View style={{ background: color.stage }} layout={{ flex: 1, alignItems: 'center', justifyContent: 'center' }}>
              <Body tone={color.onStageMuted}>Your camera is off.</Body>
            </View>
          ) : null}

          <View
            layout={{
              position: 'absolute',
              top: 12,
              left: 12,
              right: 12,
              flexDirection: 'row',
              justifyContent: 'space-between',
              alignItems: 'flex-start',
              gap: 8,
            }}
          >
            <View layout={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, flexShrink: 1 }}>
              {inCall || videoTrack !== undefined ? <StageTag>{status}</StageTag> : null}
              {live && remoteSize !== undefined ? <StageTag>{`${remoteSize.width}×${remoteSize.height}`}</StageTag> : null}
              {live && stats.currentRoundTripTimeMs !== undefined ? (
                <StageTag>{`${stats.currentRoundTripTimeMs} ms`}</StageTag>
              ) : null}
              {live && call.media === 'sealed' ? <StageTag>Sealed</StageTag> : null}
            </View>
            {/* Where the sound is going. Tapping it opens every route the system offers. */}
            {activeRoute !== undefined ? (
              <View layout={{ maxWidth: 148 }}>
                <StageTag onPress={() => setPanel('output')}>{activeRoute.name}</StageTag>
              </View>
            ) : null}
          </View>

          {caption !== undefined ? (
            <View
              layout={{
                position: 'absolute',
                left: 12,
                right: remoteVideo !== undefined ? 116 : 12,
                bottom: 92,
                flexDirection: 'row',
              }}
            >
              <View
                style={{ background: color.scrim, cornerRadius: 10 }}
                layout={{ flexShrink: 1, paddingHorizontal: 10, paddingVertical: 8, gap: 3 }}
              >
                <Label tone={color.onStageMuted}>
                  {caption.accepted ? `${peerLabel} · ${caption.sealed ? 'sealed' : 'plain text'}` : `${peerLabel} · refused`}
                </Label>
                <Body tone={color.onStage} size={14} lines={2}>
                  {caption.accepted ? caption.text : 'A message failed authentication.'}
                </Body>
              </View>
            </View>
          ) : null}

          {remoteVideo !== undefined ? (
            <View
              style={{ background: color.stageStrip, borderColor: 0xf3f0e84d, cornerRadius: radius.card }}
              layout={{ position: 'absolute', right: 12, bottom: 92, width: 92, height: 132, borderWidth: 1, overflow: 'hidden' }}
              gestureRecognizers={swap}
            >
              <RTCVideoView
                track={swapped ? remoteVideo : videoTrack}
                mirror={!swapped && frontCamera}
                objectFit="cover"
                layout={{ flex: 1 }}
              />
            </View>
          ) : null}

          {/* After the inset, so on a short stage the confirmation is drawn over it and not under. */}
          {pill !== undefined ? (
            <View layout={{ position: 'absolute', top: 76, left: 24, right: 24, flexDirection: 'row', justifyContent: 'center' }}>
              <StagePill problem={pill.problem}>{pill.text}</StagePill>
            </View>
          ) : null}

          <View
            layout={{
              position: 'absolute',
              left: 12,
              right: 12,
              bottom: 8,
              flexDirection: 'row',
              justifyContent: 'center',
              alignItems: 'flex-start',
              gap: 10,
            }}
          >
            <View layout={{ alignItems: 'center', gap: 6 }}>
              <DockButton
                icon={media.isAudioEnabled ? micIcon : micOffIcon}
                kind={media.isAudioEnabled ? 'glass' : 'lit'}
                onPress={media.toggleAudio}
              />
              <MicLevel track={media.isAudioEnabled ? audioTrack : undefined} />
            </View>
            <DockButton
              icon={media.isVideoEnabled ? videocamIcon : videocamOffIcon}
              kind={media.isVideoEnabled ? 'glass' : 'lit'}
              onPress={media.toggleVideo}
            />
            <DockButton icon={flipCameraIcon} onPress={flip} />
            {inCall ? (
              <DockButton icon={callEndIcon} kind="hangUp" onPress={() => session.end()} />
            ) : (
              <View layout={{ paddingTop: 5, paddingLeft: 4 }}>
                <Button
                  kind="onStage"
                  label={mode === 'loopback' ? 'Start call' : 'Join room'}
                  disabled={
                    (videoTrack === undefined && audioTrack === undefined) ||
                    (mode === 'room' && serverAddress.trim().length === 0)
                  }
                  onPress={start}
                />
              </View>
            )}
          </View>
        </View>
      </Stage>

        {notice !== undefined ? (
          <Body size={13} tone={call.problem !== undefined ? color.danger : color.muted}>
            {notice}
          </Body>
        ) : null}

        {/* Exact space reserved for the resting bottom tray so <Stage> never overlaps it */}
        <View layout={{ height: TRAY_REST_HEIGHT }} />
      </View>

      <View
        style={{ background: color.paper }}
        layout={{
          position: 'absolute',
          left: 0,
          right: 0,
          bottom: composing ? keyboardInset : 0,
          paddingLeft: page.paddingLeft,
          paddingRight: page.paddingRight,
          paddingTop: composing ? 10 : 0,
          paddingBottom: composing ? 10 : page.paddingBottom,
          gap: 12,
        }}
      >
        {composing ? <Rule /> : null}
        <Tabs options={PANELS} value={panel} onChange={setPanel} marked={unseen ? 'messages' : undefined} />
        <View layout={{ minHeight: composing ? 52 : PANEL_HEIGHT }}>
          {panel === 'look' ? (
            <LookPanel />
          ) : panel === 'messages' ? (
            <MessagesPanel call={call} session={session} compact={composing} />
          ) : panel === 'encryption' ? (
            <EncryptionPanel call={call} session={session} />
          ) : (
            <OutputPanel
              routes={routes}
              onRoute={pickRoute}
              pictureInPicture={pictureInPicture}
              onPictureInPicture={togglePictureInPicture}
              snapshot={snapshot}
              saving={saving}
              onSnapshot={saveSnapshot}
            />
          )}
        </View>
      </View>
    </View>
  )
}

/** A thin meter under the mic button. It owns the level subscription so only it re-renders. */
function MicLevel({ track }: { track: AudioTrack | undefined }) {
  const { level } = useAudioLevel(track, 80)
  const width = track === undefined ? 0 : Math.round(Math.min(1, level * 1.5) * 30)
  return (
    <View style={{ background: 0xf3f0e833, cornerRadius: 2 }} layout={{ width: 30, height: 3, overflow: 'hidden' }}>
      <View style={{ background: color.onStage, cornerRadius: 2 }} layout={{ width, height: 3 }} />
    </View>
  )
}
