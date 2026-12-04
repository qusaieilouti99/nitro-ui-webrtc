import { useState } from 'react'
import { View, useSafeAreaInsets } from 'nitro-ui-renderer'
import { SegmentedControl, THEME } from '../components/DesignSystem'
import { LiveRoomScreen } from './LiveRoomScreen'
import { LoopbackCallScreen } from './LoopbackCallScreen'

const CALL_MODES = [
  { key: 'room' as const, label: 'Live Room' },
  { key: 'loopback' as const, label: 'Loopback' },
]

export function CallHubScreen() {
  const insets = useSafeAreaInsets()
  const [mode, setMode] = useState<'room' | 'loopback'>('room')

  return (
    <View layout={{ flex: 1 }} style={{ background: THEME.bg }}>
      <View
        layout={{
          paddingTop: insets.top + 8,
          paddingBottom: 6,
          paddingHorizontal: 16,
        }}
      >
        <SegmentedControl items={CALL_MODES} value={mode} onChange={setMode} />
      </View>

      {mode === 'room' ? <LiveRoomScreen embedded /> : <LoopbackCallScreen embedded />}
    </View>
  )
}
