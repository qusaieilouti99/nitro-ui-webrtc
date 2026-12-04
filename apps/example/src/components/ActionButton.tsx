import { isLiquidGlassSupported, LiquidGlassView } from 'nitro-ui-glass'
import { Text, View } from 'nitro-ui-renderer'
import { Icon, THEME, useTap, withAlpha, type IconName } from './DesignSystem'

interface ActionButtonProps {
  label: string
  onPress: () => void
  tone?: 'primary' | 'danger' | 'success' | 'warning' | 'neutral'
  compact?: boolean
  /** Stretch to fill the parent row (flex: 1). */
  fill?: boolean
  icon?: IconName
}

const TONE_COLOR = {
  primary: THEME.accent,
  danger: THEME.red,
  success: THEME.green,
  warning: THEME.amber,
  neutral: 0x232733ff,
} as const

/**
 * Primary/secondary button. Liquid glass with a tone tint on iOS 26+, a solid
 * filled capsule everywhere else. Neutral buttons get a hairline ring.
 */
export function ActionButton({
  label,
  onPress,
  tone = 'neutral',
  compact = false,
  fill = false,
  icon,
}: ActionButtonProps) {
  const gestures = useTap(onPress)
  const base = TONE_COLOR[tone]
  const tintColor = tone === 'neutral' ? undefined : withAlpha(base, 0xb0)
  const radius = compact ? 12 : 15
  const textColor = tone === 'neutral' ? THEME.textPrimary : 0xffffffff

  return (
    <View
      style={{ background: tone === 'neutral' ? THEME.hairlineStrong : 0x00000000, cornerRadius: radius + 1 }}
      layout={{ padding: tone === 'neutral' ? 1 : 0, flex: fill ? 1 : undefined }}
    >
      <LiquidGlassView
        interactive
        colorScheme="dark"
        tintColor={tintColor}
        style={{
          cornerRadius: radius,
          background: isLiquidGlassSupported ? undefined : base,
        }}
        layout={{
          paddingVertical: compact ? 8 : 13,
          paddingHorizontal: compact ? 12 : 18,
          flexDirection: 'row',
          gap: 7,
          alignItems: 'center',
          justifyContent: 'center',
        }}
        gestureRecognizers={gestures}
      >
        {icon !== undefined ? <Icon name={icon} size={compact ? 14 : 17} color={textColor} /> : null}
        <Text fontSize={compact ? 12 : 15} fontWeight="semibold" color={textColor} numberOfLines={1}>
          {label}
        </Text>
      </LiquidGlassView>
    </View>
  )
}
