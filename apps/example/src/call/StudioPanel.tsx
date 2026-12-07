import { useEffect, useRef, useState } from 'react'
import { Platform } from 'nitro-ui-core'
import { Keyboard, View } from 'nitro-ui-renderer'
import {
  LOOKS,
  SCENES,
  STUDIO_COLORS,
  activeStages,
  isAdjustable,
  resetStudio,
  scenePath,
  segmentationName,
  setStudio,
  setStudioProblem,
  studioCapabilities,
  useStudio,
  useStudioStats,
} from '../studio/studio'
import { Banner, Body, Button, Chip, Field, Segmented, SettingRow, Slider, StatStrip, Swatch, Title, Toggle } from '../ui/kit'
import { color } from '../ui/theme'
import { useTap } from '../ui/useTap'

type Stage = 'background' | 'light' | 'touchup' | 'look'

const STAGES = [
  { value: 'background', label: 'Background' },
  { value: 'light', label: 'Light' },
  { value: 'touchup', label: 'Touch-up' },
  { value: 'look', label: 'Look' },
] as const

const BACKGROUNDS = [
  { value: 'none', label: 'Off' },
  { value: 'blur', label: 'Blur' },
  { value: 'color', label: 'Colour' },
  { value: 'image', label: 'Scene' },
] as const

const QUALITIES = [
  { value: 'fast', label: 'Fast' },
  { value: 'balanced', label: 'Balanced' },
] as const

