import { createElement, useCallback, useEffect, useRef, type Ref } from 'react'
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

  const handleRef = useCallback(
    (instance: NativeRTCVideoView | null) => {
      nativeViewRef.current = instance
      if (typeof ref === 'function') {
        ref(instance)
      } else if (ref != null) {
        ref.current = instance
      }
    },
    [ref]
  )

  useEffect(() => {
    return () => {
      const view = nativeViewRef.current
      if (view != null) {
        view.trackId = undefined
      }
    }
  }, [])

  return createElement(NativeRTCVideoHostView, {
    ...props,
    ref: handleRef,
  })
}
