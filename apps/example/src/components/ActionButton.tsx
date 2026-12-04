import { useMemo } from 'react'
import { isLiquidGlassSupported, LiquidGlassView } from 'nitro-ui-glass'
import { TapGestureRecognizer, Text } from 'nitro-ui-renderer'

interface ActionButtonProps {
  label: string
  onPress: () => void
  tone?: 'primary' | 'danger' | 'neutral'
}

export function ActionButton({ label, onPress, tone = 'neutral' }: ActionButtonProps) {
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
        : 0x3a3a3cff

  const tintColor =
    tone === 'primary'
      ? 0x0a84ff88
      : tone === 'danger'
        ? 0xff453a88
        : undefined

  return (
    <LiquidGlassView
      interactive
      tintColor={tintColor}
      style={{
        cornerRadius: 16,
        background: isLiquidGlassSupported ? undefined : fallbackBg,
      }}
      layout={{
        paddingVertical: 10,
        paddingHorizontal: 14,
        alignItems: 'center',
        justifyContent: 'center',
      }}
      gestureRecognizers={gestures}
    >
      <Text fontSize={14} color="white">
        {label}
      </Text>
    </LiquidGlassView>
  )
}
