import type { ReactNode } from 'react'
import { useMemo } from 'react'
import { isLiquidGlassSupported, LiquidGlassView } from 'nitro-ui-glass'
import { Image, TapGestureRecognizer, Text, View, type ImageProps } from 'nitro-ui-renderer'

/**
 * Official nitro-ui.com editorial palette:
 * Warm bone paper (#f3f0e8), crisp white cards (#ffffff), espresso ink (#1a120e),
 * warm stone secondary ink (#6e655e), and signature NitroUI blaze orange (#ff5a0b).
 */
export const THEME = {
  bg: 0xf3f0e8ff,
  surface: 0xffffffff,
  surfaceMuted: 0xe9e4d8ff,
  surfaceSubtle: 0xf8f6f1ff,
  border: 0xe0d9cbff,

  ink: 0x1a120eff,
  inkSecondary: 0x6e655eff,
  inkMuted: 0x999088ff,

  nitro: 0xff5a0bff,
  nitroSoft: 0xff5a0b1a,

  green: 0x15803dff,
  greenBright: 0x22c55eff,
  greenSoft: 0x16a34a1a,
  amber: 0xb45309ff,
  amberSoft: 0xd977061a,
  red: 0xdc2626ff,
  redSoft: 0xdc26261a,

  white: 0xffffffff,
  stageBg: 0x1a120eff,
  scrim: 0x1a120eb8,
} as const

export function withAlpha(rgba: number, alphaByte: number): number {
  return (((rgba & 0xffffff00) >>> 0) | (alphaByte & 0xff)) >>> 0
}

export function Hairline() {
  return <View style={{ background: THEME.border }} layout={{ height: 1, width: '100%' }} />
}

/** Crisp, understated status pill. */
export function StatusPill({
  label,
  dotColor,
  textColor = THEME.ink,
  bgColor = THEME.surfaceMuted,
}: {
  label: string
  dotColor?: number
  textColor?: number
  bgColor?: number
}) {
  return (
    <View
      style={{ background: bgColor, cornerRadius: 999 }}
      layout={{
        flexDirection: 'row',
        alignItems: 'center',
        gap: 6,
        paddingHorizontal: 10,
        paddingVertical: 5,
        alignSelf: 'flex-start',
      }}
    >
      {dotColor !== undefined ? (
        <View style={{ background: dotColor, cornerRadius: 999 }} layout={{ width: 6, height: 6 }} />
      ) : null}
      <Text fontSize={12} fontWeight="medium" color={textColor} numberOfLines={1}>
        {label}
      </Text>
    </View>
  )
}

/** Editorial white card with a crisp 1px warm sand border. */
export function Card({
  title,
  trailing,
  padding = 16,
  children,
}: {
  title?: string
  trailing?: string
  padding?: number
  children: ReactNode
}) {
  return (
    <View layout={{ gap: 8 }}>
      {title !== undefined ? (
        <View
          layout={{
            flexDirection: 'row',
            justifyContent: 'space-between',
            alignItems: 'center',
            paddingHorizontal: 2,
          }}
        >
          <Text fontSize={14} fontWeight="semibold" color={THEME.ink}>
            {title}
          </Text>
          {trailing !== undefined ? (
            <View layout={{ paddingLeft: 8, paddingRight: 2, flexShrink: 0 }}>
              <Text fontSize={12} color={THEME.inkSecondary}>
                {trailing}
              </Text>
            </View>
          ) : null}
        </View>
      ) : null}
      <View style={{ background: THEME.border, cornerRadius: 17 }} layout={{ padding: 1 }}>
        <View
          style={{ background: THEME.surface, cornerRadius: 16 }}
          layout={{ padding, gap: padding > 0 ? 12 : 0, overflow: 'hidden' }}
        >
          {children}
        </View>
      </View>
    </View>
  )
}

