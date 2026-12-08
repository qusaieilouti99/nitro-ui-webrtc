import { useEffect, useMemo, useRef, type ReactNode, type Ref } from 'react'
import { isLiquidGlassSupported, LiquidGlassView } from 'nitro-ui-glass'
import { useNavigation } from 'nitro-ui-navigation'
import {
  Application,
  GestureRecognizerState,
  Image,
  PanGestureRecognizer,
  Text,
  TextInput,
  View,
  type Animator,
  type ImageProps,
  type LayoutLength,
  type TextInputRef,
  type ViewRef,
} from 'nitro-ui-renderer'
import arrowBackIcon from '../assets/icons/arrow-back.svg'
import { spring, stopAnimator } from './motion'
import { color, font, radius } from './theme'
import { useTap } from './useTap'

/** Seamless warm-paper back row so Android and iOS share identical edge-to-edge chrome. */
export function BackRow({ label = 'Home' }: { label?: string }) {
  const navigation = useNavigation()
  const back = useTap(() => navigation.goBack())
  return (
    <View layout={{ flexDirection: 'row', alignItems: 'center' }}>
      <View
        layout={{ flexDirection: 'row', alignItems: 'center', gap: 6, paddingVertical: 6, paddingRight: 16 }}
        gestureRecognizers={back}
      >
        <Image image={arrowBackIcon} resizeMode="contain" style={{ tintColor: color.ink }} layout={{ width: 18, height: 18 }} />
        <Text fontSize={14} lineHeight={18} fontWeight="medium" color={color.muted}>
          {label}
        </Text>
      </View>
    </View>
  )
}

/** Serif headline. */
export function Display({ children, size = 34, tone = color.ink, lines }: { children: string; size?: number; tone?: number; lines?: number }) {
  return (
    <Text font={font.serif} fontSize={size} lineHeight={Math.round(size * 1.08)} color={tone} numberOfLines={lines}>
      {children}
    </Text>
  )
}

/** Running text in the system font. */
export function Body({
  children,
  size = 15,
  tone = color.muted,
  weight = 'regular',
  lines,
}: {
  children: string
  size?: number
  tone?: number
  weight?: 'regular' | 'medium' | 'semibold'
  lines?: number
}) {
  return (
    <Text fontSize={size} lineHeight={Math.round(size * 1.42)} fontWeight={weight} color={tone} numberOfLines={lines}>
      {children}
    </Text>
  )
}

/** The name of a control or a row, in the system font. */
export function Title({ children, size = 15, tone = color.ink, lines = 1 }: { children: string; size?: number; tone?: number; lines?: number }) {
  return (
    <Text fontSize={size} lineHeight={Math.round(size * 1.34)} fontWeight="medium" color={tone} numberOfLines={lines}>
      {children}
    </Text>
  )
}

/** Mono text that keeps its case, for numbers, bytes and package names. */
export function Mono({ children, tone = color.ink, lines, size = 12.5 }: { children: string; tone?: number; lines?: number; size?: number }) {
  return (
    <Text font={font.mono} fontSize={size} lineHeight={Math.round(size * 1.5)} color={tone} numberOfLines={lines}>
      {children}
    </Text>
  )
}

