import { createElement, useCallback, useEffect, useLayoutEffect, useRef, type Ref } from 'react'
import { registerView, viewPropsSetters, type SharedViewProps } from 'nitro-ui-renderer'
import { NativeRTCVideoView } from './specs/NativeRTCVideoView.nitro'
import type { AndroidRenderMode, VideoDimensions, VideoFit } from './specs/types/VideoViewTypes'

/** Structural match for `VideoTrack` from `nitro-ui-webrtc`. */
export interface VideoTrackLike {
  readonly id: string
  readonly isLocal: boolean
}

/** Props for {@link RTCVideoView}. */
export interface RTCVideoViewProps extends SharedViewProps {
  /** Ref to the underlying native `NativeRTCVideoView` HybridObject for imperative methods (`startPiP`, `stopPiP`, `captureFrameToFile`). */
  ref?: Ref<NativeRTCVideoView>
  /** Live local or remote `VideoTrack` HybridObject (no stream URL strings!). */
  track?: VideoTrackLike
  /** Horizontally mirrors the video frame (typically `true` for front camera previews). Defaults to `false`. */
  mirror?: boolean
  /** How video scales inside its layout box (`'cover'` or `'contain'`). Defaults to `'cover'`. */
  objectFit?: VideoFit
  /**
   * Android rendering surface mode:
   * - `'texture'` (default): participates in NitroUI rounded corners, opacity, spring animations, and scroll views.
   * - `'surface'`: hardware overlay path for lowest end-to-end latency.
   */
  androidRenderMode?: AndroidRenderMode
  /** iOS: enables native Picture-in-Picture backed by `AVSampleBufferDisplayLayer`. Defaults to `false`. */
  enablePiP?: boolean
  /** Fired once when the first decoded video frame paints, eliminating black-flash mounts. */
  onFirstFrameRendered?: () => void
  /** Fired whenever the underlying decoded video dimensions or rotation change. */
  onVideoSizeChanged?: (dimensions: VideoDimensions) => void
}

declare module 'nitro-ui-renderer' {
  interface ViewDefinitionMap {
    RTCVideoView: { view: NativeRTCVideoView; props: RTCVideoViewProps }
  }
}

const NativeRTCVideoHostView = registerView('RTCVideoView', () => new NativeRTCVideoView(), {
  ...viewPropsSetters,
  track: (view, track) => {
    view.trackId = track === undefined ? undefined : track.id
  },
  mirror: (view, mirror) => {
    view.mirror = mirror === undefined ? false : mirror
  },
  objectFit: (view, fit) => {
    view.objectFit = fit === undefined ? 'cover' : fit
  },
  androidRenderMode: (view, mode) => {
    view.androidRenderMode = mode === undefined ? 'texture' : mode
  },
  enablePiP: (view, pip) => {
    view.enablePiP = pip === undefined ? false : pip
  },
  onFirstFrameRendered: (view, callback) => {
    view.onFirstFrameRendered = callback
  },
  onVideoSizeChanged: (view, callback) => {
    view.onVideoSizeChanged = callback
  },
})

/**
 * Native NitroUI video view backed by:
 * - iOS: `AVSampleBufferDisplayLayer` (direct hardware compositor scanout + native PiP)
 * - Android: shared singleton `EglBase` with selectable `TextureView` / `SurfaceView`
 */
export function RTCVideoView({ ref, ...props }: RTCVideoViewProps) {
  const nativeViewRef = useRef<NativeRTCVideoView | null>(null)
  const forwardedRef = useRef<Ref<NativeRTCVideoView> | undefined>(ref)
  const attachedRef = useRef<Ref<NativeRTCVideoView> | undefined>(undefined)
  const refCleanup = useRef<(() => void) | null>(null)
  forwardedRef.current = ref

  const detachForwardedRef = useCallback(() => {
    const cleanup = refCleanup.current
    refCleanup.current = null
    const currentRef = attachedRef.current
    attachedRef.current = undefined
    if (cleanup != null) {
      cleanup()
    } else if (typeof currentRef === 'function') {
      currentRef(null)
    } else if (currentRef != null) {
      currentRef.current = null
    }
  }, [])

  const attachForwardedRef = useCallback(
    (targetRef: Ref<NativeRTCVideoView> | undefined, instance: NativeRTCVideoView) => {
      attachedRef.current = targetRef
      if (typeof targetRef === 'function') {
        const result = targetRef(instance)
        refCleanup.current = typeof result === 'function' ? result : null
      } else if (targetRef != null) {
        targetRef.current = instance
      }
    },
    []
  )

  const handleRef = useCallback(
    (instance: NativeRTCVideoView | null) => {
      if (instance == null) {
        // In React 19, ref detach runs synchronously BEFORE useEffect cleanup,
        // so detach the native track here before clearing nativeViewRef.
        const prev = nativeViewRef.current
        if (prev != null) {
          prev.trackId = undefined
        }
        nativeViewRef.current = null
        detachForwardedRef()
      } else {
        nativeViewRef.current = instance
        attachForwardedRef(forwardedRef.current, instance)
      }
    },
    [attachForwardedRef, detachForwardedRef]
  )

  useLayoutEffect(() => {
    const instance = nativeViewRef.current
    if (instance != null && attachedRef.current !== ref) {
      detachForwardedRef()
      attachForwardedRef(ref, instance)
    }
  }, [ref, attachForwardedRef, detachForwardedRef])

  useEffect(() => {
    return () => {
      const view = nativeViewRef.current
      if (view != null) {
        view.trackId = undefined
        nativeViewRef.current = null
      }
    }
  }, [])

  return createElement(NativeRTCVideoHostView, {
    ...props,
    ref: handleRef,
  })
}