/** Clean list row inside a zero-padding Card. */
export function ListRow({
  title,
  subtitle,
  value,
  valueColor = THEME.inkSecondary,
  accentTag,
  showDivider = false,
}: {
  title: string
  subtitle?: string
  value?: string
  valueColor?: number
  accentTag?: string
  showDivider?: boolean
}) {
  return (
    <View>
      <View
        layout={{
          flexDirection: 'row',
          justifyContent: 'space-between',
          alignItems: 'center',
          paddingHorizontal: 16,
          paddingVertical: 13,
          gap: 12,
        }}
      >
        <View layout={{ flex: 1, gap: 2 }}>
          <View layout={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
            <Text fontSize={15} fontWeight="semibold" color={THEME.ink} numberOfLines={1}>
              {title}
            </Text>
            {accentTag !== undefined ? (
              <View
                style={{ background: THEME.nitroSoft, cornerRadius: 6 }}
                layout={{ paddingHorizontal: 6, paddingVertical: 2 }}
              >
                <Text fontSize={11} fontWeight="semibold" color={THEME.nitro}>
                  {accentTag}
                </Text>
              </View>
            ) : null}
          </View>
          {subtitle !== undefined ? (
            <Text fontSize={12} color={THEME.inkSecondary} numberOfLines={1}>
              {subtitle}
            </Text>
          ) : null}
        </View>
        {value !== undefined ? (
          <Text fontSize={14} fontWeight="medium" color={valueColor} numberOfLines={1}>
            {value}
          </Text>
        ) : null}
      </View>
      {showDivider ? (
        <View layout={{ paddingLeft: 16 }}>
          <Hairline />
        </View>
      ) : null}
    </View>
  )
}

/** Clean segmented control on warm sand track with white active pill. */
export function SegmentedControl<T extends string>({
  items,
  value,
  onChange,
}: {
  items: readonly { key: T; label: string }[]
  value: T
  onChange: (next: T) => void
}) {
  return (
    <View
      style={{ background: THEME.surfaceMuted, cornerRadius: 12 }}
      layout={{ flexDirection: 'row', padding: 3, gap: 2 }}
    >
      {items.map((item) => (
        <SegmentItem
          key={item.key}
          label={item.label}
          selected={item.key === value}
          onPress={() => onChange(item.key)}
        />
      ))}
    </View>
  )
}

function SegmentItem({
  label,
  selected,
  onPress,
}: {
  label: string
  selected: boolean
  onPress: () => void
}) {
  const gestures = useMemo(() => {
    const tap = new TapGestureRecognizer()
    tap.onTap = onPress
    return [tap]
  }, [onPress])

  return (
    <View
      style={{
        background: selected ? THEME.surface : 0x00000000,
        cornerRadius: 9,
      }}
      layout={{
        flex: 1,
        paddingVertical: 8,
        paddingHorizontal: 6,
        alignItems: 'center',
        justifyContent: 'center',
      }}
      gestureRecognizers={gestures}
    >
      <Text
        fontSize={13}
        fontWeight={selected ? 'semibold' : 'medium'}
        color={selected ? THEME.ink : THEME.inkSecondary}
        numberOfLines={1}
      >
        {label}
      </Text>
    </View>
  )
}

/** Clean pill chip: Nitro Blaze Orange when selected, crisp white with border when idle. */
export function Chip({
  label,
  selected = false,
  onPress,
}: {
  label: string
  selected?: boolean
  onPress: () => void
}) {
  const gestures = useMemo(() => {
    const tap = new TapGestureRecognizer()
    tap.onTap = onPress
    return [tap]
  }, [onPress])

  return (
    <View
      style={{
        background: selected ? THEME.nitro : THEME.border,
        cornerRadius: 999,
      }}
      layout={{ padding: 1 }}
      gestureRecognizers={gestures}
    >
      <View
        style={{
          background: selected ? THEME.nitro : THEME.surface,
          cornerRadius: 999,
        }}
        layout={{
          paddingHorizontal: 13,
          paddingVertical: 7,
          alignItems: 'center',
          justifyContent: 'center',
        }}
      >
        <Text
          fontSize={13}
          fontWeight={selected ? 'semibold' : 'medium'}
          color={selected ? THEME.white : THEME.ink}
          numberOfLines={1}
        >
          {label}
        </Text>
      </View>
    </View>
  )
}

/** Crisp white metric cell with hairline border and zero truncation. */
export function StatCell({
  label,
  value,
  valueColor = THEME.ink,
}: {
  label: string
  value: string
  valueColor?: number
}) {
  return (
    <View style={{ background: THEME.border, cornerRadius: 15 }} layout={{ flex: 1, padding: 1 }}>
      <View
        style={{ background: THEME.surface, cornerRadius: 14 }}
        layout={{ paddingHorizontal: 14, paddingVertical: 12, gap: 4 }}
      >
        <Text fontSize={12} color={THEME.inkSecondary} numberOfLines={1}>
          {label}
        </Text>
        <Text fontSize={18} fontWeight="bold" color={valueColor} numberOfLines={1}>
          {value}
        </Text>
      </View>
    </View>
  )
}

/** Circular call dock icon button floating over dark video canvas. */
export function RoundCallButton({
  icon,
  onPress,
  variant = 'glass',
  size = 50,
}: {
  icon: ImageProps['image']
  onPress: () => void
  variant?: 'glass' | 'activeLight' | 'green' | 'red' | 'amber' | 'nitro'
  size?: number
}) {
  const gestures = useMemo(() => {
    const tap = new TapGestureRecognizer()
    tap.onTap = onPress
    return [tap]
  }, [onPress])

  const bg =
    variant === 'activeLight'
      ? THEME.white
      : variant === 'green'
        ? THEME.greenBright
        : variant === 'red'
          ? THEME.red
          : variant === 'amber'
            ? 0xd97706ff
            : variant === 'nitro'
              ? THEME.nitro
              : 0x1a120ecc

  const tint = variant === 'activeLight' ? THEME.ink : THEME.white

  const glassTint =
    variant === 'green'
      ? withAlpha(THEME.greenBright, 0xb0)
      : variant === 'red'
        ? withAlpha(THEME.red, 0xcc)
        : variant === 'nitro'
          ? withAlpha(THEME.nitro, 0xcc)
          : variant === 'activeLight'
            ? 0xffffffdd
            : undefined

  return (
    <LiquidGlassView
      interactive
      tintColor={glassTint}
      style={{
        cornerRadius: size / 2,
        background: isLiquidGlassSupported && variant === 'glass' ? undefined : bg,
      }}
      layout={{
        width: size,
        height: size,
        alignItems: 'center',
        justifyContent: 'center',
      }}
      gestureRecognizers={gestures}
    >
      <Image
        image={icon}
        resizeMode="contain"
        style={{ tintColor: tint }}
        layout={{ width: 21, height: 21 }}
      />
    </LiquidGlassView>
  )
}

/** Clean warm-editorial audio input level meter. */
export function AudioLevelMeter({
  level,
  active,
}: {
  level: number
  active: boolean
}) {
  const clamped = Math.max(0, Math.min(1, level))
  const pct = active ? Math.max(3, Math.round(clamped * 100)) : 0
  return (
    <View layout={{ gap: 6 }}>
      <View layout={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
        <Text fontSize={13} fontWeight="medium" color={THEME.ink}>
          {active ? 'Microphone' : 'Microphone Muted'}
        </Text>
        <Text fontSize={12} color={THEME.inkSecondary}>
          {active ? `${Math.round(clamped * 100)}%` : 'Off'}
        </Text>
      </View>
      <View
        style={{ background: THEME.surfaceMuted, cornerRadius: 999 }}
        layout={{ height: 5, width: '100%', overflow: 'hidden' }}
      >
        {pct > 0 ? (
          <View
            style={{
              background: clamped > 0.75 ? THEME.nitro : THEME.ink,
              cornerRadius: 999,
            }}
            layout={{ height: 5, width: `${pct}%` }}
          />
        ) : null}
      </View>
    </View>
  )
}
