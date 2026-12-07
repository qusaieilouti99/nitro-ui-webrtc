import { useMemo } from 'react'
import { Image, View } from 'nitro-ui-renderer'
import { ImageFactory, ImageLoader } from 'nitro-ui-renderer/hybrids'
import type { VideoFit } from 'nitro-ui-webrtc-view'
import { Body, Button, Mono, Rule, Segmented, SettingRow, StatStrip, Title, Toggle } from '../ui/kit'
import { color, radius } from '../ui/theme'
import { bitrate, type CallFigures } from './stats'

const FITS = [
  { value: 'cover', label: 'Fill' },
  { value: 'contain', label: 'Fit' },
] as const

/** `webrtc-frame-3F2A9C1E-….png` is long. Keep the start and the extension. */
function fileName(path: string): string {
  const name = path.slice(path.lastIndexOf('/') + 1)
  return name.length <= 26 ? name : `${name.slice(0, 17)}…${name.slice(name.lastIndexOf('.'))}`
}

/** A loader for a PNG on disk. `ImageFactory` takes a plain path, never a `file://` URL. */
export function useFileImage(path: string | undefined): ImageLoader | undefined {
  return useMemo(() => {
    if (path === undefined) return undefined
    const plain = path.startsWith('file://') ? path.slice('file://'.length) : path
    try {
      return new ImageLoader(() => ImageFactory.loadFromFileAsync(plain))
    } catch {
      return undefined
    }
  }, [path])
}

function picture(side: CallFigures['sent']): string {
  if (side === undefined) return '—'
  return side.fps !== undefined ? `${side.width}×${side.height} at ${Math.round(side.fps)}` : `${side.width}×${side.height}`
}

/**
 * How the video view draws, a frame saved from it, and what the connection is
 * doing. Fit and mirror are view props: they change what this phone draws and
 * nothing about what is sent.
 */
export function ViewPanel({
  fit,
  onFit,
  mirror,
  onMirror,
  frontCamera,
  snapshot,
  saving,
  onSnapshot,
  figures,
  live,
}: {
  fit: VideoFit
  onFit: (fit: VideoFit) => void
  mirror: boolean
  onMirror: (mirror: boolean) => void
  frontCamera: boolean
  /** Where the last PNG was written. */
  snapshot: string | undefined
  /** A PNG is being written. The view waits for its next frame first. */
  saving: boolean
  onSnapshot: () => void
  figures: CallFigures
  live: boolean
}) {
  const preview = useFileImage(snapshot)
  return (
    <View layout={{ gap: 12 }}>
      <View>
        <View layout={{ height: 40, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
          <Title>Picture in its frame</Title>
          <Segmented options={FITS} value={fit} onChange={onFit} />
        </View>
        <SettingRow tight title="Mirror my camera" note={frontCamera ? 'Only on this phone. The far end sees you unmirrored.' : 'The back camera is never mirrored.'}>
          <Toggle value={mirror && frontCamera} disabled={!frontCamera} onChange={onMirror} />
        </SettingRow>
      </View>

      <Rule />
      <View layout={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
        <View
          style={{ background: color.strip, borderColor: color.rule, cornerRadius: radius.control }}
          layout={{ width: 54, height: 72, borderWidth: 1, overflow: 'hidden', alignItems: 'center', justifyContent: 'center' }}
        >
          {preview !== undefined ? (
            <Image image={preview} resizeMode="cover" layout={{ position: 'absolute', left: 0, right: 0, top: 0, bottom: 0 }} />
          ) : (
            <View style={{ borderColor: color.faint, cornerRadius: 9 }} layout={{ width: 18, height: 18, borderWidth: 2 }} />
          )}
        </View>
        <View layout={{ flex: 1, gap: 4 }}>
          <Title>Snapshot</Title>
          {snapshot !== undefined ? (
            <Mono size={11.5} tone={color.muted} lines={1}>
              {fileName(snapshot)}
            </Mono>
          ) : (
            <Body size={13}>Saves the frame on screen as a PNG, effects included.</Body>
          )}
        </View>
        <Button compact kind="outline" label={saving ? 'Saving…' : snapshot === undefined ? 'Take' : 'Retake'} disabled={saving} onPress={onSnapshot} />
      </View>

      <Rule />
      <View layout={{ gap: 8 }}>
        <Title>Connection</Title>
        {live ? (
          <>
            <StatStrip
              items={[
                { label: 'video', value: figures.videoCodec ?? '—' },
                { label: 'audio', value: figures.audioCodec ?? '—' },
                { label: 'round trip', value: figures.roundTripMs !== undefined ? `${figures.roundTripMs} ms` : '—' },
                { label: 'lost', value: String(figures.packetsLost) },
              ]}
            />
            <StatStrip
              items={[
                { label: 'sending', value: picture(figures.sent) },
                { label: 'up', value: bitrate(figures.sendKbps) },
                { label: 'down', value: bitrate(figures.receiveKbps) },
              ]}
            />
          </>
        ) : (
          <Body size={13}>Start a call to read the codec, round trip, bitrate and frame rate from the live connection.</Body>
        )}
      </View>
    </View>
  )
}
