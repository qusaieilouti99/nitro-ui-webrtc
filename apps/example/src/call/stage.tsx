import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { isLiquidGlassSupported, LiquidGlassView } from 'nitro-ui-glass'
import {
  AnimationCurve,
  GestureRecognizerState,
  Image,
  PanGestureRecognizer,
  Text,
  View,
  type Animator,
  type ImageProps,
  type ViewRef,
  type ViewSpec,
} from 'nitro-ui-renderer'
import type { AudioTrack } from 'nitro-ui-webrtc'
import { useAudioLevel } from 'nitro-ui-webrtc/hooks'
import arrowBackIcon from '../assets/icons/arrow-back.svg'
import { Dot, DockButton, LevelBars, type Signal } from '../ui/kit'
import { spring, stopAnimator } from '../ui/motion'
import { color, font, radius } from '../ui/theme'
import { useTap } from '../ui/useTap'
import { useFileImage } from './ViewPanel'

/** The self view's size, and how far it keeps from the edges of the stage. */
const SELF_WIDTH = 96
const SELF_HEIGHT = 136
const SELF_MARGIN = 12

type Side = 'left' | 'right'
type Level = 'top' | 'bottom'

/**
 * Where the self view rests, as an offset from its laid-out spot in the top
 * right corner. Working in offsets means the first frame needs no measuring.
 */
function restingOffset(side: Side, level: Level, stage: { width: number; height: number }, ceiling: number, floor: number) {
  const across = Math.max(0, stage.width - SELF_MARGIN * 2 - SELF_WIDTH)
  const down = Math.max(0, stage.height - floor - SELF_HEIGHT - ceiling)
  return { x: side === 'left' ? -across : 0, y: level === 'bottom' ? down : 0, across, down }
}

/**
 * The small picture of yourself. Drag it and it follows the finger, let go and
 * it springs to the nearest corner, carrying a flick with it. Tap it to swap
 * the two pictures. It moves on a transform only, so nothing is laid out again.
 */
export function SelfView({
  ceiling,
  floor,
  onTap,
  children,
}: {
  /** How far from the top of the stage the picture may rest. */
  ceiling: number
  /** How much of the bottom of the stage is taken by controls. */
  floor: number
  onTap: () => void
  children: ReactNode
}) {
  const tile = useRef<ViewRef | null>(null)
  const snap = useRef<Animator | undefined>(undefined)
  const live = useRef({ side: 'right' as Side, level: 'top' as Level, ceiling, floor, dragging: false, base: { x: 0, y: 0 } })
  live.current.ceiling = ceiling
  live.current.floor = floor

  // When the controls underneath grow or shrink, a picture resting on them follows.
  useEffect(() => {
    const view = tile.current
    if (view === null) return
    try {
      const stage = view.parent?.getFrame()
      if (stage === undefined || !(stage.width > 0)) return
      const rest = restingOffset(live.current.side, live.current.level, stage, ceiling, floor)
      stopAnimator(snap.current)
      snap.current = spring(view, () => view.setTranslation(rest.x, rest.y, 0))
    } catch {
      // Not on screen yet. It starts in its corner anyway.
    }
  }, [ceiling, floor])

  useEffect(
    () => () => {
      stopAnimator(snap.current)
      snap.current = undefined
    },
    []
  )

  const tap = useTap(onTap, 'press')
  const gestures = useMemo(() => {
    const pan = new PanGestureRecognizer()
    pan.maximumNumberOfTouches = 1
    pan.onPan = (recognizer, view) => {
      const now = live.current
      try {
        // Measured against the stage, which stays put while the picture moves under the finger.
        const stageView = view.parent ?? view
        const state = recognizer.state
        const moved = recognizer.translation(stageView)
        if (state === GestureRecognizerState.Began || state === GestureRecognizerState.Changed) {
          if (!now.dragging) {
            stopAnimator(snap.current)
            snap.current = undefined
            now.dragging = true
            const at = view.translation
            now.base = { x: at.x, y: at.y }
          }
          view.setTranslation(now.base.x + moved.x, now.base.y + moved.y, 0)
          return
        }
        if (!now.dragging) return
        now.dragging = false
        const stage = stageView.getFrame()
        const edges = restingOffset('left', 'bottom', stage, now.ceiling, now.floor)
        // A flick lands where it was heading, not where the finger left it.
        const flick = state === GestureRecognizerState.Ended ? recognizer.velocity(stageView) : { x: 0, y: 0 }
        const x = now.base.x + moved.x + flick.x * 0.14
        const y = now.base.y + moved.y + flick.y * 0.14
        now.side = x < -edges.across / 2 ? 'left' : 'right'
        now.level = y > edges.down / 2 ? 'bottom' : 'top'
        const rest = restingOffset(now.side, now.level, stage, now.ceiling, now.floor)
        stopAnimator(snap.current)
        snap.current = spring(view, () => view.setTranslation(rest.x, rest.y, 0), 0.5, 0.76)
      } catch {
        now.dragging = false
      }
    }
    return [...tap, pan]
  }, [tap])

  return (
    <View
      ref={tile}
      style={{ background: color.stageStrip, borderColor: 0xf3f0e859, cornerRadius: radius.card }}
      layout={{
        position: 'absolute',
        right: SELF_MARGIN,
        top: ceiling,
        width: SELF_WIDTH,
        height: SELF_HEIGHT,
        borderWidth: 1,
        overflow: 'hidden',
      }}
      gestureRecognizers={gestures}
    >
      {children}
    </View>
  )
}

