import { useState } from 'react'
import { View, useSafeAreaInsets } from 'nitro-ui-renderer'
import { SegmentedControl, THEME } from '../components/DesignSystem'
import { LiveRoomScreen } from './LiveRoomScreen'
import { LoopbackCallScreen } from './LoopbackCallScreen'

type CallMode = 'room' | 'loopback'

const MODES = [
  { value: 'room', label: '2-Phone Live Room' },
  { value: 'loopback', label: 'Single-Device Loopback' },
] as const

export function CallHubScreen() {
  const insets = useSafeAreaInsets()
  const [mode, setMode] = useState<CallMode>('room')

  return (
    <View layout={{ flex: 1 }} style={{ background: THEME.bg }}>
      <View layout={{ paddingTop: insets.top + 6, paddingBottom: 4, paddingHorizontal: 16 }}>
        <SegmentedControl options={MODES} value={mode} onChange={setMode} />
      </View>

      {mode === 'room' ? <LiveRoomScreen embedded /> : <LoopbackCallScreen embedded />}
    </View>
  )
}
