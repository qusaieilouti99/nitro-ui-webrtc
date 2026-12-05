import { Platform } from 'nitro-ui-core'
import { View } from 'nitro-ui-renderer'
import type { AudioRoute } from 'nitro-ui-webrtc'
import { Body, Button, Chip, Label, Mono } from '../ui/kit'

/** `webrtc-frame-3F2A9C1E-….png` is long. Keep the start and the extension. */
function fileName(path: string): string {
  const name = path.slice(path.lastIndexOf('/') + 1)
  return name.length <= 30 ? name : `${name.slice(0, 21)}…${name.slice(name.lastIndexOf('.'))}`
}

/**
 * Where the call's sound and picture go: every audio route the system offers,
 * the native picture in picture window, and the frame on screen saved as a PNG.
 */
export function OutputPanel({
  routes,
  onRoute,
  pictureInPicture,
  onPictureInPicture,
  snapshot,
  saving,
  onSnapshot,
}: {
  /** From `AudioSession.getAvailableRoutes()`, kept current by its route change listener. */
  routes: readonly AudioRoute[]
  onRoute: (route: AudioRoute) => void
  /** The picture in picture window was opened from here and not closed since. */
  pictureInPicture: boolean
  onPictureInPicture: () => void
  /** Where the last PNG was written. */
  snapshot: string | undefined
  /** A PNG is being written. The view waits for its next frame first. */
  saving: boolean
  onSnapshot: () => void
}) {
  return (
    <View layout={{ gap: 12 }}>
      <View layout={{ gap: 8 }}>
        <Label>{routes.length === 1 ? 'Audio output · 1 route' : `Audio output · ${routes.length} routes`}</Label>
        {routes.length === 0 ? (
          <Body size={13}>The system has not reported an output yet.</Body>
        ) : (
          <View layout={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
            {routes.map((route) => (
              <Chip key={route.id} label={route.name} selected={route.isActive} onPress={() => onRoute(route)} />
            ))}
          </View>
        )}
      </View>

      <View layout={{ gap: 8 }}>
        <View layout={{ flexDirection: 'row', gap: 8 }}>
          <Button
            compact
            kind="outline"
            label={pictureInPicture ? 'Close picture in picture' : 'Picture in picture'}
            onPress={onPictureInPicture}
          />
          <Button compact kind="outline" label="Save a PNG" disabled={saving} onPress={onSnapshot} />
        </View>
        {snapshot !== undefined ? (
          <Mono lines={1}>{`Saved ${fileName(snapshot)}`}</Mono>
        ) : (
          <Body size={13}>
            {Platform.OS === 'ios'
              ? 'The video floats over other apps. In a call it also does when you leave this one.'
              : 'The video floats over other apps while this one shrinks to a corner.'}
          </Body>
        )}
      </View>
    </View>
  )
}
