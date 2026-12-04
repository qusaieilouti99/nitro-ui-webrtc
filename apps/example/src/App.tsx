import { Platform } from 'nitro-ui-core'
import { createBottomTabNavigator, NavigationContainer } from 'nitro-ui-navigation'
import { Appearance } from 'nitro-ui-renderer'
import diagnosticsIcon from './assets/icons/diagnostics.svg'
import shieldLabIcon from './assets/icons/shield-lab.svg'
import videoCallIcon from './assets/icons/video-call.svg'
import { AudioDiagnosticsScreen } from './screens/AudioDiagnosticsScreen'
import { CallHubScreen } from './screens/CallHubScreen'
import { LabsScreen } from './screens/LabsScreen'

// Editorial nitro-ui.com light theme across tab bar, inputs, and keyboard.
Appearance.setColorScheme('light')

const Tab = createBottomTabNavigator()

export function App() {
  return (
    <NavigationContainer>
      <Tab.Navigator>
        <Tab.Screen
          name="Live Call"
          component={CallHubScreen}
          options={{
            tabBarIcon: Platform.select({
              ios: { sfSymbol: 'video.fill' },
              android: videoCallIcon,
            }),
          }}
        />
        <Tab.Screen
          name="Labs"
          component={LabsScreen}
          options={{
            tabBarIcon: Platform.select({
              ios: { sfSymbol: 'lock.shield.fill' },
              android: shieldLabIcon,
            }),
          }}
        />
        <Tab.Screen
          name="Diagnostics"
          component={AudioDiagnosticsScreen}
          options={{
            tabBarIcon: Platform.select({
              ios: { sfSymbol: 'waveform.path.ecg' },
              android: diagnosticsIcon,
            }),
          }}
        />
      </Tab.Navigator>
    </NavigationContainer>
  )
}
