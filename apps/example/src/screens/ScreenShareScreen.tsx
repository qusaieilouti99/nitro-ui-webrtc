import { useEffect, useState } from 'react'
import { Platform } from 'nitro-ui-core'
import { View } from 'nitro-ui-renderer'
import { ScreenCapture, type ScreenCaptureStatus } from 'nitro-ui-webrtc-screen'
import { RTCVideoView } from 'nitro-ui-webrtc-view'
import { BackRow, Body, Button, Display, Stage, StageTag } from '../ui/kit'
import { color } from '../ui/theme'
import { usePagePadding } from '../ui/usePagePadding'

const CAPTURE = { width: 1280, height: 720, fps: 30 } as const

function clock(seconds: number): string {
  const minutes = Math.floor(seconds / 60)
  const rest = seconds % 60
  return `${minutes}:${rest < 10 ? '0' : ''}${rest}`
}

export function ScreenShareScreen() {
  const page = usePagePadding(8, 16)
  const [status, setStatus] = useState<ScreenCaptureStatus>(() => ScreenCapture.getStatus())
  const [problem, setProblem] = useState<string | undefined>(undefined)
  const [elapsed, setElapsed] = useState(0)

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

  // A running clock gives the capture something that visibly moves.
  useEffect(() => {
    if (!sharing) return
    setElapsed(0)
    const timer = setInterval(() => setElapsed((seconds) => seconds + 1), 1000)
    return () => clearInterval(timer)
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

  const failure = problem ?? (status.state === 'error' ? status.errorMessage : undefined)

  return (
    <View
      style={{ background: color.paper }}
      layout={{ ...page, flex: 1, gap: 14 }}
    >
      <BackRow />
      <Display>Screen share</Display>

      <Stage>
        <RTCVideoView
          track={status.activeTrackId !== undefined ? { id: status.activeTrackId, isLocal: true } : undefined}
          objectFit="contain"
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
          <View layout={{ position: 'absolute', top: 12, left: 12, flexDirection: 'row', gap: 6 }}>
            <StageTag>Sharing</StageTag>
            <StageTag>{clock(elapsed)}</StageTag>
          </View>
        )}
      </Stage>

      {failure !== undefined ? <Body tone={color.danger}>{`The share did not start. ${failure}`}</Body> : null}

      <View layout={{ flexDirection: 'row' }}>
        <Button
          grow
          kind={sharing ? 'outline' : 'primary'}
          label={sharing ? 'Stop sharing' : 'Share this screen'}
          disabled={!status.isSupported || starting}
          onPress={toggle}
        />
      </View>

      <Body>
        {Platform.OS === 'ios'
          ? 'ReplayKit captures this app into a live local video track previewed above.'
          : 'MediaProjection captures the screen into a live local video track previewed above (requires Activity.onActivityResult forwarding on Android).'}
      </Body>
    </View>
  )
}
