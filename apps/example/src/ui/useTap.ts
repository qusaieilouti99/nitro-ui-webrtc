import { useEffect, useMemo, useRef } from 'react'
import { AnimationCurve, TapGestureRecognizer, type Animator } from 'nitro-ui-renderer'
import { stopAnimator } from './motion'

/** How a view answers a tap: it dims and recovers, it gives like a key, or it does nothing. */
export type TapFeedback = 'dim' | 'press' | 'none'

/**
 * A tap recognizer that always calls the latest handler, so the native
 * recognizer is created once per view and the array handed to the view never
 * changes identity.
 */
export function useTap(onTap: (() => void) | undefined, feedback: boolean | TapFeedback = true) {
  const handler = useRef(onTap)
  useEffect(() => {
    handler.current = onTap
  })
  const kind: TapFeedback = feedback === true ? 'dim' : feedback === false ? 'none' : feedback
  const active = useRef<Animator | undefined>(undefined)
  const restOpacity = useRef<number | undefined>(undefined)
  const resetTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)

  useEffect(
    () => () => {
      if (resetTimer.current !== undefined) {
        clearTimeout(resetTimer.current)
        resetTimer.current = undefined
      }
      stopAnimator(active.current)
      active.current = undefined
      restOpacity.current = undefined
    },
    []
  )

  return useMemo(() => {
    const tap = new TapGestureRecognizer()
    tap.onTap = (_recognizer, view) => {
      if (handler.current === undefined) return
      handler.current()
      if (kind === 'none') return
      try {
        stopAnimator(active.current)
        active.current = undefined
        if (resetTimer.current !== undefined) {
          clearTimeout(resetTimer.current)
          resetTimer.current = undefined
        }
        if (kind === 'press') {
          view.setScale(0.94, 0.94, 1)
          try {
            const animator = view.animateSpring(0.36, 0.6, () => view.setScale(1, 1, 1))
            animator.startAnimation()
            active.current = animator
          } catch {
            view.setScale(1, 1, 1)
          }
        } else {
          // Reuse the original resting opacity on rapid taps so a view never gets stuck dimmed.
          const rest = restOpacity.current ?? view.opacity
          restOpacity.current = rest
          view.opacity = rest * 0.5
          const animator = view.animate(0.28, AnimationCurve.EaseOut, () => {
            view.opacity = rest
          })
          animator.startAnimation()
          active.current = animator
          resetTimer.current = setTimeout(() => {
            resetTimer.current = undefined
            restOpacity.current = undefined
          }, 300)
        }
      } catch {
        // Feedback is a nicety. The tap has already been handled.
      }
    }
    return [tap]
  }, [kind])
}
