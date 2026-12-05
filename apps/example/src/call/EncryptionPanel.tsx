import { useEffect, useState, type ReactNode } from 'react'
import { Text, View } from 'nitro-ui-renderer'
import { Body, Button, Label, Rule, Toggle } from '../ui/kit'
import { color } from '../ui/theme'
import type { FrameStats } from './CallEnd'
import type { CallSession, CallState } from './CallSession'

const NO_FRAMES: FrameStats = { sealed: 0, opened: 0, refused: 0 }

/** 12345 becomes 12,345. */
function grouped(count: number): string {
  return String(Math.round(count)).replace(/\B(?=(\d{3})+(?!\d))/g, ',')
}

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
      <Body size={13}>
        Start a call to see what this build can seal. Messages are encrypted on every build. Audio and video also need the
        Chromium build from engine/.
      </Body>
    )
  }

  return (
    <View>
      {media === 'unsupported' || media === 'peer-unsupported' ? (
        <Row
          title="Audio and video"
          note={
            media === 'unsupported'
              ? 'This app links stock Chromium, which has no hooks for sealing frames. Link the build from engine/ to turn this on.'
              : 'The other phone links stock Chromium and cannot open sealed frames, so none are sent.'
          }
          tag="SRTP only"
        />
      ) : (
        <Row
          title="Audio and video"
          note={
            media === 'sealed'
              ? 'Sealed frame by frame with AES-256-GCM.'
              : media === 'asking'
                ? 'Checking that the other side can open sealed frames…'
                : 'Off. Frames travel under SRTP alone.'
          }
          readout={
            media === 'sealed'
              ? frames.refused > 0
                ? `${grouped(frames.sealed)} sealed · ${grouped(frames.opened)} opened · ${grouped(frames.refused)} refused`
                : `${grouped(frames.sealed)} sealed · ${grouped(frames.opened)} opened`
              : undefined
          }
        >
          <Toggle value={media !== 'off'} onChange={(next) => session.setSealMedia(next)} />
        </Row>
      )}
      <Rule />
      <Row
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
      </Row>
      <Rule />
      <Row title={`Key generation ${call.keyGeneration}`} note="Rotating ratchets it forward.">
        <Button compact kind="outline" label="Rotate" disabled={!call.channelOpen} onPress={() => session.rotateKey()} />
      </Row>
    </View>
  )
}

function Row({
  title,
  note,
  readout,
  tag,
  children,
}: {
  title: string
  note: string
  /** A live mono line under the note. */
  readout?: string
  /** A mono verdict beside the title, for a row with nothing to switch. */
  tag?: string
  children?: ReactNode
}) {
  return (
    <View layout={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 16, paddingVertical: 6 }}>
      <View layout={{ flex: 1, gap: 2 }}>
        <View layout={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
          <Text fontSize={15} lineHeight={20} fontWeight="medium" color={color.ink}>
            {title}
          </Text>
          {tag !== undefined ? <Label tone={color.accentText}>{tag}</Label> : null}
        </View>
        <Body size={13}>{note}</Body>
        {readout !== undefined ? <Label>{readout}</Label> : null}
      </View>
      {children}
    </View>
  )
}