/** A titled block of a page. `aside` sits level with the title: a status, a count, a control. */
export function Section({ title, aside, children }: { title: string; aside?: ReactNode; children: ReactNode }) {
  return (
    <View layout={{ paddingVertical: 20, gap: 14 }}>
      <View layout={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
        <View layout={{ flexShrink: 1 }}>
          <Display size={24} lines={1}>
            {title}
          </Display>
        </View>
        {aside}
      </View>
      {children}
    </View>
  )
}

/**
 * A hairline. With `marks`, the ends carry the small orange registration
 * squares nitro-ui.com draws where its rules meet.
 */
export function Rule({ marks = false, tone = color.rule }: { marks?: boolean; tone?: number }) {
  if (!marks) return <View style={{ background: tone }} layout={{ height: 1 }} />
  return (
    <View layout={{ height: 1 }}>
      <View style={{ background: tone }} layout={{ height: 1 }} />
      <View style={{ background: color.accent }} layout={{ position: 'absolute', left: 0, top: -1, width: 3, height: 3 }} />
      <View style={{ background: color.accent }} layout={{ position: 'absolute', right: 0, top: -1, width: 3, height: 3 }} />
    </View>
  )
}

/** The site's button: ink-filled, outlined on paper, or light for use over video. It gives under the finger. */
export function Button({
  label,
  onPress,
  kind = 'primary',
  disabled = false,
  grow = false,
  compact = false,
}: {
  label: string
  onPress: () => void
  kind?: 'primary' | 'outline' | 'onStage'
  disabled?: boolean
  grow?: boolean
  /** A shorter button for use inside a row of text. */
  compact?: boolean
}) {
  const tap = useTap(disabled ? undefined : onPress, 'press')
  const fill = kind === 'primary' ? color.ink : kind === 'onStage' ? color.onStage : color.paper
  const text = kind === 'primary' ? color.paper : color.ink
  return (
    <View
      style={{
        background: fill,
        cornerRadius: compact ? radius.control : 22,
        borderColor: kind === 'outline' ? color.rule : color.clear,
        opacity: disabled ? 0.4 : 1,
      }}
      layout={{
        height: compact ? 34 : 44,
        paddingHorizontal: compact ? 14 : 20,
        borderWidth: 1,
        alignItems: 'center',
        justifyContent: 'center',
        flexGrow: grow ? 1 : 0,
      }}
      gestureRecognizers={tap}
    >
      <Text fontSize={compact ? 14 : 15} fontWeight="semibold" color={text} numberOfLines={1}>
        {label}
      </Text>
    </View>
  )
}

/** A compact choice. The selected one fills with ink. */
export function Chip({ label, selected, onPress, disabled = false }: { label: string; selected: boolean; onPress: () => void; disabled?: boolean }) {
  const tap = useTap(disabled ? undefined : onPress, 'press')
  return (
    <View
      style={{
        background: selected ? color.ink : color.card,
        borderColor: selected ? color.ink : color.rule,
        cornerRadius: 18,
        opacity: disabled ? 0.4 : 1,
      }}
      layout={{ height: 36, paddingHorizontal: 14, borderWidth: 1, alignItems: 'center', justifyContent: 'center' }}
      gestureRecognizers={tap}
    >
      <Text fontSize={14} fontWeight="medium" color={selected ? color.paper : color.ink} numberOfLines={1}>
        {label}
      </Text>
    </View>
  )
}

/** A few mutually exclusive options on a quiet track. `fill` spreads them over the full width. */
export function Segmented<T extends string>({
  options,
  value,
  onChange,
  fill = false,
}: {
  options: readonly { value: T; label: string }[]
  value: T
  onChange: (next: T) => void
  fill?: boolean
}) {
  return (
    <View style={{ background: color.strip, cornerRadius: radius.control + 2 }} layout={{ flexDirection: 'row', padding: 3, gap: 2 }}>
      {options.map((option) => (
        <Segment
          key={option.value}
          label={option.label}
          selected={option.value === value}
          fill={fill}
          onPress={() => onChange(option.value)}
        />
      ))}
    </View>
  )
}

function Segment({ label, selected, fill, onPress }: { label: string; selected: boolean; fill: boolean; onPress: () => void }) {
  const tap = useTap(onPress, false)
  return (
    <View
      style={{
        background: selected ? color.card : color.clear,
        cornerRadius: radius.control,
        boxShadow: selected ? SEGMENT_SHADOW : NO_SHADOW,
      }}
      layout={{ height: 32, paddingHorizontal: fill ? 4 : 12, alignItems: 'center', justifyContent: 'center', flexGrow: fill ? 1 : 0, flexShrink: 1 }}
      gestureRecognizers={tap}
    >
      <Text fontSize={13} fontWeight={selected ? 'semibold' : 'medium'} color={selected ? color.ink : color.muted} numberOfLines={1}>
        {label}
      </Text>
    </View>
  )
}

/** Box shadows throw on Android before API 31, so every shadow in the kit goes through this. */
function shadow(blurRadius: number, tint: number): readonly { offsetX: number; offsetY: number; blurRadius: number; color: number }[] {
  try {
    return Application.supportsShadows ? [{ offsetX: 0, offsetY: 1, blurRadius, color: tint }] : []
  } catch {
    return []
  }
}

const NO_SHADOW = [] as const
const SEGMENT_SHADOW = shadow(3, 0x3b272024)

/**
 * Section tabs. The current one sits on a short orange rule. `marked` puts a
 * registration square beside a tab that has news.
 */
export function Tabs<T extends string>({
  options,
  value,
  onChange,
  marked,
  spread = false,
}: {
  options: readonly { value: T; label: string }[]
  value: T
  onChange: (next: T) => void
  marked?: readonly T[]
  /** Spreads the tabs over the full width instead of setting them side by side. */
  spread?: boolean
}) {
  return (
    <View>
      <View layout={{ flexDirection: 'row', gap: spread ? 0 : 22, justifyContent: spread ? 'space-between' : 'flex-start' }}>
        {options.map((option) => (
          <Tab
            key={option.value}
            label={option.label}
            selected={option.value === value}
            marked={marked?.includes(option.value) === true}
            onPress={() => onChange(option.value)}
          />
        ))}
      </View>
      <Rule />
    </View>
  )
}

function Tab({ label, selected, marked, onPress }: { label: string; selected: boolean; marked: boolean; onPress: () => void }) {
  const tap = useTap(onPress, false)
  return (
    <View layout={{ height: 40, flexDirection: 'row', alignItems: 'center', gap: 5 }} gestureRecognizers={tap}>
      <Text fontSize={14.5} lineHeight={20} fontWeight={selected ? 'semibold' : 'medium'} color={selected ? color.ink : color.muted} numberOfLines={1}>
        {label}
      </Text>
      {marked ? <View style={{ background: color.accent }} layout={{ width: 4, height: 4 }} /> : null}
      {selected ? (
        <View style={{ background: color.accent }} layout={{ position: 'absolute', left: 0, right: 0, bottom: 0, height: 2 }} />
      ) : null}
    </View>
  )
}

/** A single-line text field on a card. */
export function Field({
  inputRef,
  placeholder,
  defaultValue,
  onChange,
  grow = false,
}: {
  inputRef?: Ref<TextInputRef>
  placeholder: string
  defaultValue?: string
  onChange: (text: string) => void
  /** Takes the free width of a row. */
  grow?: boolean
}) {
  return (
    <View
      style={{ background: color.card, borderColor: color.rule, cornerRadius: radius.control }}
      layout={{ flex: grow ? 1 : undefined, height: 44, borderWidth: 1, paddingHorizontal: 12, justifyContent: 'center' }}
    >
      <TextInput
        ref={inputRef}
        defaultValue={defaultValue}
        placeholder={placeholder}
        onTextChanged={(change) => onChange(change.text)}
        layout={{ height: 40 }}
      />
    </View>
  )
}

const TOGGLE_TRAVEL = 18

/** An on/off switch. On is ink, never a second colour. The thumb travels on a spring. */
export function Toggle({ value, onChange, disabled = false }: { value: boolean; onChange: (next: boolean) => void; disabled?: boolean }) {
  const tap = useTap(disabled ? undefined : () => onChange(!value), false)
  const thumb = useRef<ViewRef | null>(null)
  // The resting place at mount. Later moves are springs, so this style never changes.
  const start = useRef(value ? TOGGLE_TRAVEL : 0).current
  const settled = useRef(value)
  const active = useRef<Animator | undefined>(undefined)
  useEffect(() => {
    if (settled.current === value) return
    settled.current = value
    const view = thumb.current
    if (view === null) return
    stopAnimator(active.current)
    active.current = spring(view, () => view.setTranslation(value ? TOGGLE_TRAVEL : 0, 0, 0), 0.32, 0.78)
  }, [value])
  useEffect(
    () => () => {
      stopAnimator(active.current)
      active.current = undefined
    },
    []
  )
  return (
    <View
      style={{ background: value ? color.ink : color.faint, cornerRadius: 14, opacity: disabled ? 0.4 : 1 }}
      layout={{ width: 46, height: 28, padding: 3 }}
      gestureRecognizers={tap}
    >
      <View ref={thumb} style={{ background: color.card, cornerRadius: 11, translateX: start }} layout={{ width: 22, height: 22 }} />
    </View>
  )
}

/** A named setting with what it means underneath and its control at the trailing edge. */
export function SettingRow({
  title,
  note,
  readout,
  children,
  tight = false,
}: {
  title: string
  note?: string
  /** A live mono line under the note. */
  readout?: string
  children?: ReactNode
  tight?: boolean
}) {
  return (
    <View layout={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 16, paddingVertical: tight ? 8 : 12 }}>
      <View layout={{ flex: 1, gap: 2 }}>
        <Title>{title}</Title>
        {note !== undefined ? <Body size={13}>{note}</Body> : null}
        {readout !== undefined ? <Mono size={11.5} tone={color.muted} lines={1}>{readout}</Mono> : null}
      </View>
      {children}
    </View>
  )
}

