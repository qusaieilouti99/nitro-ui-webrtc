import { describe, expect, it } from 'bun:test'
import hybridClasses from '../nitrogen/generated/hybrid-classes.json'
import type {
  ScreenCapture,
  ScreenCaptureOptions,
  ScreenCaptureState,
  ScreenCaptureStatus,
} from '../src/index'

describe('nitro-ui-webrtc-screen spec & audio capture contract', () => {
  it('registers ScreenCapture HybridObject for both iOS and Android', () => {
    expect(hybridClasses.classes.ScreenCapture.apple.implementation.className).toBe(
      'HybridScreenCapture'
    )
    expect(hybridClasses.classes.ScreenCapture.android.implementation.className).toBe(
      'HybridScreenCapture'
    )
  })

  it('supports screen audio options, status diagnostics, and live audio controls in TypeScript types', () => {
    const options: ScreenCaptureOptions = {
      width: 1280,
      height: 720,
      fps: 30,
      captureAudio: true,
      audioGain: 0.85,
      appGroupId: 'group.com.example.app',
      broadcastExtensionBundleId: 'com.example.app.BroadcastUpload',
    }
    expect(options.captureAudio).toBe(true)
    expect(options.audioGain).toBe(0.85)

    const activeStatus: ScreenCaptureStatus = {
      state: 'capturing' satisfies ScreenCaptureState,
      isSupported: true,
      activeTrackId: 'ext-video-123',
      audioCaptured: true,
    }
    expect(activeStatus.audioCaptured).toBe(true)
    expect(activeStatus.audioWarning).toBeUndefined()

    const fallbackStatus: ScreenCaptureStatus = {
      state: 'capturing',
      isSupported: true,
      activeTrackId: 'ext-video-456',
      audioCaptured: false,
      audioWarning: 'RECORD_AUDIO permission is required to capture screen audio on Android.',
    }
    expect(fallbackStatus.audioCaptured).toBe(false)
    expect(fallbackStatus.audioWarning).toContain('RECORD_AUDIO')

    // Compile-time check for ScreenCapture static methods.
    type StaticApi = {
      isSupported: typeof ScreenCapture.isSupported
      isAudioCaptureSupported: typeof ScreenCapture.isAudioCaptureSupported
      getStatus: typeof ScreenCapture.getStatus
      startCapture: typeof ScreenCapture.startCapture
      stopCapture: typeof ScreenCapture.stopCapture
      setAudioGain: typeof ScreenCapture.setAudioGain
      setAudioMuted: typeof ScreenCapture.setAudioMuted
      addOnStatusChangeListener: typeof ScreenCapture.addOnStatusChangeListener
    }
    const checkSignature: ((api: StaticApi) => boolean) = () => true
    expect(checkSignature).toBeTypeOf('function')
  })
})
