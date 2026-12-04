import { useMemo } from 'react'
import { isLiquidGlassSupported, LiquidGlassView } from 'nitro-ui-glass'
import { TapGestureRecognizer, Text } from 'nitro-ui-renderer'

interface ActionButtonProps {
  label: string
  onPress: () => void
  tone?: 'primary' | 'danger' | 'success' | 'neutral'
  compact?: boolean
}

export function ActionButton({
  label,
  onPress,
  tone = 'neutral',
  compact = false,
}: ActionButtonProps) {
  const gestures = useMemo(() => {
    const tap = new TapGestureRecognizer()
    tap.onTap = onPress
    return [tap]
  }, [onPress])

  const fallbackBg =
    tone === 'primary'
      ? 0x0a84ffff
      : tone === 'danger'
        ? 0xff453aff
        : tone === 'success'
          ? 0x30d158ff
          : 0x3a3a3cff

  const tintColor =
    tone === 'primary'
      ? 0x0a84ff88
      : tone === 'danger'
        ? 0xff453a88
        : tone === 'success'
          ? 0x30d15888
          : undefined

  return (
    <LiquidGlassView
      interactive
      tintColor={tintColor}
      style={{
        cornerRadius: compact ? 12 : 16,
        background: isLiquidGlassSupported ? undefined : fallbackBg,
      }}
      layout={{
        paddingVertical: compact ? 7 : 10,
        paddingHorizontal: compact ? 10 : 14,
        alignItems: 'center',
        justifyContent: 'center',
      }}
      gestureRecognizers={gestures}
    >
      <Text fontSize={compact ? 12 : 14} color="white">
        {label}
      </Text>
    </LiquidGlassView>
  )
}