export type Signal = 'ready' | 'live' | 'off' | 'problem'

/** The one status mark used everywhere: hollow is off, ink is ready, orange is running, red is wrong. */
export function Dot({ signal, onStage = false }: { signal: Signal; onStage?: boolean }) {
  const fill =
    signal === 'live' ? color.accent : signal === 'problem' ? (onStage ? color.hangUp : color.danger) : signal === 'ready' ? (onStage ? color.onStage : color.ink) : color.clear
  return (
    <View
      style={{ background: fill, borderColor: signal === 'off' ? (onStage ? color.onStageMuted : color.faint) : fill, cornerRadius: 4 }}
      layout={{ width: 7, height: 7, borderWidth: 1 }}
    />
  )
}

/** A status mark and what it says. */
export function Badge({ signal, children }: { signal: Signal; children: string }) {
  return (
    <View layout={{ flexDirection: 'row', alignItems: 'center', gap: 6, flexShrink: 1 }}>
      <Dot signal={signal} />
      <View layout={{ flexShrink: 1 }}>
        <Text fontSize={12.5} lineHeight={17} fontWeight="medium" color={signal === 'problem' ? color.danger : signal === 'off' ? color.muted : color.ink} numberOfLines={1}>
          {children}
        </Text>
      </View>
    </View>
  )
}