/** Moves a view to a scale and opacity over one meter interval, so the meter glides between readings. */
function glide(view: ViewSpec, scale: number, opacity: number): Animator | undefined {
  const apply = () => {
    view.setScale(scale, scale, 1)
    view.opacity = opacity
  }
  try {
    const animator = view.animate(0.1, AnimationCurve.Linear, apply)
    animator.startAnimation()
    return animator
  } catch {
    try {
      apply()
    } catch {
      // The view is gone.
    }
    return undefined
  }
}

/**
 * The microphone button. An orange ring opens behind it with your voice, read
 * from the local track, so you can see you are being heard before anyone says so.
 */
export function MicButton({
  track,
  muted,
  icon,
  onPress,
}: {
  track: AudioTrack | undefined
  muted: boolean
  icon: ImageProps['image']
  onPress: () => void
}) {
  const { level } = useAudioLevel(muted ? undefined : track, 80)
  const halo = useRef<ViewRef | null>(null)
  const active = useRef<Animator | undefined>(undefined)
  const drive = level <= 0 ? 0 : Math.min(1, Math.sqrt(level) * 1.7)
  useEffect(() => {
    const view = halo.current
    if (view === null) return
    stopAnimator(active.current)
    active.current = glide(view, 1 + drive * 0.42, drive > 0.05 ? 0.3 + drive * 0.5 : 0)
  }, [drive])
  useEffect(
    () => () => {
      stopAnimator(active.current)
      active.current = undefined
    },
    []
  )

  return (
    <View layout={{ width: 54, height: 54 }}>
      <View
        ref={halo}
        style={{ background: color.accent, cornerRadius: 27, opacity: 0 }}
        layout={{ position: 'absolute', left: 0, top: 0, width: 54, height: 54 }}
      />
      <DockButton icon={icon} kind={muted ? 'lit' : 'glass'} onPress={onPress} />
    </View>
  )
}

/**
 * Who is on the far end and whether they are making sound: a name and five
 * bars that open with the remote track's level. A loopback's far end starts
 * silenced, and a silenced track reads as zero, so there the pill offers to
 * switch the sound on.
 */
export function PeerMeter({
  name,
  track,
  audible,
  onListen,
}: {
  name: string
  track: AudioTrack | undefined
  /** The far end's audio is being played, so its level can be read. */
  audible: boolean
  onListen: () => void
}) {
  const { level, voiceDetected } = useAudioLevel(audible ? track : undefined, 80)
  const tap = useTap(audible ? undefined : onListen)
  return (
    <View
      style={{ background: color.scrim, cornerRadius: 15, borderColor: voiceDetected ? color.accent : color.clear }}
      layout={{ height: 30, flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 11, borderWidth: 1 }}
      gestureRecognizers={audible ? undefined : tap}
    >
      <Text fontSize={13} lineHeight={17} fontWeight="semibold" color={color.onStage} numberOfLines={1}>
        {name}
      </Text>
      {audible ? (
        <LevelBars level={level} tone={voiceDetected ? color.accent : color.onStage} />
      ) : (
        <Text fontSize={12} lineHeight={16} fontWeight="medium" color={color.onStageMuted} numberOfLines={1}>
          Tap to listen
        </Text>
      )}
    </View>
  )
}

/** A round glass control drawn with views instead of an icon. */
function GlassRound({ size, onPress, children }: { size: number; onPress: () => void; children: ReactNode }) {
  const tap = useTap(onPress, isLiquidGlassSupported ? 'none' : 'press')
  return (
    <LiquidGlassView
      interactive
      colorScheme="dark"
      style={{ cornerRadius: size / 2, background: isLiquidGlassSupported ? undefined : 0x3b2720cc }}
      layout={{ width: size, height: size, alignItems: 'center', justifyContent: 'center' }}
      gestureRecognizers={tap}
    >
      {children}
    </LiquidGlassView>
  )
}

