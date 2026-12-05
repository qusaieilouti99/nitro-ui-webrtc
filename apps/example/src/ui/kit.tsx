import type { ReactNode, Ref } from 'react'
import { isLiquidGlassSupported, LiquidGlassView } from 'nitro-ui-glass'
import { useNavigation } from 'nitro-ui-navigation'
import {
  Image,
  Text,
  TextInput,
  View,
  type ImageProps,
  type LayoutLength,
  type TextInputRef,
} from 'nitro-ui-renderer'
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
        <Text fontSize={18} lineHeight={20} color={color.ink}>
          ←
        </Text>
        <Text font={font.mono} fontSize={12} lineHeight={16} color={color.muted}>
          {label.toUpperCase()}
        </Text>
      </View>
    </View>
  )
}

/** Serif headline. */
export function Display({ children, size = 34, tone = color.ink }: { children: string; size?: number; tone?: number }) {
  return (
    <Text font={font.serif} fontSize={size} lineHeight={Math.round(size * 1.08)} color={tone}>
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

/** Mono capitals, for identifiers and live readouts only. */
export function Label({ children, tone = color.muted, lines = 1 }: { children: string; tone?: number; lines?: number }) {
  return (
    <Text font={font.mono} fontSize={11} lineHeight={15} color={tone} numberOfLines={lines}>
      {children.toUpperCase()}
    </Text>
  )
}

/** Mono text that keeps its case, for bytes and addresses. */
export function Mono({ children, tone = color.ink, lines }: { children: string; tone?: number; lines?: number }) {
  return (
    <Text font={font.mono} fontSize={12.5} lineHeight={19} color={tone} numberOfLines={lines}>
      {children}
    </Text>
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

/** The site's button: ink-filled, outlined on paper, or light for use over video. */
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
  const tap = useTap(disabled ? undefined : onPress)
  const fill = kind === 'primary' ? color.ink : kind === 'onStage' ? color.onStage : color.paper
  const text = kind === 'primary' ? color.paper : color.ink
  return (
    <View
      style={{
        background: fill,
        cornerRadius: radius.control,
        borderColor: kind === 'outline' ? color.rule : color.clear,
        opacity: disabled ? 0.4 : 1,
      }}
      layout={{
        height: compact ? 34 : 44,
        paddingHorizontal: compact ? 14 : 18,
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
export function Chip({ label, selected, onPress }: { label: string; selected: boolean; onPress: () => void }) {
  const tap = useTap(onPress)
  return (
    <View
      style={{
        background: selected ? color.ink : color.paper,
        borderColor: selected ? color.ink : color.rule,
        cornerRadius: radius.control,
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

/** Two or three mutually exclusive options on a quiet track. */
export function Segmented<T extends string>({
  options,
  value,
  onChange,
}: {
  options: readonly { value: T; label: string }[]
  value: T
  onChange: (next: T) => void
}) {
  return (
    <View style={{ background: color.strip, cornerRadius: radius.control }} layout={{ flexDirection: 'row', padding: 3, gap: 2 }}>
      {options.map((option) => (
        <Segment key={option.value} label={option.label} selected={option.value === value} onPress={() => onChange(option.value)} />
      ))}
    </View>
  )
}

function Segment({ label, selected, onPress }: { label: string; selected: boolean; onPress: () => void }) {
  const tap = useTap(onPress, false)
  return (
    <View
      style={{ background: selected ? color.card : color.clear, cornerRadius: radius.control - 2 }}
      layout={{ height: 30, paddingHorizontal: 12, alignItems: 'center', justifyContent: 'center' }}
      gestureRecognizers={tap}
    >
      <Text fontSize={13} fontWeight={selected ? 'semibold' : 'medium'} color={selected ? color.ink : color.muted} numberOfLines={1}>
        {label}
      </Text>
    </View>
  )
}

/**
 * Section tabs set in mono capitals. The current one sits on a short orange
 * rule. `marked` puts a registration square beside a tab that has news.
 */
export function Tabs<T extends string>({
  options,
  value,
  onChange,
  marked,
}: {
  options: readonly { value: T; label: string }[]
  value: T
  onChange: (next: T) => void
  marked?: T
}) {
  return (
    <View>
      <View layout={{ flexDirection: 'row', gap: 24 }}>
        {options.map((option) => (
          <Tab
            key={option.value}
            label={option.label}
            selected={option.value === value}
            marked={option.value === marked}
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
    <View layout={{ height: 34, flexDirection: 'row', alignItems: 'center', gap: 6 }} gestureRecognizers={tap}>
      <Label tone={selected ? color.ink : color.muted}>{label}</Label>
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

/** An on/off switch. On is ink, never a second colour. */
export function Toggle({ value, onChange }: { value: boolean; onChange: (next: boolean) => void }) {
  const tap = useTap(() => onChange(!value), false)
  return (
    <View
      style={{ background: value ? color.ink : color.rule, cornerRadius: 14 }}
      layout={{ width: 46, height: 28, padding: 3, flexDirection: 'row', justifyContent: value ? 'flex-end' : 'flex-start' }}
      gestureRecognizers={tap}
    >
      <View style={{ background: color.card, cornerRadius: 11 }} layout={{ width: 22, height: 22 }} />
    </View>
  )
}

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
export function StageTag({ children, onPress }: { children: string; onPress?: () => void }) {
  const tap = useTap(onPress)
  return (
    <View
      style={{ background: color.scrim, cornerRadius: 6 }}
      layout={{ paddingHorizontal: 8, paddingVertical: 5 }}
      gestureRecognizers={onPress === undefined ? undefined : tap}
    >
      <Label tone={color.onStage}>{children}</Label>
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
      style={{ background: color.scrim, cornerRadius: 15 }}
      layout={{ flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 12, paddingVertical: 7, flexShrink: 1 }}
    >
      <View style={{ background: problem ? color.hangUp : color.accent }} layout={{ width: 5, height: 5 }} />
      <View layout={{ flexShrink: 1 }}>
        <Label tone={color.onStage} lines={2}>
          {children}
        </Label>
      </View>
    </View>
  )
}

/** A round control over video: Liquid Glass where the system has it, a scrim elsewhere. */
export function DockButton({
  icon,
  onPress,
  kind = 'glass',
  size = 54,
}: {
  icon: ImageProps['image']
  onPress: () => void
  /** `glass` is the resting look, `lit` marks something switched off, `hangUp` ends the call. */
  kind?: 'glass' | 'lit' | 'hangUp'
  size?: number
}) {
  const tap = useTap(onPress, !isLiquidGlassSupported)
  const fill = kind === 'lit' ? color.onStage : kind === 'hangUp' ? color.hangUp : 0x3b2720cc
  return (
    <LiquidGlassView
      interactive
      colorScheme="dark"
      tintColor={kind === 'glass' ? undefined : fill}
      style={{ cornerRadius: size / 2, background: isLiquidGlassSupported && kind === 'glass' ? undefined : fill }}
      layout={{ width: size, height: size, alignItems: 'center', justifyContent: 'center' }}
      gestureRecognizers={tap}
    >
      <Image
        image={icon}
        resizeMode="contain"
        style={{ tintColor: kind === 'lit' ? color.ink : color.onStage }}
        layout={{ width: 22, height: 22 }}
      />
    </LiquidGlassView>
  )
}
