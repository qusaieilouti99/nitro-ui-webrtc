import { useState } from 'react'
import { View, useSafeAreaInsets } from 'nitro-ui-renderer'
import { ActionButton } from '../components/ActionButton'
import { THEME } from '../components/DesignSystem'
import { DataChannelLabScreen } from './DataChannelLabScreen'
import { E2EEScreenLabScreen } from './E2EEScreenLabScreen'

export function LabsScreen() {
  const insets = useSafeAreaInsets()
  const [tab, setTab] = useState<'e2ee' | 'datachannel'>('e2ee')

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
            label="E2EE & Screen"
            tone={tab === 'e2ee' ? 'primary' : 'neutral'}
            onPress={() => setTab('e2ee')}
          />
        </View>
        <View layout={{ flex: 1 }}>
          <ActionButton
            compact
            label="DataChannel Bench"
            tone={tab === 'datachannel' ? 'primary' : 'neutral'}
            onPress={() => setTab('datachannel')}
          />
        </View>
      </View>

      {tab === 'e2ee' ? <E2EEScreenLabScreen embedded /> : <DataChannelLabScreen embedded />}
    </View>
  )
}
