import { useEffect, useMemo, useState } from 'react'
import { Platform } from 'nitro-ui-core'
import { View } from 'nitro-ui-renderer'
import { MediaDevices, type VideoTrack } from 'nitro-ui-webrtc'
import { useConnectionStats, usePeerConnectionState } from 'nitro-ui-webrtc/hooks'
import { ScreenCapture, type ScreenCaptureStatus } from 'nitro-ui-webrtc-screen'
import { RTCVideoView, type VideoDimensions } from 'nitro-ui-webrtc-view'
import { useTrackLoopback } from '../screen/useTrackLoopback'
import { BackRow, Body, Button, Display, Label, Mono, Rule, Stage, StageTag } from '../ui/kit'
import { color, radius } from '../ui/theme'
import { usePagePadding } from '../ui/usePagePadding'
import { useTap } from '../ui/useTap'

const CAPTURE = { width: 1280, height: 720, fps: 30 } as const

function clock(seconds: number): string {
  const minutes = Math.floor(seconds / 60)
  const rest = seconds % 60
  return `${minutes}:${rest < 10 ? '0' : ''}${rest}`
}

/** A track id is `ext-video-` and a UUID. The first eight hex digits are enough to tell two apart. */
function shortId(id: string): string {
  return /[0-9a-f]{8}/i.exec(id)?.[0] ?? id.slice(0, 8)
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

export function ScreenShareScreen() {
  const page = usePagePadding(8, 16)
  const [status, setStatus] = useState<ScreenCaptureStatus>(() => ScreenCapture.getStatus())
  const [problem, setProblem] = useState<string | undefined>(undefined)
  const [elapsed, setElapsed] = useState(0)
  const [swapped, setSwapped] = useState(false)
  const [size, setSize] = useState<VideoDimensions | undefined>(undefined)

  useEffect(() => {
    const subscription = ScreenCapture.addOnStatusChangeListener(setStatus)
    return () => {
      subscription.remove()
      // Leaving the screen ends the share.
      if (ScreenCapture.getStatus().state === 'capturing') ScreenCapture.stopCapture().catch(() => {})
    }
  }, [])

  const sharing = status.state === 'capturing'
  const starting = status.state === 'starting'

  const track = useScreenTrack(sharing ? status.activeTrackId : undefined)
  const loopback = useTrackLoopback(track)
  const peer = usePeerConnectionState(loopback.connection)
  const stats = useConnectionStats(loopback.connection, 1000)
  const received = loopback.received
  const showReceived = swapped && received !== undefined

  // A running clock gives the capture something that visibly moves.
  useEffect(() => {
    if (!sharing) return
    setElapsed(0)
    const timer = setInterval(() => setElapsed((seconds) => seconds + 1), 1000)
    return () => {
      clearInterval(timer)
      setSwapped(false)
      setSize(undefined)
    }
  }, [sharing])

  const toggle = () => {
    setProblem(undefined)
    if (sharing) {
      ScreenCapture.stopCapture()
        .then(() => setStatus(ScreenCapture.getStatus()))
        .catch(() => {})
      return
    }
    ScreenCapture.startCapture(CAPTURE)
      .then(setStatus)
      .catch((error) => setProblem(error instanceof Error ? error.message : String(error)))
  }

  const swap = useTap(() => setSwapped((value) => !value))

  const failure =
    problem ??
    (status.state === 'error' ? status.errorMessage : undefined) ??
    (sharing && track === undefined ? 'The capture is running, but its track could not be adopted.' : undefined) ??
    loopback.problem

  return (
    <View style={{ background: color.paper }} layout={{ ...page, flex: 1, gap: 14 }}>
      <BackRow />
      <Display>Screen share</Display>

      <Stage>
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
            <StageTag>{showReceived ? 'Received' : 'Captured'}</StageTag>
            <StageTag>{clock(elapsed)}</StageTag>
            {size !== undefined ? <StageTag>{`${size.width}×${size.height}`}</StageTag> : null}
          </View>
        )}

        {/* The other end of the pipeline, small. Tap it to swap the two pictures. */}
        {received !== undefined ? (
          <View
            style={{ background: color.stageStrip, borderColor: 0xf3f0e84d, cornerRadius: radius.card }}
            layout={{ position: 'absolute', right: 12, bottom: 12, width: 92, height: 132, borderWidth: 1, overflow: 'hidden' }}
            gestureRecognizers={swap}
          >
            <RTCVideoView track={showReceived ? track : received} objectFit="cover" layout={{ flex: 1 }} />
            <View
              style={{ background: color.scrim }}
              layout={{ position: 'absolute', left: 0, right: 0, bottom: 0, paddingVertical: 4, alignItems: 'center' }}
            >
              <Label tone={color.onStage}>{showReceived ? 'Captured' : 'Received'}</Label>
            </View>
          </View>
        ) : null}
      </Stage>

      {/* The three calls a screen share is made of, each with what it is doing right now. */}
      <View>
        <Rule />
        <Step name="ScreenCapture.startCapture()" readout={status.state} live={sharing} />
        <Rule />
        <Step
          name="MediaDevices.getVideoTrack()"
          readout={track !== undefined ? `${shortId(track.id)} · ${track.readyState}` : undefined}
          live={track?.readyState === 'live'}
        />
        <Rule />
        <Step
          name="PeerConnection.addTrack()"
          readout={
            loopback.connection === undefined
              ? undefined
              : peer.connectionState === 'connected' && stats.sendBitrateKbps > 0
                ? `connected · ${stats.sendBitrateKbps} kbps`
                : peer.connectionState
          }
          live={peer.connectionState === 'connected'}
        />
        <Rule />
      </View>

      {failure !== undefined ? <Body tone={color.danger}>{`The share did not work. ${failure}`}</Body> : null}

      <View layout={{ flexDirection: 'row' }}>
        <Button
          grow
          kind={sharing ? 'outline' : 'primary'}
          label={sharing ? 'Stop sharing' : 'Share this screen'}
          disabled={!status.isSupported || starting}
          onPress={toggle}
        />
      </View>

      <Body size={13}>
        {received !== undefined
          ? 'The small picture went through a second peer connection on this phone: encoded, sent, decoded. Tap it to swap.'
          : Platform.OS === 'ios'
            ? 'ReplayKit captures this app. The capture becomes a video track, which is drawn here and sent like a camera.'
            : 'MediaProjection captures the screen once you allow it. The capture becomes a video track, drawn here and sent like a camera.'}
      </Body>
    </View>
  )
}

/** One call in the pipeline: its name on the left, its live state on the right. */
function Step({ name, readout, live }: { name: string; readout: string | undefined; live: boolean }) {
  return (
    <View layout={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12, paddingVertical: 8 }}>
      <View layout={{ flexShrink: 1 }}>
        <Mono lines={1} tone={readout === undefined ? color.muted : color.ink}>
          {name}
        </Mono>
      </View>
      <View layout={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
        {live ? <View style={{ background: color.accent }} layout={{ width: 4, height: 4 }} /> : null}
        <Label>{readout ?? '—'}</Label>
      </View>
    </View>
  )
}
