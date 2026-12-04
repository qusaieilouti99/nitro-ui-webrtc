import { useState } from 'react'
import { View, useSafeAreaInsets } from 'nitro-ui-renderer'
import { ActionButton } from '../components/ActionButton'
import { THEME } from '../components/DesignSystem'
import { LiveRoomScreen } from './LiveRoomScreen'
import { LoopbackCallScreen } from './LoopbackCallScreen'

export function CallHubScreen() {
  const insets = useSafeAreaInsets()
  const [mode, setMode] = useState<'room' | 'loopback'>('room')

  return (
    <View layout={{ flex: 1 }} style={{ background: THEME.bg }}>
      <View
        layout={{
          paddingTop: insets.top + 8,
          paddingBottom: 6,
          paddingHorizontal: 14,
          flexDirection: 'row',
          gap: 8,
        }}
      >
        <View layout={{ flex: 1 }}>
          <ActionButton
            compact
            label="2-Phone Live Room"
            tone={mode === 'room' ? 'primary' : 'neutral'}
            onPress={() => setMode('room')}
          />
        </View>
        <View layout={{ flex: 1 }}>
          <ActionButton
            compact
            label="Single-Device Loopback"
            tone={mode === 'loopback' ? 'primary' : 'neutral'}
            onPress={() => setMode('loopback')}
          />
        </View>
      </View>

      {mode === 'room' ? <LiveRoomScreen embedded /> : <LoopbackCallScreen embedded />}
    </View>
  )
}
