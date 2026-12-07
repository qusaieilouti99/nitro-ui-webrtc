import { useState } from 'react'
import { useNavigation, type StackNavigationProp } from 'nitro-ui-navigation'
import { Image, ScrollView, ScrollViewContent, Text, View } from 'nitro-ui-renderer'
import { WebRTCDebug } from 'nitro-ui-webrtc'
import type { DemoRoutes } from '../App'
import logo from '../assets/logo.svg'
import { denoiseSupport } from '../audio/denoise'
import { segmentationName, studioCapabilities } from '../studio/studio'
import { Body, Button, Display, Dot, Mono, Rule } from '../ui/kit'
import { color, font, radius } from '../ui/theme'
import { usePagePadding } from '../ui/usePagePadding'
import { useTap } from '../ui/useTap'

/**
 * The three studies under the call. Each isolates one thing the call also
 * does, so it can be watched on its own.
 */
const STUDIES: readonly { route: Exclude<keyof DemoRoutes, 'Home' | 'Call'>; title: string; summary: string }[] = [
  {
    route: 'ScreenShare',
    title: 'Screen share',
    summary: 'The screen as a live video track, with what the phone plays mixed into the microphone.',
  },
  {
    route: 'Messages',
    title: 'Encrypted messages',
    summary: 'One message, from what you typed to the bytes on the wire.',
  },
  {
    route: 'Diagnostics',
    title: 'Diagnostics',
    summary: 'What this build links, what a denoised frame costs, and two loopbacks that prove the stack.',
  },
]

/** Every package in the stack, bottom to top, with the one thing it adds. */
const STACK: readonly { name: string; adds: string }[] = [
  { name: 'nitro-ui-webrtc', adds: 'Connections, tracks, audio routes' },
  { name: 'nitro-ui-webrtc-view', adds: 'Video drawn natively' },
  { name: 'nitro-ui-webrtc-processors', adds: 'Background, light, touch-up, looks' },
  { name: 'nitro-ui-webrtc-noise-suppression', adds: 'DeepFilterNet3 on the microphone' },
  { name: 'nitro-ui-webrtc-screen', adds: 'The screen and its sound' },
  { name: 'nitro-ui-webrtc-e2ee', adds: 'Sealed frames and messages' },
  { name: 'nitro-ui-webrtc-web-compat', adds: "The browser's own API names" },
]

/** What the call will be able to do on this build, asked once when the app opens. */
function readCall(): readonly { name: string; value: string; ready: boolean }[] {
  const video = studioCapabilities()
  const noise = denoiseSupport()
  let sealsMedia = false
  try {
    sealsMedia = WebRTCDebug.getStats().supportsNativeFrameEncryption
  } catch {}
  return [
    {
      name: 'Video studio',
      value: video.supportsPersonSegmentation ? segmentationName(video.segmentationBackend) : video.supportsGpuPipeline ? 'Light and looks' : 'Not in this build',
      ready: video.supportsGpuPipeline,
    },
    { name: 'Neural denoise', value: noise.usable ? 'DeepFilterNet3' : 'Not in this build', ready: noise.usable },
    { name: 'Encryption', value: sealsMedia ? 'Media and messages' : 'Messages', ready: true },
  ]
}

