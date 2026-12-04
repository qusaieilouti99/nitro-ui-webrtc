import { Platform } from 'nitro-ui-core'
import { View } from 'nitro-ui-renderer'
import { LOOKS, setLook, useLook } from '../look'
import { Body, Chip, Label } from '../ui/kit'
import { color } from '../ui/theme'
import { useTap } from '../ui/useTap'

const STEPS = [0.2, 0.4, 0.6, 0.8, 1] as const

/** Picks the camera look. It works on the preview and keeps working once the call is live. */
export function LookPanel() {
  const look = useLook()
  const filtered = look.filter !== 'none'

  return (
    <View layout={{ gap: 12 }}>
      <View layout={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
        {LOOKS.map((entry) => (
          <Chip
            key={entry.filter}
            label={entry.name}
            selected={entry.filter === look.filter}
            onPress={() => setLook({ filter: entry.filter, strength: look.strength })}
          />
        ))}
      </View>

      <View style={{ opacity: filtered ? 1 : 0.35 }} layout={{ flexDirection: 'row', alignItems: 'center', gap: 14 }}>
        <Label>Strength</Label>
        <View layout={{ flex: 1, flexDirection: 'row', gap: 4 }}>
          {STEPS.map((step) => (
            <StrengthStep
              key={step}
              filled={filtered && look.strength >= step - 0.01}
              onPress={() => {
                if (filtered) setLook({ filter: look.filter, strength: step })
              }}
            />
          ))}
        </View>
        <View layout={{ width: 34, alignItems: 'flex-end' }}>
          <Label>{`${Math.round(look.strength * 100)}%`}</Label>
        </View>
      </View>

      <Body size={13}>
        {`Drawn with ${Platform.OS === 'ios' ? 'Metal' : 'OpenGL ES'} before the encoder, so the other side receives this exact frame.`}
      </Body>
    </View>
  )
}

/** One fifth of the strength scale. The tall hit area keeps a thin bar easy to tap. */
function StrengthStep({ filled, onPress }: { filled: boolean; onPress: () => void }) {
  const tap = useTap(onPress, false)
  return (
    <View layout={{ flex: 1, height: 32, justifyContent: 'center' }} gestureRecognizers={tap}>
      <View style={{ background: filled ? color.ink : color.rule, cornerRadius: 2 }} layout={{ height: 6 }} />
    </View>
  )
}
