import { useSafeAreaInsets } from 'nitro-ui-renderer'
import { gutter } from './theme'

/**
 * Padding that keeps a page inside the safe area on every edge, plus the shared
 * gutter at the sides. When a keyboard inset is provided, it replaces the bottom
 * safe-area inset instead of double-counting it.
 */
export function usePagePadding(top: number, bottom: number, keyboardInset: number = 0) {
  const insets = useSafeAreaInsets()
  return {
    paddingTop: insets.top + top,
    paddingBottom: keyboardInset > 0 ? keyboardInset + 10 : insets.bottom + bottom,
    paddingLeft: insets.left + gutter,
    paddingRight: insets.right + gutter,
  }
}