/** Something went wrong or needs saying, inline where it applies. Never a dialog. */
export function Banner({ children, kind = 'problem', onDismiss }: { children: string; kind?: 'problem' | 'note'; onDismiss?: () => void }) {
  const dismiss = useTap(onDismiss)
  const problem = kind === 'problem'
  return (
    <View
      style={{ background: problem ? color.dangerWash : color.strip, cornerRadius: radius.control }}
      layout={{ flexDirection: 'row', alignItems: 'flex-start', gap: 10, paddingVertical: 9, paddingHorizontal: 12 }}
    >
      <View style={{ background: problem ? color.danger : color.accent }} layout={{ width: 5, height: 5, marginTop: 7 }} />
      <View layout={{ flex: 1 }}>
        <Body size={13} tone={problem ? color.danger : color.ink}>
          {children}
        </Body>
      </View>
      {onDismiss !== undefined ? (
        <View layout={{ paddingLeft: 6 }} gestureRecognizers={dismiss}>
          <Body size={13} weight="semibold" tone={problem ? color.danger : color.ink}>
            Dismiss
          </Body>
        </View>
      ) : null}
    </View>
  )
}

/** Measured values side by side: the number in mono, what it is underneath. */
export function StatStrip({ items }: { items: readonly { label: string; value: string }[] }) {
  return (
    <View style={{ background: color.strip, cornerRadius: radius.control }} layout={{ flexDirection: 'row', paddingVertical: 8 }}>
      {items.map((item, index) => (
        <View
          key={item.label}
          style={{ borderColor: color.rule }}
          layout={{ flex: 1, alignItems: 'center', gap: 1, paddingHorizontal: 2 }}
        >
          {index > 0 ? <View style={{ background: color.rule }} layout={{ position: 'absolute', left: 0, top: 4, bottom: 4, width: 1 }} /> : null}
          <Mono size={12.5} lines={1}>
            {item.value}
          </Mono>
          <Text fontSize={10.5} lineHeight={14} color={color.muted} numberOfLines={1}>
            {item.label}
          </Text>
        </View>
      ))}
    </View>
  )
}

