import { Platform } from 'nitro-ui-core'
import { createBottomTabNavigator, NavigationContainer } from 'nitro-ui-navigation'
import exploreIcon from './assets/icons/explore.svg'
import homeIcon from './assets/icons/home.svg'
import { AudioDiagnosticsScreen } from './screens/AudioDiagnosticsScreen'
import { DataChannelLabScreen } from './screens/DataChannelLabScreen'
import { E2EEScreenLabScreen } from './screens/E2EEScreenLabScreen'
import { LoopbackCallScreen } from './screens/LoopbackCallScreen'

const Tab = createBottomTabNavigator()

export function App() {
  return (
    <NavigationContainer>
      <Tab.Navigator>
        <Tab.Screen
          name="Call Lab"
          component={LoopbackCallScreen}
          options={{
            tabBarIcon: Platform.select({
              ios: { sfSymbol: 'video.fill' },
              android: homeIcon,
            }),
          }}
        />
        <Tab.Screen
          name="DataChannel"
          component={DataChannelLabScreen}
          options={{
            tabBarIcon: Platform.select({
              ios: { sfSymbol: 'bolt.horizontal.fill' },
              android: exploreIcon,
            }),
          }}
        />
        <Tab.Screen
          name="E2EE"
          component={E2EEScreenLabScreen}
          options={{
            tabBarIcon: Platform.select({
              ios: { sfSymbol: 'lock.shield.fill' },
              android: exploreIcon,
            }),
          }}
        />
        <Tab.Screen
          name="Diagnostics"
          component={AudioDiagnosticsScreen}
          options={{
            tabBarIcon: Platform.select({
              ios: { sfSymbol: 'waveform.path.ecg' },
              android: exploreIcon,
            }),
          }}
        />
      </Tab.Navigator>
    </NavigationContainer>
  )
}
