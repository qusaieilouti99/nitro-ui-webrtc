import { useMemo, useRef, type ReactNode } from 'react'
import { isLiquidGlassSupported, LiquidGlassView } from 'nitro-ui-glass'
import type { VideoFilterType } from 'nitro-ui-webrtc-processors'
import { Image, TapGestureRecognizer, Text, View, type ViewProps } from 'nitro-ui-renderer'
import callIcon from '../assets/icons/call.svg'
import callEndIcon from '../assets/icons/call-end.svg'
import flipCameraIcon from '../assets/icons/flip-camera.svg'
import lockIcon from '../assets/icons/lock.svg'
import lockOpenIcon from '../assets/icons/lock-open.svg'
import micIcon from '../assets/icons/mic.svg'
import micOffIcon from '../assets/icons/mic-off.svg'
import videocamIcon from '../assets/icons/videocam.svg'
import videocamOffIcon from '../assets/icons/videocam-off.svg'

/* -------------------------------------------------------------------------- */
/*                                   Tokens                                   */
/* -------------------------------------------------------------------------- */

/**
 * Single dark palette shared by every screen. All values are unsigned
 * 0xRRGGBBAA integers. Legacy keys (`card`, `cardAlt`, `border`, `blue`) stay
 * as aliases so older call sites keep compiling.
 */
export const THEME = {
  bg: 0x05060aff,
  surface: 0x0e1017ff,
  surfaceRaised: 0x161922ff,
  surfaceSunken: 0x090b10ff,
  hairline: 0xffffff17,
  hairlineStrong: 0xffffff2b,

  textPrimary: 0xf5f7fbff,
  textSecondary: 0x9ea6b8ff,
  textMuted: 0x5f6779ff,

  accent: 0x5b8cffff,
  blue: 0x5b8cffff,
  cyan: 0x5ac8faff,
  green: 0x32d74bff,
  amber: 0xffb340ff,
  red: 0xff453aff,
  purple: 0xbf5af2ff,
  pink: 0xff375fff,

  card: 0x0e1017ff,
  cardAlt: 0x161922ff,
  border: 0xffffff17,
} as const

/** Font sizes — one scale for all three tabs. */
export const TYPE = {
  display: 28,
  title: 17,
  body: 14,
  caption: 12,
  micro: 10,
} as const

/** Replaces the alpha channel of a 0xRRGGBBAA color, always returning an unsigned integer. */
export function withAlpha(color: number, alpha: number): number {
  return (((color & 0xffffff00) | (alpha & 0xff)) >>> 0)
}

type LayoutStyleProps = NonNullable<ViewProps['layout']>

export const ICONS = {
  call: callIcon,
  callEnd: callEndIcon,
  flip: flipCameraIcon,
  lock: lockIcon,
  lockOpen: lockOpenIcon,
  mic: micIcon,
  micOff: micOffIcon,
  cam: videocamIcon,
  camOff: videocamOffIcon,
} as const

export type IconName = keyof typeof ICONS

/* -------------------------------------------------------------------------- */
/*                                 Primitives                                 */
/* -------------------------------------------------------------------------- */

/** Stable tap recognizer that always calls the latest `onPress`. */
export function useTap(onPress: (() => void) | undefined) {
  const handlerRef = useRef(onPress)
  handlerRef.current = onPress
  return useMemo(() => {
    const tap = new TapGestureRecognizer()
    tap.onTap = () => handlerRef.current?.()
    return [tap]
  }, [])
}

export function Icon({ name, size = 20, color = THEME.textPrimary }: { name: IconName; size?: number; color?: number }) {
  return (
    <Image
      image={ICONS[name]}
      resizeMode="contain"
      style={{ tintColor: color }}
      layout={{ width: size, height: size }}
    />
  )
}

/** A rounded surface with a 1px hairline (NitroUI has no per-view border, so we nest). */
export function Surface({
  children,
  radius = 20,
  background = THEME.surface,
  hairline = THEME.hairline,
  layout,
  outerLayout,
}: {
  children?: ReactNode
  radius?: number
  background?: number
  hairline?: number
  layout?: LayoutStyleProps
  outerLayout?: LayoutStyleProps
}) {
  return (
    <View style={{ background: hairline, cornerRadius: radius }} layout={{ padding: 1, ...outerLayout }}>
      <View style={{ background, cornerRadius: radius - 1 }} layout={{ ...layout }}>
        {children}
      </View>
    </View>
  )
}

