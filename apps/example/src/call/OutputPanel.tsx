import { View } from 'nitro-ui-renderer'
import type { AudioRoute } from 'nitro-ui-webrtc'
import { Body, Button, Chip, Label, Mono } from '../ui/kit'

/** `webrtc-frame-3F2A9C1E-….png` is long. Keep the start and the extension. */
function fileName(path: string): string {
  const name = path.slice(path.lastIndexOf('/') + 1)
  return name.length <= 30 ? name : `${name.slice(0, 21)}…${name.slice(name.lastIndexOf('.'))}`
}

/**
 * Where the call's sound goes (every audio route the system offers) and
 * saving the frame on screen as a PNG snapshot.
 */
export function OutputPanel({
  routes,
  onRoute,
  snapshot,
  saving,
  onSnapshot,
}: {
  /** From `AudioSession.getAvailableRoutes()`, kept current by its route change listener. */
  routes: readonly AudioRoute[]
  onRoute: (route: AudioRoute) => void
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
          <Button compact kind="outline" label="Save a PNG" disabled={saving} onPress={onSnapshot} />
        </View>
        {snapshot !== undefined ? (
          <Mono lines={1}>{`Saved ${fileName(snapshot)}`}</Mono>
        ) : (
          <Body size={13}>Captures the current decoded video frame from the view as a PNG file.</Body>
        )}
      </View>
    </View>
  )
}
