import { useState } from 'react'
import { View, useSafeAreaInsets } from 'nitro-ui-renderer'
import { SegmentedControl, THEME } from '../components/DesignSystem'
import { DataChannelLabScreen } from './DataChannelLabScreen'
import { E2EEScreenLabScreen } from './E2EEScreenLabScreen'

const LAB_TABS = [
  { key: 'e2ee' as const, label: 'E2EE & Screen' },
  { key: 'datachannel' as const, label: 'DataChannel' },
]

export function LabsScreen() {
  const insets = useSafeAreaInsets()
  const [tab, setTab] = useState<'e2ee' | 'datachannel'>('e2ee')

  return (
    <View layout={{ flex: 1 }} style={{ background: THEME.bg }}>
      <View
        layout={{
          paddingTop: insets.top + 8,
          paddingBottom: 6,
          paddingHorizontal: 16,
        }}
      >
        <SegmentedControl items={LAB_TABS} value={tab} onChange={setTab} />
      </View>

      {tab === 'e2ee' ? <E2EEScreenLabScreen embedded /> : <DataChannelLabScreen embedded />}
    </View>
  )
}
