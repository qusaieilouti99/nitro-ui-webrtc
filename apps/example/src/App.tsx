import { createStackNavigator, NavigationContainer } from 'nitro-ui-navigation'
import { Appearance } from 'nitro-ui-renderer'
import { CallScreen } from './screens/CallScreen'
import { DiagnosticsScreen } from './screens/DiagnosticsScreen'
import { HomeScreen } from './screens/HomeScreen'
import { MessagesScreen } from './screens/MessagesScreen'
import { ScreenShareScreen } from './screens/ScreenShareScreen'

// The app is drawn on NitroUI's paper palette, so native bars and keyboards stay light.
Appearance.setColorScheme('light')

export type DemoRoutes = {
  Home: undefined
  Call: undefined
  Messages: undefined
  ScreenShare: undefined
  Diagnostics: undefined
}

const Stack = createStackNavigator<DemoRoutes>()

// Render a custom paper-colored back row inside each screen so Android never draws a white toolbar.
const hiddenHeader = { headerShown: false }

export function App() {
  return (
    <NavigationContainer>
      <Stack.Navigator>
        <Stack.Screen name="Home" component={HomeScreen} options={hiddenHeader} />
        <Stack.Screen name="Call" component={CallScreen} options={hiddenHeader} />
        <Stack.Screen name="Messages" component={MessagesScreen} options={hiddenHeader} />
        <Stack.Screen name="ScreenShare" component={ScreenShareScreen} options={hiddenHeader} />
        <Stack.Screen name="Diagnostics" component={DiagnosticsScreen} options={hiddenHeader} />
      </Stack.Navigator>
    </NavigationContainer>
  )
}
