import { useEffect, useRef, type RefObject } from 'react'
import type { Animator, ViewSpec } from 'nitro-ui-renderer'

/** Stops an in-flight animator in place so a newer animation can take over cleanly. */
export function stopAnimator(animator: Animator | undefined) {
  if (animator === undefined) return
  try {
    animator.stopAnimation(true)
  } catch {
    // Already finished or disposed.
  }
}

/**
 * Runs `apply` inside a native spring. If the animator is unavailable the
 * change is applied at once, so a view never rests in its starting pose.
 */
export function spring(
  view: ViewSpec,
  apply: () => void,
  duration: number = 0.44,
  damping: number = 0.86
): Animator | undefined {
  try {
    const animator = view.animateSpring(duration, damping, apply)
    animator.startAnimation()
    return animator
  } catch {
    try {
      apply()
    } catch {
      // The view is gone.
    }
    return undefined
  }
}

/**
 * Keeps a view's vertical offset on `y`, moving there with a spring whenever it
 * changes. The offset is a transform, so nothing is laid out again and video
 * underneath never resizes. Give the view the same starting `translateY` in its
 * style so the first frame is already in place.
 */
export function useSlide(ref: RefObject<ViewSpec | null>, y: number) {
  const settled = useRef(y)
  const active = useRef<Animator | undefined>(undefined)

  useEffect(() => {
    if (settled.current === y) return
    settled.current = y
    const view = ref.current
    if (view === null) return
    stopAnimator(active.current)
    active.current = spring(view, () => view.setTranslation(0, y, 0))
  }, [ref, y])

  useEffect(
    () => () => {
      stopAnimator(active.current)
      active.current = undefined
    },
    []
  )
}