export function Dot({ color, size = 8 }: { color: number; size?: number }) {
  return <View style={{ background: color, cornerRadius: size / 2 }} layout={{ width: size, height: size }} />
}

export function Eyebrow({ label, color = THEME.textMuted }: { label: string; color?: number }) {
  return (
    <Text fontSize={TYPE.micro} fontWeight="semibold" color={color}>
      {label}
    </Text>
  )
}

export function StatusPill({
  label,
  color = THEME.accent,
  bgColor,
  dot = false,
  icon,
  size = 'sm',
}: {
  label: string
  color?: number
  bgColor?: number
  dot?: boolean
  icon?: IconName
  size?: 'sm' | 'md'
}) {
  const pillBg = bgColor ?? withAlpha(color, 0x24)
  const md = size === 'md'
  return (
    <View
      style={{ background: pillBg, cornerRadius: 999 }}
      layout={{
        paddingHorizontal: md ? 12 : 9,
        paddingVertical: md ? 6 : 4,
        alignSelf: 'flex-start',
        flexDirection: 'row',
        alignItems: 'center',
        gap: 6,
      }}
    >
      {dot ? <Dot color={color} size={md ? 7 : 6} /> : null}
      {icon !== undefined ? <Icon name={icon} size={md ? 14 : 12} color={color} /> : null}
      <Text fontSize={md ? 12 : 10} fontWeight="semibold" color={color} numberOfLines={1}>
        {label}
      </Text>
    </View>
  )
}

