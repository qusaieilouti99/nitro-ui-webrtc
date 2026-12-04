import { useEffect, useMemo, useRef } from 'react'
import { AnimationCurve, TapGestureRecognizer } from 'nitro-ui-renderer'

/**
 * A tap recognizer that always calls the latest handler, so the native
 * recognizer is created once per view. The view dips and recovers on tap.
 */
export function useTap(onTap: (() => void) | undefined, feedback: boolean = true) {
  const handler = useRef(onTap)
  useEffect(() => {
    handler.current = onTap
  })

  return useMemo(() => {
    const tap = new TapGestureRecognizer()
    tap.onTap = (_recognizer, view) => {
      if (handler.current === undefined) return
      handler.current()
      if (!feedback) return
      try {
        const rest = view.opacity
        view.opacity = rest * 0.5
        view.animate(0.28, AnimationCurve.EaseOut, () => {
          view.opacity = rest
        }).startAnimation()
      } catch {
        // Feedback is a nicety. The tap has already been handled.
      }
    }
    return [tap]
  }, [feedback])
}
