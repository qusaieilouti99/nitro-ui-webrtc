import { useMemo } from 'react'
import { isLiquidGlassSupported, LiquidGlassView } from 'nitro-ui-glass'
import { TapGestureRecognizer, Text } from 'nitro-ui-renderer'

interface ActionButtonProps {
  label: string
  onPress: () => void
  tone?: 'primary' | 'danger' | 'success' | 'warning' | 'neutral'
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
      ? 0x2563ebff
      : tone === 'danger'
        ? 0xdc2626ff
        : tone === 'success'
          ? 0x16a34aff
          : tone === 'warning'
            ? 0xd97706ff
            : 0x25293aff

  const tintColor =
    tone === 'primary'
      ? 0x2563eb88
      : tone === 'danger'
        ? 0xdc262688
        : tone === 'success'
          ? 0x16a34a88
          : tone === 'warning'
            ? 0xd9770688
            : undefined

  return (
    <LiquidGlassView
      interactive
      tintColor={tintColor}
      style={{
        cornerRadius: compact ? 12 : 14,
        background: isLiquidGlassSupported ? undefined : fallbackBg,
      }}
      layout={{
        paddingVertical: compact ? 7 : 10,
        paddingHorizontal: compact ? 11 : 15,
        alignItems: 'center',
        justifyContent: 'center',
      }}
      gestureRecognizers={gestures}
    >
      <Text fontSize={compact ? 12 : 13} color="white">
        {label}
      </Text>
    </LiquidGlassView>
  )
}
