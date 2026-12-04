import { View } from 'nitro-ui-renderer'
import { Compose, Leg } from '../messages/parts'
import { Body, Mono } from '../ui/kit'
import { color } from '../ui/theme'
import type { CallSession, CallState } from './CallSession'

/**
 * Messages on the call's own connection. It shows the latest one the way the
 * standalone demo does: the bytes that crossed, then what came out the far side.
 * `compact` leaves only the field, for when the keyboard is up.
 */
export function MessagesPanel({ call, session, compact }: { call: CallState; session: CallSession; compact: boolean }) {
  if (call.phase !== 'calling') {
    return (
      <Body size={13}>
        Start a call and a DataChannel opens beside the video. What you send here is sealed with AES-256-GCM before it leaves.
      </Body>
    )
  }

  const sent = call.lastSent
  const received = call.lastReceived

  return (
    <View layout={{ gap: 12 }}>
      <Compose disabled={!call.channelOpen} onSend={(text) => session.send(text)} />
      {compact ? null : sent === undefined && received === undefined ? (
        <Body size={13}>
          {call.channelOpen
            ? 'A DataChannel is open on this call. Send a message to see the bytes that cross it.'
            : 'Opening the channel…'}
        </Body>
      ) : (
        <View layout={{ gap: 10 }}>
          {sent !== undefined ? (
            <Leg label="On the wire">
              <Mono tone={sent.sealed ? color.ink : color.accentText} lines={1}>
                {sent.wire}
              </Mono>
              <Body size={13} tone={sent.sealed ? color.muted : color.accentText}>
                {sent.sealed
                  ? `${sent.wireBytes} bytes of ciphertext.`
                  : `${sent.wireBytes} bytes of plain text. Anyone on the path can read it.`}
              </Body>
            </Leg>
          ) : null}
          <Leg label={call.loopback ? 'Peer read' : 'Received'}>
            {received === undefined ? (
              <Body>{call.loopback ? 'In flight…' : 'Nothing from the other phone yet.'}</Body>
            ) : received.accepted ? (
              <Body tone={color.ink} lines={2}>
                {received.sealed ? received.text : `${received.text} (plain text)`}
              </Body>
            ) : (
              <Body tone={color.danger}>Refused. It did not pass authentication.</Body>
            )}
          </Leg>
        </View>
      )}
    </View>
  )
}