/** -0.25 reads as `−25`, 0.4 as `+40`, and the middle as `0`. */
function signed(value: number): string {
  const points = Math.round(value * 100)
  return points === 0 ? '0' : points > 0 ? `+${points}` : `−${Math.abs(points)}`
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** Remembered between visits to the deck, so the stage being tuned is still the one showing. */
let lastStage: Stage = 'background'

/**
 * The camera's whole pipeline, live. Four stages run in a fixed order before
 * the encoder (background, light, touch-up, look), and each keeps its settings
 * while the others change. `snapshot` is the last frame saved from the stage,
 * offered as a scene to stand in front of.
 *
 * Every child keeps its slot when `compact` hides the rest, so the field that
 * has the keyboard is never remounted.
 */
export function StudioPanel({
  track,
  snapshot,
  compact = false,
}: {
  track: { readonly id: string } | undefined
  snapshot: string | undefined
  /** The keyboard is up. Only the field being typed in is drawn. */
  compact?: boolean
}) {
  const studio = useStudio()
  const active = activeStages(studio)
  const anyActive = active.background || active.lighting || active.beauty || active.look
  const stats = useStudioStats(track, anyActive)
  const capabilities = studioCapabilities()
  const [stage, setStage] = useState<Stage>(lastStage)
  const pick = (next: Stage) => {
    lastStage = next
    setStage(next)
  }
  const reset = useTap(resetStudio)

  return (
    <View layout={{ gap: 14 }}>
      {compact ? null : <Segmented options={STAGES} value={stage} onChange={pick} fill />}

      {studio.problem !== undefined ? <Banner onDismiss={() => setStudioProblem(undefined)}>{studio.problem}</Banner> : null}

      {stage === 'background' ? (
        <Background compact={compact} snapshot={snapshot} segmentation={capabilities.supportsPersonSegmentation} virtual={capabilities.supportsVirtualBackground} />
      ) : stage === 'light' ? (
        <View>
          <SettingRow tight title="Lift a dark room" note="Raises the shadows when the scene is dim and leaves a bright one alone.">
            <Toggle
              value={studio.lighting.auto}
              disabled={!capabilities.supportsLowLightEnhancement}
              onChange={(auto) => setStudio({ lighting: { auto } })}
            />
          </SettingRow>
          <Slider label="Most lift" value={studio.lighting.strength} disabled={!studio.lighting.auto} onChange={(strength) => setStudio({ lighting: { strength } })} />
          <Slider label="Exposure" min={-1} max={1} format={signed} value={studio.lighting.exposure} onChange={(exposure) => setStudio({ lighting: { exposure } })} />
          <Slider label="Contrast" min={-1} max={1} format={signed} value={studio.lighting.contrast} onChange={(contrast) => setStudio({ lighting: { contrast } })} />
          <Slider label="Warmth" min={-1} max={1} format={signed} value={studio.lighting.warmth} onChange={(warmth) => setStudio({ lighting: { warmth } })} />
        </View>
      ) : stage === 'touchup' ? (
        <View>
          <SettingRow tight title="Touch up" note="Smooths the picture while keeping its edges. It does not look for a face.">
            <Toggle value={studio.beauty.enabled} disabled={!capabilities.supportsBeauty} onChange={(enabled) => setStudio({ beauty: { enabled } })} />
          </SettingRow>
          <Slider label="Smoothing" value={studio.beauty.smoothing} disabled={!studio.beauty.enabled} onChange={(smoothing) => setStudio({ beauty: { smoothing } })} />
          <Slider label="Brighten" value={studio.beauty.brighten} disabled={!studio.beauty.enabled} onChange={(brighten) => setStudio({ beauty: { brighten } })} />
        </View>
      ) : (
        <View layout={{ gap: 10 }}>
          <View layout={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
            {LOOKS.map((entry) => (
              <Chip key={entry.filter} label={entry.name} selected={entry.filter === studio.look.filter} onPress={() => setStudio({ look: { filter: entry.filter } })} />
            ))}
          </View>
          {isAdjustable(studio.look.filter) ? (
            <Slider label="Strength" value={studio.look.strength} onChange={(strength) => setStudio({ look: { strength } })} />
          ) : (
            <Body size={13}>
              {studio.look.filter === 'none' ? 'The look is drawn last, over the background, light and touch-up.' : 'This look has a single setting.'}
            </Body>
          )}
        </View>
      )}

      {compact ? null : (
      <View layout={{ gap: 8 }}>
        <StatStrip
          items={[
            { label: 'frame', value: stats !== undefined && anyActive ? `${stats.averageProcessTimeMs.toFixed(1)} ms` : '—' },
            { label: 'mask', value: stats !== undefined && active.background ? `${stats.averageSegmentationTimeMs.toFixed(1)} ms` : '—' },
            { label: 'luma', value: stats !== undefined && studio.lighting.auto ? stats.detectedLuma.toFixed(2) : '—' },
            { label: 'lift', value: stats !== undefined && studio.lighting.auto ? stats.appliedLowLightBoost.toFixed(2) : '—' },
            { label: 'dropped', value: stats !== undefined && anyActive ? String(stats.droppedFrames) : '—' },
          ]}
        />
        <View layout={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 12 }}>
          <View layout={{ flex: 1 }}>
            <Body size={12.5} lines={2}>
              {anyActive
                ? `Drawn with ${Platform.OS === 'ios' ? 'Metal' : 'OpenGL ES'} before the encoder. A frame has 33 ms at 30 fps.`
                : 'Nothing is switched on, so frames go to the encoder untouched.'}
            </Body>
          </View>
          {anyActive ? (
            <View layout={{ paddingVertical: 4, paddingLeft: 8 }} gestureRecognizers={reset}>
              <Body size={13} weight="semibold" tone={color.ink}>
                Reset
              </Body>
            </View>
          ) : null}
        </View>
      </View>
      )}
    </View>
  )
}

/** Blur, a flat backdrop, or a picture behind whoever is on camera. All three need the person cut out first. */
function Background({
  compact,
  snapshot,
  segmentation,
  virtual,
}: {
  compact: boolean
  snapshot: string | undefined
  segmentation: boolean
  virtual: boolean
}) {
  const { background } = useStudio()
  const [painting, setPainting] = useState<string | undefined>(undefined)
  const [typing, setTyping] = useState(false)
  const [path, setPath] = useState('')
  const mounted = useRef(true)
  const paintGen = useRef(0)

  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
      paintGen.current += 1
    }
  }, [])

  if (!segmentation) {
    return <Banner kind="note">{`${segmentationName(studioCapabilities().segmentationBackend)} is all this build has, so there is no way to tell a person from the room. Light, touch-up and looks still work.`}</Banner>
  }

  const paintScene = (name: string) => {
    if (painting === name) return
    const gen = ++paintGen.current
    setPainting(name)
    setTyping(false)
    scenePath(name)
      .then((imagePath) => {
        if (mounted.current && paintGen.current === gen) {
          setStudio({ background: { mode: 'image', imagePath, imageSource: name } })
        }
      })
      .catch((error) => {
        if (mounted.current && paintGen.current === gen) {
          setStudioProblem(`The ${name} scene could not be painted. ${describe(error)}`)
        }
      })
      .finally(() => {
        if (mounted.current && paintGen.current === gen) setPainting(undefined)
      })
  }

  return (
    <View layout={{ gap: 10 }}>
      {compact ? null : (
        <Segmented
          options={BACKGROUNDS}
          value={background.mode}
          fill
          onChange={(mode) => {
            paintGen.current += 1
            setPainting(undefined)
            setStudio({ background: { mode } })
            if (mode === 'image' && background.imagePath === undefined && virtual) paintScene(SCENES[0].name)
          }}
        />
      )}

      {background.mode === 'none' ? (
        <Body size={13}>The room behind you is sent as it is.</Body>
      ) : background.mode === 'blur' ? (
        <Slider label="Blur" value={background.blur} onChange={(blur) => setStudio({ background: { blur } })} />
      ) : background.mode === 'color' ? (
        <View layout={{ flexDirection: 'row', gap: 6 }}>
          {STUDIO_COLORS.map((hex) => (
            <Swatch key={hex} hex={hex} selected={background.color === hex} onPress={() => setStudio({ background: { color: hex } })} />
          ))}
        </View>
      ) : !virtual ? (
        <Banner kind="note">This build cannot put a picture behind a person.</Banner>
      ) : (
        <View layout={{ gap: 8 }}>
          {compact ? null : (
          <View layout={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
            {SCENES.map((scene) => (
              <Chip
                key={scene.name}
                label={painting === scene.name ? 'Painting…' : scene.name}
                selected={background.imageSource === scene.name}
                onPress={() => paintScene(scene.name)}
              />
            ))}
            <Chip
              label="Last snapshot"
              selected={background.imageSource === 'snapshot'}
              disabled={snapshot === undefined}
              onPress={() => {
                setTyping(false)
                if (snapshot !== undefined) setStudio({ background: { mode: 'image', imagePath: snapshot, imageSource: 'snapshot' } })
              }}
            />
            <Chip label="A file…" selected={typing || background.imageSource === 'file'} onPress={() => setTyping((open) => !open)} />
          </View>
          )}
          {typing ? (
            <View layout={{ flexDirection: 'row', gap: 8 }}>
              <Field grow placeholder="/path/to/picture.jpg" defaultValue={path} onChange={setPath} />
              <Button
                label="Use"
                kind="outline"
                disabled={path.trim().length === 0}
                onPress={() => {
                  Keyboard.dismiss({ animated: true }).catch(() => {})
                  setStudio({ background: { mode: 'image', imagePath: path.trim(), imageSource: 'file' } })
                }}
              />
            </View>
          ) : snapshot === undefined ? (
            <Body size={12.5}>Scenes are painted on this phone and saved as files. Take a snapshot to stand in front of it.</Body>
          ) : null}
        </View>
      )}

      {background.mode !== 'none' && !compact ? (
        <View>
          <Slider label="Soft edge" value={background.edge} onChange={(edge) => setStudio({ background: { edge } })} />
          {Platform.OS === 'ios' ? (
            <View layout={{ height: 40, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
              <Title size={14}>Mask quality</Title>
              <Segmented options={QUALITIES} value={background.quality} onChange={(quality) => setStudio({ background: { quality } })} />
            </View>
          ) : null}
        </View>
      ) : null}
    </View>
  )
}
