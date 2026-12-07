import { useEffect, useState } from 'react'
import { View } from 'nitro-ui-renderer'
import { Badge, Body, Button, Chain, Rule, SettingRow, Toggle } from '../ui/kit'
import type { FrameStats } from './CallEnd'
import type { CallSession, CallState } from './CallSession'
import { grouped } from './stats'

const NO_FRAMES: FrameStats = { sealed: 0, opened: 0, refused: 0 }

/** Reads the frame counters once a second while frames are being sealed. */
function useFrameStats(session: CallSession, active: boolean): FrameStats {
  const [stats, setStats] = useState(NO_FRAMES)
  useEffect(() => {
    if (!active) return
    const read = () => setStats(session.frameStats())
    read()
    const timer = setInterval(read, 1000)
    return () => clearInterval(timer)
  }, [session, active])
  return active ? stats : NO_FRAMES
}

/**
 * What this call encrypts, and with which key. Messages are sealed on every
 * build, and switching that off or on moves both ends together. Audio and
 * video are sealed only when the linked Chromium has frame encryption hooks,
 * and the panel says so plainly when it does not.
 */
export function EncryptionPanel({ call, session }: { call: CallState; session: CallSession }) {
  const media = call.phase === 'calling' ? call.media : undefined
  const frames = useFrameStats(session, media === 'sealed')

  if (media === undefined) {
    return (
      <View layout={{ gap: 12 }}>
        <Chain
          stages={[
            { name: 'Encoder', state: 'idle' },
            { name: 'SFrame seal', state: 'idle' },
            { name: 'SRTP', state: 'idle' },
            { name: 'Network', state: 'idle' },
          ]}
        />
        <Body size={13}>
          Start a call to see what this build can seal. Messages are encrypted on every build. Audio and video also need the
          Chromium build from engine/.
        </Body>
      </View>
    )
  }

  const stock = media === 'unsupported' || media === 'peer-unsupported'

  return (
    <View>
      <View layout={{ paddingBottom: 6 }}>
        <Chain
          stages={[
            { name: 'Encoder', state: 'idle' },
            { name: 'SFrame seal', state: media === 'sealed' ? 'on' : stock ? 'off' : 'idle' },
            { name: 'SRTP', state: 'on' },
            { name: 'Network', state: 'idle' },
          ]}
        />
      </View>
      <SettingRow
        tight
        title="Audio and video"
        note={
          media === 'unsupported'
            ? 'This app links stock Chromium, which has no hooks for sealing frames. Link the build from engine/ to turn this on.'
            : media === 'peer-unsupported'
              ? 'The other phone links stock Chromium and cannot open sealed frames, so none are sent.'
              : media === 'sealed'
                ? 'Sealed frame by frame with AES-256-GCM.'
                : media === 'asking'
                  ? 'Checking that the other side can open sealed frames…'
                  : 'Off. Frames travel under SRTP alone.'
        }
        readout={
          media === 'sealed'
            ? frames.refused > 0
              ? `${grouped(frames.sealed)} sealed  ${grouped(frames.opened)} opened  ${grouped(frames.refused)} refused`
              : `${grouped(frames.sealed)} sealed  ${grouped(frames.opened)} opened`
            : undefined
        }
      >
        {stock ? <Badge signal="off">SRTP only</Badge> : <Toggle value={media !== 'off'} onChange={(next) => session.setSealMedia(next)} />}
      </SettingRow>
      <Rule />
      <SettingRow
        tight
        title="Messages"
        note={
          !call.channelOpen
            ? 'Opening the channel…'
            : call.sealMessages
              ? 'Sealed with AES-256-GCM, in both directions.'
              : 'Plain text, in both directions.'
        }
      >
        <Toggle value={call.sealMessages} onChange={(next) => session.setSealMessages(next)} />
      </SettingRow>
      <Rule />
      <SettingRow tight title={`Key generation ${call.keyGeneration}`} note="Rotating ratchets the key forward. The far end follows.">
        <Button compact kind="outline" label="Rotate" disabled={!call.channelOpen} onPress={() => session.rotateKey()} />
      </SettingRow>
    </View>
  )
}
