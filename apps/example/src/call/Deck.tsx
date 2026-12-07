import { useMemo, useRef, type ReactNode } from 'react'
import {
  GestureRecognizerState,
  PanGestureRecognizer,
  ScrollView,
  ScrollViewContent,
  View,
  type Corner,
  type ViewRef,
} from 'nitro-ui-renderer'
import { Tabs } from '../ui/kit'
import { useSlide } from '../ui/motion'
import { color, gutter, radius } from '../ui/theme'
import { useTap } from '../ui/useTap'

export type Tool = 'studio' | 'audio' | 'secure' | 'chat' | 'view'

export const TOOLS = [
  { value: 'studio', label: 'Studio' },
  { value: 'audio', label: 'Audio' },
  { value: 'secure', label: 'Secure' },
  { value: 'chat', label: 'Chat' },
  { value: 'view', label: 'View' },
] as const

/** How tall the deck's own content is. The bottom safe area is added underneath. */
export const DECK_HEIGHT = 376

/** With the keyboard up, the deck shrinks to its tabs and the field being typed in. */
export const TYPING_HEIGHT = 176

/**
 * The control deck: a sheet of paper that slides up over the bottom of the
 * call. It stays mounted and moves on a transform, so opening it lays nothing
 * out again and the video above it never resizes. Pull the handle down, or tap
 * it, to put the deck away.
 */
export function Deck({
  open,
  tool,
  onTool,
  onClose,
  marked,
  bottomInset,
  keyboardInset,
  children,
}: {
  open: boolean
  tool: Tool
  onTool: (tool: Tool) => void
  onClose: () => void
  /** Tabs with something new behind them. */
  marked: readonly Tool[]
  bottomInset: number
  keyboardInset: number
  children: ReactNode
}) {
  const typing = open && keyboardInset > 0
  const height = typing ? TYPING_HEIGHT : DECK_HEIGHT + bottomInset
  const away = DECK_HEIGHT + bottomInset + 32
  const sheet = useRef<ViewRef | null>(null)
  // Where the sheet rests before the first spring. This style never changes afterwards.
  const start = useRef(open ? 0 : away).current
  useSlide(sheet, open ? 0 : away)

  const close = useRef(onClose)
  close.current = onClose
  const tap = useTap(onClose, false)
  const handle = useMemo(() => {
    const pan = new PanGestureRecognizer()
    pan.maximumNumberOfTouches = 1
    pan.onPan = (recognizer, view) => {
      if (recognizer.state !== GestureRecognizerState.Ended) return
      try {
        if (recognizer.translation(view).y > 24) close.current()
      } catch {
        // Nothing to read. Leave the deck where it is.
      }
    }
    return [...tap, pan]
  }, [tap])

  return (
    <View
      ref={sheet}
      style={{
        background: color.paper,
        cornerRadius: radius.deck,
        maskedCorners: TOP_CORNERS,
        translateY: start,
      }}
      layout={{ position: 'absolute', left: 0, right: 0, bottom: typing ? keyboardInset : 0, height, overflow: 'hidden' }}
    >
      <View layout={{ height: 22, alignItems: 'center', justifyContent: 'center' }} gestureRecognizers={handle}>
        <View style={{ background: color.faint, cornerRadius: 2 }} layout={{ width: 36, height: 4 }} />
      </View>
      <View layout={{ paddingHorizontal: gutter }}>
        <Tabs options={TOOLS} value={tool} onChange={onTool} marked={marked} spread />
      </View>
      <ScrollView showsVerticalScrollIndicator={false} contentInsetAdjustmentBehavior="never">
        <ScrollViewContent
          layout={{ paddingHorizontal: gutter, paddingTop: 14, paddingBottom: (typing ? 0 : bottomInset) + 18 }}
        >
          {children}
        </ScrollViewContent>
      </ScrollView>
    </View>
  )
}

const TOP_CORNERS: Corner[] = ['topLeft', 'topRight']
