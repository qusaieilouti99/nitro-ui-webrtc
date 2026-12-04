import type { ReactNode } from 'react'
import { ScrollView, ScrollViewContent, Text, View, useKeyboardInset } from 'nitro-ui-renderer'
import { Compose, Leg } from '../messages/parts'
import { useSecureLoop, type Exchange } from '../messages/SecureLoop'
import { BackRow, Body, Button, Display, Mono, Rule, Toggle } from '../ui/kit'
import { color, radius } from '../ui/theme'
import { usePagePadding } from '../ui/usePagePadding'

export function MessagesScreen() {
  const keyboardInset = useKeyboardInset()
  const page = usePagePadding(8, 32, keyboardInset)
  const [loop, controls] = useSecureLoop()

  return (
    <ScrollView style={{ background: color.paper }} showsVerticalScrollIndicator={false} contentInsetAdjustmentBehavior="never">
      <ScrollViewContent layout={{ ...page, gap: 18 }}>
        <BackRow />
        <View layout={{ gap: 10 }}>
          <Display>Encrypted messages</Display>
          <Body>
            Two peer connections on this phone share a DataChannel and nothing else. Send a message, follow it across, then
            take the key away from the peer.
          </Body>
        </View>

        <Compose disabled={!loop.ready} onSend={(text) => controls?.send(text)} />

        <View>
          <Rule />
          <Setting title="Encrypt messages" note={loop.encrypt ? 'AES-256-GCM, sealed before they leave.' : 'Sent as plain text.'}>
            <Toggle value={loop.encrypt} onChange={(next) => controls?.setEncrypt(next)} />
          </Setting>
          <Rule />
          <Setting
            title="Peer holds the right key"
            note={loop.peerHasKey ? 'It can open what you send.' : 'It will refuse what it cannot verify.'}
          >
            <Toggle value={loop.peerHasKey} onChange={(next) => controls?.setPeerHasKey(next)} />
          </Setting>
          <Rule />
          <Setting title={`Key generation ${loop.keyGeneration}`} note="Rotating ratchets the key forward. The peer follows.">
            <Button kind="outline" label="Rotate" onPress={() => controls?.rotateKey()} />
          </Setting>
          <Rule />
        </View>

        {loop.problem !== undefined ? <Body tone={color.danger}>{`The channel did not open. ${loop.problem}`}</Body> : null}

        {loop.exchanges.length === 0 ? (
          <Body>
            {loop.ready
              ? 'Nothing sent yet. Each message appears here three ways: what you typed, the bytes on the wire, and what the peer read.'
              : 'Opening the channel…'}
          </Body>
        ) : (
          <View layout={{ gap: 12 }}>
            {loop.exchanges.map((exchange) => (
              <ExchangeCard key={exchange.id} exchange={exchange} />
            ))}
          </View>
        )}
      </ScrollViewContent>
    </ScrollView>
  )
}

function Setting({ title, note, children }: { title: string; note: string; children: ReactNode }) {
  return (
    <View layout={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 16, paddingVertical: 14 }}>
      <View layout={{ flex: 1, gap: 2 }}>
        <Text fontSize={16} lineHeight={22} fontWeight="medium" color={color.ink}>
          {title}
        </Text>
        <Body size={13}>{note}</Body>
      </View>
      {children}
    </View>
  )
}

/** One message in three states, top to bottom in the order it travels. */
function ExchangeCard({ exchange }: { exchange: Exchange }) {
  const { arrival } = exchange
  return (
    <View
      style={{ background: color.card, borderColor: color.rule, cornerRadius: radius.card }}
      layout={{ borderWidth: 1, overflow: 'hidden' }}
    >
      <CardLeg label="You sent">
        <Body tone={color.ink} size={16}>
          {exchange.sent}
        </Body>
      </CardLeg>
      <Rule />
      <CardLeg label="On the wire">
        <Mono tone={exchange.sealed ? color.ink : color.accentText} lines={2}>
          {exchange.wire}
        </Mono>
        <Body size={13} tone={exchange.sealed ? color.muted : color.accentText}>
          {exchange.sealed
            ? `${exchange.wireBytes} bytes of ciphertext.`
            : `${exchange.wireBytes} bytes of plain text. Anyone on the path can read it.`}
        </Body>
      </CardLeg>
      <Rule />
      <CardLeg label="Peer read">
        {arrival === undefined ? (
          <Body>In flight…</Body>
        ) : arrival.accepted ? (
          <Body tone={color.ink} size={16}>
            {arrival.text}
          </Body>
        ) : (
          <View layout={{ gap: 2 }}>
            <Body tone={color.danger} size={16} weight="medium">
              Refused
            </Body>
            <Body size={13}>It did not pass authentication with the peer's key.</Body>
          </View>
        )}
      </CardLeg>
    </View>
  )
}

function CardLeg({ label, children }: { label: string; children: ReactNode }) {
  return (
    <View layout={{ paddingHorizontal: 14, paddingVertical: 12 }}>
      <Leg label={label}>{children}</Leg>
    </View>
  )
}