export function ScreenHeader({
  eyebrow,
  title,
  subtitle,
  badge,
  badgeColor = THEME.cyan,
  rightSlot,
}: {
  eyebrow?: string
  title: string
  subtitle: string
  badge?: string
  badgeColor?: number
  rightSlot?: ReactNode
}) {
  return (
    <View layout={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-end', gap: 12 }}>
      <View layout={{ flex: 1, gap: 4 }}>
        {eyebrow !== undefined ? <Eyebrow label={eyebrow} color={THEME.accent} /> : null}
        <Text fontSize={TYPE.display} fontWeight="bold" color={THEME.textPrimary} numberOfLines={1}>
          {title}
        </Text>
        <Text fontSize={TYPE.caption} color={THEME.textSecondary} numberOfLines={2}>
          {subtitle}
        </Text>
      </View>
      {rightSlot ?? (badge !== undefined ? <StatusPill label={badge} color={badgeColor} dot size="md" /> : null)}
    </View>
  )
}

export function SectionCard({
  eyebrow,
  title,
  subtitle,
  rightBadge,
  rightBadgeColor = THEME.cyan,
  rightSlot,
  children,
}: {
  eyebrow?: string
  title: string
  subtitle?: string
  rightBadge?: string
  rightBadgeColor?: number
  rightSlot?: ReactNode
  children: ReactNode
}) {
  return (
    <Surface radius={22} layout={{ padding: 16, gap: 14 }}>
      <View layout={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start', gap: 10 }}>
        <View layout={{ flex: 1, gap: 3 }}>
          {eyebrow !== undefined ? <Eyebrow label={eyebrow} /> : null}
          <Text fontSize={TYPE.title} fontWeight="semibold" color={THEME.textPrimary}>
            {title}
          </Text>
          {subtitle !== undefined ? (
            <Text fontSize={TYPE.caption} color={THEME.textSecondary} lineHeight={16}>
              {subtitle}
            </Text>
          ) : null}
        </View>
        {rightSlot ??
          (rightBadge !== undefined ? <StatusPill label={rightBadge} color={rightBadgeColor} dot /> : null)}
      </View>
      {children}
    </Surface>
  )
}

export function MetricTile({
  label,
  value,
  accent = THEME.textPrimary,
  hint,
}: {
  label: string
  value: string
  accent?: number
  hint?: string
}) {
  return (
    <View
      style={{ background: THEME.surfaceRaised, cornerRadius: 14 }}
      layout={{ flex: 1, minWidth: 72, paddingHorizontal: 12, paddingVertical: 10, gap: 4 }}
    >
      <Text fontSize={TYPE.micro} fontWeight="semibold" color={THEME.textMuted} numberOfLines={1}>
        {label}
      </Text>
      <Text fontSize={17} fontWeight="bold" color={accent} numberOfLines={1}>
        {value}
      </Text>
      {hint !== undefined ? (
        <Text fontSize={TYPE.micro} color={THEME.textMuted} numberOfLines={1}>
          {hint}
        </Text>
      ) : null}
    </View>
  )
}

/** Segmented VU meter — 24 LEDs, green → amber → red. */
export function AudioLevelMeter({ level, active }: { level: number; active: boolean }) {
  const SEGMENTS = 24
  const clamped = active ? Math.max(0, Math.min(1, level)) : 0
  const lit = Math.round(clamped * SEGMENTS)
  const pct = Math.round(clamped * 100)
  return (
    <View layout={{ gap: 8 }}>
      <View layout={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
        <Eyebrow label={active ? 'MIC INPUT' : 'MIC MUTED'} color={active ? THEME.textMuted : THEME.red} />
        <Text fontSize={TYPE.micro} fontWeight="semibold" color={active ? THEME.textSecondary : THEME.textMuted}>
          {`${pct}%`}
        </Text>
      </View>
      <View layout={{ flexDirection: 'row', gap: 3, height: 14 }}>
        {Array.from({ length: SEGMENTS }, (_, i) => {
          const zone = i / SEGMENTS
          const base = zone > 0.8 ? THEME.red : zone > 0.55 ? THEME.amber : THEME.green
          const on = i < lit
          return (
            <View
              key={i}
              style={{ background: on ? base : withAlpha(base, 0x22), cornerRadius: 2 }}
              layout={{ flex: 1 }}
            />
          )
        })}
      </View>
    </View>
  )
}

/* -------------------------------------------------------------------------- */
/*                                  Controls                                  */
/* -------------------------------------------------------------------------- */

export interface SegmentOption<T extends string> {
  value: T
  label: string
}

function Segment({
  label,
  selected,
  onPress,
  dim,
}: {
  label: string
  selected: boolean
  onPress: () => void
  dim: boolean
}) {
  const gestures = useTap(onPress)
  return (
    <View
      style={{ background: selected ? THEME.surfaceRaised : 0x00000000, cornerRadius: 11 }}
      layout={{ flex: 1, paddingVertical: 8, paddingHorizontal: 6, alignItems: 'center', justifyContent: 'center' }}
      gestureRecognizers={gestures}
    >
      <Text
        fontSize={TYPE.caption}
        fontWeight={selected ? 'semibold' : 'medium'}
        color={selected ? THEME.textPrimary : dim ? THEME.textMuted : THEME.textSecondary}
        numberOfLines={1}
      >
        {label}
      </Text>
    </View>
  )
}

/** iOS-style segmented control (sunken track + raised selected thumb). */
export function SegmentedControl<T extends string>({
  options,
  value,
  onChange,
  disabled = false,
}: {
  options: readonly SegmentOption<T>[]
  value: T
  onChange: (value: T) => void
  disabled?: boolean
}) {
  return (
    <View
      style={{ background: THEME.surfaceSunken, cornerRadius: 14, opacity: disabled ? 0.45 : 1 }}
      layout={{ flexDirection: 'row', padding: 3, gap: 2 }}
    >
      {options.map((o) => (
        <Segment
          key={o.value}
          label={o.label}
          selected={o.value === value}
          dim={disabled}
          onPress={() => {
            if (!disabled) onChange(o.value)
          }}
        />
      ))}
    </View>
  )
}

export function Chip({
  label,
  selected,
  onPress,
  color = THEME.accent,
}: {
  label: string
  selected: boolean
  onPress: () => void
  color?: number
}) {
  const gestures = useTap(onPress)
  return (
    <View
      style={{ background: selected ? color : THEME.hairline, cornerRadius: 999 }}
      layout={{ padding: 1 }}
      gestureRecognizers={gestures}
    >
      <View
        style={{ background: selected ? color : THEME.surfaceRaised, cornerRadius: 999 }}
        layout={{ paddingHorizontal: 12, paddingVertical: 7 }}
      >
        <Text
          fontSize={TYPE.caption}
          fontWeight={selected ? 'semibold' : 'medium'}
          color={selected ? 0xffffffff : THEME.textSecondary}
          numberOfLines={1}
        >
          {label}
        </Text>
      </View>
    </View>
  )
}

/** Square-ish tile toggle used for Torch / Fit / PiP / Snapshot. */
export function ToggleTile({
  label,
  value,
  active = false,
  color = THEME.accent,
  onPress,
}: {
  label: string
  value: string
  active?: boolean
  color?: number
  onPress: () => void
}) {
  const gestures = useTap(onPress)
  return (
    <View
      style={{ background: active ? withAlpha(color, 0x66) : THEME.hairline, cornerRadius: 16 }}
      layout={{ flex: 1, padding: 1 }}
      gestureRecognizers={gestures}
    >
      <View
        style={{ background: active ? withAlpha(color, 0x26) : THEME.surfaceRaised, cornerRadius: 15 }}
        layout={{ paddingVertical: 11, paddingHorizontal: 10, gap: 3, alignItems: 'center' }}
      >
        <Text fontSize={TYPE.micro} fontWeight="semibold" color={active ? color : THEME.textMuted} numberOfLines={1}>
          {label}
        </Text>
        <Text fontSize={13} fontWeight="semibold" color={active ? THEME.textPrimary : THEME.textSecondary} numberOfLines={1}>
          {value}
        </Text>
      </View>
    </View>
  )
}

export type CallButtonTone = 'glass' | 'off' | 'danger' | 'success' | 'secure' | 'warning'

/** Circular FaceTime-style call control: liquid glass on iOS 26, tinted fill elsewhere. */
export function CallButton({
  icon,
  tone = 'glass',
  onPress,
  size = 54,
  label,
}: {
  icon: IconName
  tone?: CallButtonTone
  onPress: () => void
  size?: number
  label?: string
}) {
  const gestures = useTap(onPress)
  const solid =
    tone === 'danger'
      ? THEME.red
      : tone === 'success'
        ? THEME.green
        : tone === 'off'
          ? 0xf5f7fbff
          : tone === 'secure'
            ? withAlpha(THEME.green, 0x40)
            : tone === 'warning'
              ? withAlpha(THEME.amber, 0x40)
              : 0xffffff26
  const tint =
    tone === 'danger'
      ? 0xff453add
      : tone === 'success'
        ? 0x32d74bdd
        : tone === 'off'
          ? 0xffffffee
          : tone === 'secure'
            ? 0x32d74b55
            : tone === 'warning'
              ? 0xffb34055
              : undefined
  const iconColor =
    tone === 'off'
      ? 0x0b0d12ff
      : tone === 'secure'
        ? THEME.green
        : tone === 'warning'
          ? THEME.amber
          : 0xffffffff
  return (
    <View layout={{ alignItems: 'center', gap: 5 }}>
      <LiquidGlassView
        interactive
        colorScheme="dark"
        tintColor={tint}
        style={{ cornerRadius: size / 2, background: isLiquidGlassSupported ? undefined : solid }}
        layout={{ width: size, height: size, alignItems: 'center', justifyContent: 'center' }}
        gestureRecognizers={gestures}
      >
        <Icon name={icon} size={Math.round(size * 0.44)} color={iconColor} />
      </LiquidGlassView>
      {label !== undefined ? (
        <Text fontSize={TYPE.micro} fontWeight="medium" color={0xffffffcc} numberOfLines={1}>
          {label}
        </Text>
      ) : null}
    </View>
  )
}

/* -------------------------------------------------------------------------- */
/*                               Wire inspector                               */
/* -------------------------------------------------------------------------- */

/**
 * Renders a hex preview ("00 01 96 46 … ") as a fixed-width byte grid with the
 * ASCII interpretation under every byte, so ciphertext vs plaintext is obvious
 * on camera without needing a monospace font.
 */
export function HexDump({ hex, color, maxBytes = 20 }: { hex: string; color: number; maxBytes?: number }) {
  const tokens = hex.split(' ').filter((t) => /^[0-9a-fA-F]{2}$/.test(t))
  const truncated = hex.includes('…')
  const bytes = tokens.slice(0, maxBytes)
  return (
    <View style={{ background: THEME.surfaceSunken, cornerRadius: 12 }} layout={{ padding: 8, gap: 4 }}>
      <View layout={{ flexDirection: 'row', flexWrap: 'wrap', rowGap: 6, columnGap: 2 }}>
        {bytes.map((b, i) => {
          const code = parseInt(b, 16)
          const printable = code >= 0x20 && code <= 0x7e
          return (
            <View key={i} layout={{ width: 26, alignItems: 'center', gap: 1 }}>
              <Text fontSize={11} fontWeight="semibold" color={color} textAlign="center">
                {b.toUpperCase()}
              </Text>
              <Text
                fontSize={9}
                fontWeight="medium"
                color={printable ? withAlpha(color, 0xaa) : THEME.textMuted}
                textAlign="center"
              >
                {printable ? String.fromCharCode(code) : '·'}
              </Text>
            </View>
          )
        })}
        {truncated ? (
          <View layout={{ width: 26, alignItems: 'center' }}>
            <Text fontSize={11} fontWeight="semibold" color={THEME.textMuted} textAlign="center">
              …
            </Text>
          </View>
        ) : null}
      </View>
    </View>
  )
}

/** Thin hairline divider. */
export function Divider() {
  return <View style={{ background: THEME.hairline }} layout={{ height: 1, width: '100%' }} />
}

/** Key/value row used in telemetry + diagnostics lists. */
export function KeyValueRow({ label, value, color = THEME.textPrimary }: { label: string; value: string; color?: number }) {
  return (
    <View layout={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 12, paddingVertical: 2 }}>
      <Text fontSize={TYPE.caption} color={THEME.textSecondary}>
        {label}
      </Text>
      <Text fontSize={TYPE.caption} fontWeight="semibold" color={color} numberOfLines={1}>
        {value}
      </Text>
    </View>
  )
}

/** GPU filter swatches — label + gradient preview for each pre-encode filter. */
export const VIDEO_FILTER_SWATCHES: readonly { id: VideoFilterType; label: string; colors: [number, number] }[] = [
  { id: 'none', label: 'None', colors: [0x3a3f4cff, 0x15171eff] },
  { id: 'blur', label: 'Blur', colors: [0xa9c7ffff, 0x3c5a99ff] },
  { id: 'noir', label: 'Noir', colors: [0xf2f2f2ff, 0x101010ff] },
  { id: 'sepia', label: 'Sepia', colors: [0xefcf98ff, 0x7a4e22ff] },
  { id: 'pixelate', label: 'Pixel', colors: [0x5ac8faff, 0xbf5af2ff] },
  { id: 'vivid', label: 'Vivid', colors: [0xff375fff, 0xffc940ff] },
  { id: 'invert', label: 'Invert', colors: [0x0a0a0aff, 0xffffffff] },
]

export function FilterSwatch({
  label,
  colors,
  selected,
  onPress,
}: {
  label: string
  colors: [number, number]
  selected: boolean
  onPress: () => void
}) {
  const gestures = useTap(onPress)
  return (
    <View layout={{ alignItems: 'center', gap: 6, width: 44 }} gestureRecognizers={gestures}>
      <View
        style={{ background: selected ? THEME.accent : 0x00000000, cornerRadius: 22 }}
        layout={{ width: 44, height: 44, padding: 2 }}
      >
        <View style={{ background: THEME.surface, cornerRadius: 20 }} layout={{ flex: 1, padding: 2 }}>
          <View
            style={{
              background: { type: 'linear-gradient', colors, start: { x: 0, y: 0 }, end: { x: 1, y: 1 } },
              cornerRadius: 18,
            }}
            layout={{ flex: 1 }}
          />
        </View>
      </View>
      <Text
        fontSize={TYPE.micro}
        fontWeight={selected ? 'bold' : 'medium'}
        color={selected ? THEME.textPrimary : THEME.textSecondary}
        numberOfLines={1}
      >
        {label}
      </Text>
    </View>
  )
}