export interface ChainStage {
  name: string
  /** `on` is doing its work, `idle` is in the path but passing audio or video through, `off` is not in the path. */
  state: 'on' | 'idle' | 'off'
}

/**
 * The order things happen to a frame or a sample, left to right. The order is
 * real: each stage hands its output to the next one.
 */
export function Chain({ stages }: { stages: readonly ChainStage[] }) {
  return (
    <View layout={{ flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', rowGap: 6 }}>
      {stages.map((stage, index) => (
        <View key={stage.name} layout={{ flexDirection: 'row', alignItems: 'center' }}>
          {index > 0 ? <View style={{ background: color.faint }} layout={{ width: 10, height: 1 }} /> : null}
          <View
            style={{
              background: stage.state === 'on' ? color.ink : color.clear,
              borderColor: stage.state === 'on' ? color.ink : stage.state === 'idle' ? color.faint : color.rule,
              cornerRadius: 6,
            }}
            layout={{ height: 24, paddingHorizontal: 8, borderWidth: 1, justifyContent: 'center' }}
          >
            <Text
              fontSize={11.5}
              lineHeight={15}
              fontWeight="medium"
              color={stage.state === 'on' ? color.paper : stage.state === 'idle' ? color.ink : color.faint}
              numberOfLines={1}
            >
              {stage.name}
            </Text>
          </View>
        </View>
      ))}
    </View>
  )
}

const THUMB = 22
/** Tap targets across the track. Tapping one jumps the value there. */
const ZONES = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10] as const

function quantize(value: number, min: number, max: number, steps: number): number {
  const clamped = Math.min(max, Math.max(min, value))
  const step = (max - min) / steps
  return Math.round((min + Math.round((clamped - min) / step) * step) * 1000) / 1000
}

/**
 * A fader. Drag anywhere along it to move the value with the finger, or tap a
 * spot to jump there. It only reports a change when the value lands on a new
 * step, so a drag is a few dozen updates and never a flood.
 */
export function Slider({
  label,
  value,
  onChange,
  min = 0,
  max = 1,
  steps = 20,
  format,
  disabled = false,
}: {
  label: string
  value: number
  onChange: (next: number) => void
  min?: number
  max?: number
  steps?: number
  /** How the value reads at the trailing edge. Defaults to a percentage. */
  format?: (value: number) => string
  disabled?: boolean
}) {
  // A range that crosses zero fills from its middle, the way a balance control does.
  const centred = min < 0 && max > 0
  const live = useRef({ value, min, max, steps, onChange, disabled, start: value, last: value })
  live.current.value = value
  live.current.min = min
  live.current.max = max
  live.current.steps = steps
  live.current.onChange = onChange
  live.current.disabled = disabled

  const gestures = useMemo(() => {
    const pan = new PanGestureRecognizer()
    pan.maximumNumberOfTouches = 1
    // A fader moves sideways. Anything mostly vertical is left for a scroll view to take.
    pan.gestureRecognizerShouldBegin = (recognizer, view) => {
      if (live.current.disabled) return false
      try {
        const velocity = recognizer.velocity(view)
        return Math.abs(velocity.x) >= Math.abs(velocity.y)
      } catch {
        return true
      }
    }
    pan.onPan = (recognizer, view) => {
      const now = live.current
      if (now.disabled) return
      if (recognizer.state === GestureRecognizerState.Began) {
        now.start = now.value
        now.last = now.value
      }
      if (recognizer.state !== GestureRecognizerState.Began && recognizer.state !== GestureRecognizerState.Changed) return
      let width = 0
      let moved = 0
      try {
        width = view.getFrame().width - THUMB
        moved = recognizer.translation(view).x
      } catch {
        return
      }
      if (!(width > 0)) return
      const next = quantize(now.start + (moved / width) * (now.max - now.min), now.min, now.max, now.steps)
      if (next === now.last) return
      now.last = next
      now.onChange(next)
    }
    return [pan]
  }, [])

  const fraction = Math.min(1, Math.max(0, (value - min) / (max - min)))
  const percent = Math.round(fraction * 1000) / 10
  const from = centred ? Math.min(50, percent) : 0
  const span = centred ? Math.abs(percent - 50) : percent
  const readout = format !== undefined ? format(value) : `${Math.round(fraction * 100)}%`

  return (
    <View layout={{ height: 40, flexDirection: 'row', alignItems: 'center', gap: 10 }} style={{ opacity: disabled ? 0.4 : 1 }}>
      <View layout={{ width: 84 }}>
        <Title size={14}>{label}</Title>
      </View>
      <View layout={{ flex: 1, height: 40, paddingHorizontal: THUMB / 2 }} gestureRecognizers={gestures}>
        <View layout={{ flex: 1, justifyContent: 'center' }}>
          <View style={{ background: color.rule, cornerRadius: 2 }} layout={{ height: 4 }} />
          {centred ? <View style={{ background: color.faint }} layout={{ position: 'absolute', left: '50%', top: 14, width: 1, height: 12 }} /> : null}
          <View
            style={{ background: color.ink, cornerRadius: 2 }}
            layout={{ position: 'absolute', left: `${from}%`, width: `${span}%`, top: 18, height: 4 }}
          />
          <View
            style={{ background: color.card, borderColor: color.ink, cornerRadius: THUMB / 2, boxShadow: THUMB_SHADOW }}
            layout={{ position: 'absolute', left: `${percent}%`, top: (40 - THUMB) / 2, marginLeft: -THUMB / 2, width: THUMB, height: THUMB, borderWidth: 2 }}
          />
        </View>
        <View layout={{ position: 'absolute', left: 0, right: 0, top: 0, bottom: 0, flexDirection: 'row' }}>
          {ZONES.map((zone) => (
            <SliderZone
              key={zone}
              onPress={() => {
                if (!disabled) onChange(quantize(min + (zone / 10) * (max - min), min, max, steps))
              }}
            />
          ))}
        </View>
      </View>
      <View layout={{ width: 46, alignItems: 'flex-end' }}>
        <Mono size={12} tone={color.muted} lines={1}>
          {readout}
        </Mono>
      </View>
    </View>
  )
}

const THUMB_SHADOW = shadow(4, 0x3b272033)

function SliderZone({ onPress }: { onPress: () => void }) {
  const tap = useTap(onPress, false)
  return <View layout={{ flex: 1 }} gestureRecognizers={tap} />
}

/** A round colour sample. The chosen one wears a ring. */
export function Swatch({ hex, selected, onPress }: { hex: string; selected: boolean; onPress: () => void }) {
  const tap = useTap(onPress, 'press')
  return (
    <View
      style={{ borderColor: selected ? color.ink : color.clear, cornerRadius: 21 }}
      layout={{ width: 42, height: 42, borderWidth: 2, alignItems: 'center', justifyContent: 'center' }}
      gestureRecognizers={tap}
    >
      <View style={{ background: hex, borderColor: color.rule, cornerRadius: 15 }} layout={{ width: 30, height: 30, borderWidth: 1 }} />
    </View>
  )
}

/** Thin bars that open with a sound level from 0 to 1. They scale, so nothing is laid out again. */
export function LevelBars({ level, tone = color.onStage, rest = color.onStageFaint, height = 14 }: { level: number; tone?: number; rest?: number; height?: number }) {
  // Speech sits low on a linear scale. The root lifts it into the range the eye can read.
  const drive = level <= 0 ? 0 : Math.min(1, Math.sqrt(level) * 1.7)
  return (
    <View layout={{ flexDirection: 'row', alignItems: 'center', gap: 2, height }}>
      {BAR_GAINS.map((gain, index) => (
        <View
          key={index}
          style={{ background: drive > 0.04 ? tone : rest, cornerRadius: 1.5, scaleY: Math.max(0.16, Math.min(1, drive * gain)) }}
          layout={{ width: 3, height }}
        />
      ))}
    </View>
  )
}

const BAR_GAINS = [0.5, 0.8, 1.05, 0.72, 0.42] as const

/** The dark rounded surface live video sits on. */
export function Stage({
  children,
  height,
  aspectRatio,
}: {
  children: ReactNode
  height?: LayoutLength
  aspectRatio?: number
}) {
  return (
    <View
      style={{ background: color.stage, cornerRadius: radius.stage }}
      layout={{ overflow: 'hidden', flex: height === undefined && aspectRatio === undefined ? 1 : undefined, height, aspectRatio }}
    >
      {children}
    </View>
  )
}

/** A small readout pinned over video. */
export function StageTag({ children, onPress, signal }: { children: string; onPress?: () => void; signal?: Signal }) {
  const tap = useTap(onPress)
  return (
    <View
      style={{ background: color.scrim, cornerRadius: 12 }}
      layout={{ height: 24, flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 9 }}
      gestureRecognizers={onPress === undefined ? undefined : tap}
    >
      {signal !== undefined ? <Dot signal={signal} onStage /> : null}
      <Text fontSize={12} lineHeight={16} fontWeight="semibold" color={color.onStage} numberOfLines={1}>
        {children}
      </Text>
    </View>
  )
}

/**
 * A short confirmation over video that something just happened. The square is
 * orange when it worked and red when it did not.
 */
export function StagePill({ children, problem = false }: { children: string; problem?: boolean }) {
  return (
    <View
      style={{ background: color.scrim, cornerRadius: 16 }}
      layout={{ flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 12, paddingVertical: 7, flexShrink: 1 }}
    >
      <View style={{ background: problem ? color.hangUp : color.accent }} layout={{ width: 5, height: 5 }} />
      <View layout={{ flexShrink: 1 }}>
        <Text fontSize={13} lineHeight={18} fontWeight="medium" color={color.onStage} numberOfLines={2}>
          {children}
        </Text>
      </View>
    </View>
  )
}

/** A round control over video: Liquid Glass where the system has it, a scrim elsewhere. */
export function DockButton({
  icon,
  glyph,
  onPress,
  kind = 'glass',
  size = 54,
}: {
  icon?: ImageProps['image']
  /** A character drawn in place of an icon. */
  glyph?: string
  onPress: () => void
  /** `glass` is the resting look, `lit` marks something switched off, `hangUp` ends the call. */
  kind?: 'glass' | 'lit' | 'hangUp'
  size?: number
}) {
  const tap = useTap(onPress, isLiquidGlassSupported ? 'none' : 'press')
  const fill = kind === 'lit' ? color.onStage : kind === 'hangUp' ? color.hangUp : 0x3b2720cc
  const mark = kind === 'lit' ? color.ink : color.onStage
  return (
    <LiquidGlassView
      interactive
      colorScheme="dark"
      tintColor={kind === 'glass' ? undefined : fill}
      style={{ cornerRadius: size / 2, background: isLiquidGlassSupported && kind === 'glass' ? undefined : fill }}
      layout={{ width: size, height: size, alignItems: 'center', justifyContent: 'center' }}
      gestureRecognizers={tap}
    >
      {icon !== undefined ? (
        <Image image={icon} resizeMode="contain" style={{ tintColor: mark }} layout={{ width: Math.round(size * 0.41), height: Math.round(size * 0.41) }} />
      ) : glyph !== undefined ? (
        <Text fontSize={Math.round(size * 0.42)} lineHeight={Math.round(size * 0.5)} color={mark}>
          {glyph}
        </Text>
      ) : null}
    </LiquidGlassView>
  )
}
