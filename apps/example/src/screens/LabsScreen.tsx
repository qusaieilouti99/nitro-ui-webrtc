import { useState } from 'react'
import { View, useSafeAreaInsets } from 'nitro-ui-renderer'
import { SegmentedControl, THEME } from '../components/DesignSystem'
import { DataChannelLabScreen } from './DataChannelLabScreen'
import { E2EEScreenLabScreen } from './E2EEScreenLabScreen'

type LabTab = 'e2ee' | 'datachannel'

const TABS = [
  { value: 'e2ee', label: 'E2EE & Screen' },
  { value: 'datachannel', label: 'DataChannel Bench' },
] as const

export function LabsScreen() {
  const insets = useSafeAreaInsets()
  const [tab, setTab] = useState<LabTab>('e2ee')

  return (
    <View layout={{ flex: 1 }} style={{ background: THEME.bg }}>
      <View layout={{ paddingTop: insets.top + 6, paddingBottom: 4, paddingHorizontal: 16 }}>
        <SegmentedControl options={TABS} value={tab} onChange={setTab} />
      </View>

      {tab === 'e2ee' ? <E2EEScreenLabScreen embedded /> : <DataChannelLabScreen embedded />}
    </View>
  )
}
