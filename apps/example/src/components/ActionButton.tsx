import { useMemo } from 'react'
import { Image, TapGestureRecognizer, Text, View, type ImageProps } from 'nitro-ui-renderer'
import { THEME } from './DesignSystem'

interface ActionButtonProps {
  label: string
  onPress: () => void
  tone?: 'primary' | 'dark' | 'danger' | 'success' | 'warning' | 'neutral'
  compact?: boolean
  fill?: boolean
  icon?: ImageProps['image']
}

export function ActionButton({
  label,
  onPress,
  tone = 'neutral',
  compact = false,
  fill = false,
  icon,
}: ActionButtonProps) {
  const gestures = useMemo(() => {
    const tap = new TapGestureRecognizer()
    tap.onTap = onPress
    return [tap]
  }, [onPress])

  const isOutlined = tone === 'neutral'
  const bg =
    tone === 'primary'
      ? THEME.nitro
      : tone === 'dark'
        ? THEME.ink
        : tone === 'success'
          ? THEME.green
          : tone === 'danger'
            ? THEME.red
            : tone === 'warning'
              ? 0xd97706ff
              : THEME.surface

  const textColor = isOutlined ? THEME.ink : THEME.white

  return (
    <View
      style={{
        background: isOutlined ? THEME.border : bg,
        cornerRadius: compact ? 11 : 13,
      }}
      layout={{
        flex: fill ? 1 : undefined,
        padding: isOutlined ? 1 : 0,
      }}
      gestureRecognizers={gestures}
    >
      <View
        style={{
          background: bg,
          cornerRadius: compact ? 10 : 12,
        }}
        layout={{
          flexDirection: 'row',
          gap: 6,
          paddingVertical: compact ? 8 : 12,
          paddingHorizontal: compact ? 13 : 18,
          alignItems: 'center',
          justifyContent: 'center',
        }}
      >
        {icon !== undefined ? (
          <Image
            image={icon}
            resizeMode="contain"
            style={{ tintColor: textColor }}
            layout={{ width: compact ? 15 : 18, height: compact ? 15 : 18 }}
          />
        ) : null}
        <Text
          fontSize={compact ? 13 : 15}
          fontWeight="semibold"
          color={textColor}
          numberOfLines={1}
        >
          {label}
        </Text>
      </View>
    </View>
  )
}
