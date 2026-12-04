import type { ReactNode } from 'react'
import { Text, View } from 'nitro-ui-renderer'

export const THEME = {
  bg: 0x090a0fff,
  card: 0x13151fff,
  cardAlt: 0x1a1d2bff,
  border: 0x262a3dff,
  textPrimary: 0xffffffff,
  textSecondary: 0xa1a7bbff,
  textMuted: 0x6b7280ff,
  blue: 0x2563ebff,
  cyan: 0x38bdf8ff,
  green: 0x22c55eff,
  amber: 0xf59e0bff,
  red: 0xef4444ff,
  purple: 0xa855f7ff,
} as const

export function StatusPill({
  label,
  color = THEME.blue,
  bgColor,
}: {
  label: string
  color?: number
  bgColor?: number
}) {
  const pillBg = bgColor ?? (((color & 0xffffff00) | 0x28) >>> 0)
  return (
    <View
      style={{ background: pillBg, cornerRadius: 999 }}
      layout={{ paddingHorizontal: 10, paddingVertical: 4, alignSelf: 'flex-start' }}
    >
      <Text fontSize={11} color={color}>
        {label}
      </Text>
    </View>
  )
}

export function ScreenHeader({
  title,
  subtitle,
  badge,
  badgeColor = THEME.cyan,
  rightSlot,
}: {
  title: string
  subtitle: string
  badge?: string
  badgeColor?: number
  rightSlot?: ReactNode
}) {
  return (
    <View layout={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 10 }}>
      <View layout={{ flex: 1, gap: 4 }}>
        <View layout={{ flexDirection: 'row', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          <Text fontSize={23} color={THEME.textPrimary}>
            {title}
          </Text>
          {badge !== undefined ? <StatusPill label={badge} color={badgeColor} /> : null}
        </View>
        <Text fontSize={12} color={THEME.textSecondary}>
          {subtitle}
        </Text>
      </View>
      {rightSlot ?? null}
    </View>
  )
}

export function SectionCard({
  title,
  subtitle,
  rightBadge,
  rightBadgeColor = THEME.cyan,
  children,
}: {
  title: string
  subtitle?: string
  rightBadge?: string
  rightBadgeColor?: number
  children: ReactNode
}) {
  return (
    <View
      style={{ background: THEME.border, cornerRadius: 18 }}
      layout={{ padding: 1 }}
    >
      <View
        style={{ background: THEME.card, cornerRadius: 17 }}
        layout={{ padding: 14, gap: 10 }}
      >
        <View layout={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
          <View layout={{ flex: 1, gap: 2 }}>
            <Text fontSize={15} color={THEME.textPrimary}>
              {title}
            </Text>
            {subtitle !== undefined ? (
              <Text fontSize={11} color={THEME.textSecondary}>
                {subtitle}
              </Text>
            ) : null}
          </View>
          {rightBadge !== undefined ? (
            <StatusPill label={rightBadge} color={rightBadgeColor} />
          ) : null}
        </View>
        {children}
      </View>
    </View>
  )
}

export function MetricTile({
  label,
  value,
  accent = THEME.textPrimary,
}: {
  label: string
  value: string
  accent?: number
}) {
  return (
    <View
      style={{ background: THEME.cardAlt, cornerRadius: 12 }}
      layout={{ flex: 1, minWidth: 74, paddingHorizontal: 10, paddingVertical: 8, gap: 2 }}
    >
      <Text fontSize={10} color={THEME.textMuted}>
        {label}
      </Text>
      <Text fontSize={14} color={accent}>
        {value}
      </Text>
    </View>
  )
}

export function AudioLevelMeter({
  level,
  active,
}: {
  level: number
  active: boolean
}) {
  const clamped = Math.max(0, Math.min(1, level))
  const pct = Math.max(4, Math.round(clamped * 100))
  const barColor = !active
    ? THEME.textMuted
    : clamped > 0.7
      ? THEME.red
      : clamped > 0.35
        ? THEME.amber
        : THEME.green

  return (
    <View layout={{ gap: 4 }}>
      <View layout={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
        <Text fontSize={10} color={THEME.textSecondary}>
          {active ? 'MIC LEVEL' : 'MIC MUTED'}
        </Text>
        <Text fontSize={10} color={barColor}>
          {active ? `${Math.round(clamped * 100)}%` : '0%'}
        </Text>
      </View>
      <View
        style={{ background: 0x262a3dff, cornerRadius: 999 }}
        layout={{ height: 6, width: '100%', overflow: 'hidden' }}
      >
        <View
          style={{ background: barColor, cornerRadius: 999 }}
          layout={{ height: 6, width: `${pct}%` }}
        />
      </View>
    </View>
  )
}
