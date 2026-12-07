import { useRef, useState, type ReactNode } from 'react'
import { Keyboard, View, type TextInputRef } from 'nitro-ui-renderer'
import { Body, Button, Field } from '../ui/kit'

/** A message field and its Send button. The draft lives here, so typing re-renders nothing else. */
export function Compose({ disabled, onSend }: { disabled: boolean; onSend: (text: string) => void }) {
  const [draft, setDraft] = useState('')
  const input = useRef<TextInputRef | null>(null)

  const text = draft.trim()
  const send = () => {
    if (disabled || text.length === 0) return
    onSend(text)
    setDraft('')
    input.current?.setText('')
    Keyboard.dismiss({ animated: true }).catch(() => {})
  }

  return (
    <View layout={{ flexDirection: 'row', gap: 8 }}>
      <Field grow inputRef={input} placeholder="Write a message" onChange={setDraft} />
      <Button label="Send" onPress={send} disabled={disabled || text.length === 0} />
    </View>
  )
}

/** One stage of a message's journey: its name on the left, what it looked like on the right. */
export function Leg({ label, children }: { label: string; children: ReactNode }) {
  return (
    <View layout={{ flexDirection: 'row', gap: 12 }}>
      <View layout={{ width: 84, paddingTop: 1 }}>
        <Body size={13} weight="medium">
          {label}
        </Body>
      </View>
      <View layout={{ flex: 1, gap: 4 }}>{children}</View>
    </View>
  )
}