export function HomeScreen() {
  const page = usePagePadding(20, 32)
  const navigation = useNavigation<StackNavigationProp<DemoRoutes>>()
  const [call] = useState(readCall)
  const openCall = useTap(() => navigation.navigate('Call'), 'none')

  return (
    <ScrollView style={{ background: color.paper }} showsVerticalScrollIndicator={false} contentInsetAdjustmentBehavior="never">
      <ScrollViewContent layout={page}>
        <Image image={logo} resizeMode="contain" layout={{ width: 61, height: 28 }} />

        <View layout={{ gap: 12, paddingTop: 30, paddingBottom: 26 }}>
          <Display size={44}>Video calls for NitroUI.</Display>
          <Body size={17} tone={color.ink}>
            Chromium's WebRTC as seven native modules. Everything on this page runs on this phone, live.
          </Body>
        </View>

        {/* The call is the showcase: a small stage, like the one it opens. */}
        <View
          style={{ background: color.stage, cornerRadius: radius.stage }}
          layout={{ padding: 20, gap: 18 }}
          gestureRecognizers={openCall}
        >
          <View layout={{ gap: 6 }}>
            <Display size={32} tone={color.onStage}>
              Call
            </Display>
            <Body tone={color.onStageMuted}>
              One live call with the whole stack in it. Loop it back on this phone, or bring a second one.
            </Body>
          </View>
          <View>
            {call.map((part) => (
              <View key={part.name}>
                <View style={{ background: color.stageRule }} layout={{ height: 1 }} />
                <View layout={{ height: 40, flexDirection: 'row', alignItems: 'center', gap: 10 }}>
                  <Dot signal={part.ready ? 'ready' : 'off'} onStage />
                  <View layout={{ flex: 1 }}>
                    <Text fontSize={15} lineHeight={20} fontWeight="medium" color={color.onStage} numberOfLines={1}>
                      {part.name}
                    </Text>
                  </View>
                  <Text fontSize={14} lineHeight={19} color={color.onStageMuted} numberOfLines={1}>
                    {part.value}
                  </Text>
                </View>
              </View>
            ))}
            <View style={{ background: color.stageRule }} layout={{ height: 1 }} />
          </View>
          <View layout={{ flexDirection: 'row' }}>
            <Button grow kind="onStage" label="Open the call" onPress={() => navigation.navigate('Call')} />
          </View>
        </View>

        <View layout={{ paddingTop: 10 }}>
          {STUDIES.map((study, index) => (
            <View key={study.route}>
              {index > 0 ? <Rule /> : null}
              <StudyRow title={study.title} summary={study.summary} onPress={() => navigation.navigate(study.route)} />
            </View>
          ))}
        </View>

        <Rule marks />
        <View layout={{ paddingTop: 22, gap: 12 }}>
          <Display size={24}>The stack</Display>
          <View>
            {STACK.map((entry) => (
              <View key={entry.name} layout={{ paddingVertical: 8, gap: 1 }}>
                <Text font={font.mono} fontSize={12.5} lineHeight={17} color={color.ink} numberOfLines={1}>
                  {entry.name}
                </Text>
                <Body size={13.5}>{entry.adds}</Body>
              </View>
            ))}
          </View>
          <View
            style={{ background: color.ink, cornerRadius: radius.control }}
            layout={{ height: 44, paddingHorizontal: 14, flexDirection: 'row', alignItems: 'center', gap: 8, alignSelf: 'flex-start', marginTop: 6 }}
          >
            <Mono tone={color.accent}>$</Mono>
            <Mono tone={color.paper}>bun add nitro-ui-webrtc</Mono>
          </View>
        </View>
      </ScrollViewContent>
    </ScrollView>
  )
}

/** One study: what it is, what it shows, and a plain word that says the row opens. */
function StudyRow({ title, summary, onPress }: { title: string; summary: string; onPress: () => void }) {
  const tap = useTap(onPress)
  return (
    <View layout={{ paddingVertical: 18, flexDirection: 'row', alignItems: 'center', gap: 16 }} gestureRecognizers={tap}>
      <View layout={{ flex: 1, gap: 4 }}>
        <Display size={24}>{title}</Display>
        <Body>{summary}</Body>
      </View>
      <View style={{ borderColor: color.rule, cornerRadius: 17 }} layout={{ height: 34, paddingHorizontal: 14, borderWidth: 1, justifyContent: 'center' }}>
        <Text fontSize={14} lineHeight={18} fontWeight="semibold" color={color.ink}>
          Open
        </Text>
      </View>
    </View>
  )
}