/** Saves the frame on the stage. Drawn as a shutter: a ring, and a centre that fills while the PNG is written. */
export function ShutterButton({ busy, onPress }: { busy: boolean; onPress: () => void }) {
  return (
    <GlassRound size={40} onPress={onPress}>
      <View
        style={{ borderColor: color.onStage, cornerRadius: 11 }}
        layout={{ width: 22, height: 22, borderWidth: 2, alignItems: 'center', justifyContent: 'center' }}
      >
        <View style={{ background: busy ? color.accent : color.onStage, cornerRadius: 6 }} layout={{ width: 12, height: 12 }} />
      </View>
    </GlassRound>
  )
}

/** The way out of the call screen. */
export function BackButton({ onPress }: { onPress: () => void }) {
  return (
    <GlassRound size={40} onPress={onPress}>
      <Image image={arrowBackIcon} resizeMode="contain" style={{ tintColor: color.onStage }} layout={{ width: 20, height: 20 }} />
    </GlassRound>
  )
}

/**
 * The stage blinks white as a frame is saved. It is mounted for the blink
 * only, so it never sits between a finger and the controls.
 */
export function Flash({ shot }: { shot: number }) {
  const [showing, setShowing] = useState(false)
  const sheet = useRef<ViewRef | null>(null)
  useEffect(() => {
    if (shot === 0) return
    setShowing(true)
    const timer = setTimeout(() => setShowing(false), 420)
    return () => clearTimeout(timer)
  }, [shot])
  useEffect(() => {
    const view = sheet.current
    if (!showing || view === null) return
    let animator: Animator | undefined
    try {
      view.isUserInteractionEnabled = false
      animator = view.animate(0.36, AnimationCurve.EaseOut, () => {
        view.opacity = 0
      })
      animator.startAnimation()
    } catch {
      // The timer takes it away regardless.
    }
    return () => stopAnimator(animator)
  }, [showing, shot])
  if (!showing) return null
  return (
    <View
      ref={sheet}
      style={{ background: color.onStage, opacity: 0.55 }}
      layout={{ position: 'absolute', left: 0, right: 0, top: 0, bottom: 0 }}
    />
  )
}

/** The frame that was just saved, held in the corner for a moment the way a screenshot is. */
export function SnapshotThumb({ path, onPress }: { path: string; onPress: () => void }) {
  const picture = useFileImage(path)
  const tap = useTap(onPress, 'press')
  return (
    <View
      style={{ background: color.stageStrip, borderColor: color.onStage, cornerRadius: 10 }}
      layout={{ width: 60, height: 84, borderWidth: 2, overflow: 'hidden' }}
      gestureRecognizers={tap}
    >
      {picture !== undefined ? (
        <Image image={picture} resizeMode="cover" layout={{ position: 'absolute', left: 0, right: 0, top: 0, bottom: 0 }} />
      ) : null}
    </View>
  )
}

/** One of the five tools on the rail under the video. Its dot says what that part of the call is doing. */
export function RailButton({ label, signal, onPress }: { label: string; signal?: Signal; onPress: () => void }) {
  const tap = useTap(onPress, 'press')
  return (
    <View
      style={{ background: color.scrim, cornerRadius: 18 }}
      layout={{ flex: 1, height: 36, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6 }}
      gestureRecognizers={tap}
    >
      {signal !== undefined ? <Dot signal={signal} onStage /> : null}
      <Text fontSize={13} lineHeight={17} fontWeight="semibold" color={color.onStage} numberOfLines={1}>
        {label}
      </Text>
    </View>
  )
}

/** The measured line: codec, picture, frame rate, round trip, bitrate. Mono, because every part is a reading. */
export function Readings({ parts, onPress }: { parts: readonly string[]; onPress: () => void }) {
  const tap = useTap(onPress)
  return (
    <View layout={{ flexDirection: 'row', justifyContent: 'center' }}>
      <View
        style={{ background: color.scrimSoft, cornerRadius: 11 }}
        layout={{ height: 22, flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 12, flexShrink: 1 }}
        gestureRecognizers={tap}
      >
        {parts.map((part) => (
          <Text key={part} font={font.mono} fontSize={11.5} lineHeight={15} color={color.onStage} numberOfLines={1}>
            {part}
          </Text>
        ))}
      </View>
    </View>
  )
}
