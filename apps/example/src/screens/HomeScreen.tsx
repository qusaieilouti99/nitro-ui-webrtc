import { useNavigation, type StackNavigationProp } from 'nitro-ui-navigation'
import { Image, ScrollView, ScrollViewContent, Text, View } from 'nitro-ui-renderer'
import type { DemoRoutes } from '../App'
import logo from '../assets/logo.svg'
import { Body, Display, Label, Mono, Rule } from '../ui/kit'
import { color, radius } from '../ui/theme'
import { usePagePadding } from '../ui/usePagePadding'
import { useTap } from '../ui/useTap'

/** The two studies under the call. Each isolates one thing the call also does. */
const STUDIES: readonly { route: Exclude<keyof DemoRoutes, 'Home' | 'Call'>; pkg: string; title: string; summary: string }[] = [
  {
    route: 'Messages',
    pkg: 'nitro-ui-webrtc-e2ee',
    title: 'Encrypted messages',
    summary: 'One message, from what you typed to the bytes on the wire.',
  },
  {
    route: 'ScreenShare',
    pkg: 'nitro-ui-webrtc-screen',
    title: 'Screen share',
    summary: 'The screen captured as a live video track.',
  },
]

export function HomeScreen() {
  const page = usePagePadding(20, 24)
  const navigation = useNavigation<StackNavigationProp<DemoRoutes>>()
  const openCall = useTap(() => navigation.navigate('Call'))

  return (
    <ScrollView style={{ background: color.paper }} showsVerticalScrollIndicator={false} contentInsetAdjustmentBehavior="never">
      <ScrollViewContent layout={page}>
        <Image image={logo} resizeMode="contain" layout={{ width: 61, height: 28 }} />

        <View layout={{ gap: 12, paddingTop: 28, paddingBottom: 28 }}>
          <Display size={40}>Video calls for NitroUI.</Display>
          <Body size={17} tone={color.ink} weight="medium">
            Chromium's WebRTC as native modules, with the media kept off the UI thread.
          </Body>
        </View>

        <Rule marks />
        <View layout={{ paddingTop: 20, paddingBottom: 22, gap: 8 }} gestureRecognizers={openCall}>
          <Label>nitro-ui-webrtc + processors + e2ee</Label>
          <View layout={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
            <Display size={30}>Call</Display>
            <Text fontSize={22} lineHeight={30} color={color.accentText}>
              →
            </Text>
          </View>
          <Body>One live call with everything in it: camera looks, messages, and encryption you can watch.</Body>
        </View>
        <Rule marks />
        {STUDIES.map((study) => (
          <View key={study.route}>
            <StudyRow pkg={study.pkg} title={study.title} summary={study.summary} onPress={() => navigation.navigate(study.route)} />
            <Rule marks />
          </View>
        ))}

        <View layout={{ paddingTop: 28, gap: 12 }}>
          <View
            style={{ background: color.ink, cornerRadius: radius.control }}
            layout={{ height: 44, paddingHorizontal: 14, flexDirection: 'row', alignItems: 'center', gap: 8, alignSelf: 'flex-start' }}
          >
            <Mono tone={color.accent}>$</Mono>
            <Mono tone={color.paper}>bun add nitro-ui-webrtc</Mono>
          </View>
          <Body size={13}>Video is drawn by nitro-ui-webrtc-view in every demo.</Body>
        </View>
      </ScrollViewContent>
    </ScrollView>
  )
}

function StudyRow({ pkg, title, summary, onPress }: { pkg: string; title: string; summary: string; onPress: () => void }) {
  const tap = useTap(onPress)
  return (
    <View layout={{ paddingVertical: 18, gap: 6 }} gestureRecognizers={tap}>
      <Label>{pkg}</Label>
      <View layout={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
        <Text fontSize={19} lineHeight={24} fontWeight="semibold" color={color.ink}>
          {title}
        </Text>
        <Text fontSize={19} lineHeight={24} color={color.accentText}>
          →
        </Text>
      </View>
      <Body>{summary}</Body>
    </View>
  )
}
