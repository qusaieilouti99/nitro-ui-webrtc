package com.margelo.nitro.webrtcscreen

import android.Manifest
import android.annotation.SuppressLint
import android.content.Context
import android.content.pm.PackageManager
import android.media.AudioAttributes
import android.media.AudioFormat
import android.media.AudioPlaybackCaptureConfiguration
import android.media.AudioRecord
import android.media.projection.MediaProjection
import android.os.Build
import android.os.Process
import androidx.annotation.Keep
import androidx.annotation.RequiresApi
import com.margelo.nitro.webrtc.spi.NitroAudioStage
import com.margelo.nitro.webrtc.spi.NitroMediaKind
import com.margelo.nitro.webrtc.spi.NitroRegistrationToken
import com.margelo.nitro.webrtc.spi.NitroTrackState
import com.margelo.nitro.webrtc.spi.NitroWebRTCSPI
import java.util.concurrent.atomic.AtomicBoolean

@Keep
internal object ScreenAudioMixerNative {
  @JvmStatic
  external fun nativeCreate(initialGain: Float): Long

  @JvmStatic
  external fun nativeRegisterBridge(mixerPtr: Long): Long

  @JvmStatic
  external fun nativePushPcmI16(
    mixerPtr: Long,
    samples: ShortArray,
    framesPerChannel: Int,
    sampleRateHz: Int,
    numChannels: Int,
  )

  @JvmStatic
  external fun nativeSetGain(mixerPtr: Long, gain: Float)

  @JvmStatic
  external fun nativeSetMuted(mixerPtr: Long, muted: Boolean)

  @JvmStatic
  external fun nativeReset(mixerPtr: Long)

  @JvmStatic
  external fun nativeDestroy(mixerPtr: Long)
}

internal interface ScreenAudioController {
  fun setGain(gain: Float)
  fun setMuted(muted: Boolean)
  fun stop()
}

internal data class ScreenAudioStartResult(
  val capturer: ScreenAudioController?,
  val audioCaptured: Boolean,
  val audioWarning: String?,
)

internal object ScreenAudioSupport {
  internal const val SCREEN_AUDIO_STAGE_ID = "com.nitroui.screen.audio"

  fun clampGain(gain: Double): Float {
    if (!gain.isFinite()) return 1.0f
    return gain.toFloat().coerceIn(0.0f, 2.0f)
  }

  fun tryStart(
    ctx: Context,
    mediaProjection: MediaProjection?,
    options: ScreenCaptureOptions,
  ): ScreenAudioStartResult {
    if (options.captureAudio != true) {
      return ScreenAudioStartResult(
        capturer = null,
        audioCaptured = false,
        audioWarning = null,
      )
    }

    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) {
      return ScreenAudioStartResult(
        capturer = null,
        audioCaptured = false,
        audioWarning = "Android screen audio capture requires Android 10 (API 29) or newer.",
      )
    }

    if (!NitroWebRTCSPI.supportsNativeAudioProcessing) {
      return ScreenAudioStartResult(
        capturer = null,
        audioCaptured = false,
        audioWarning = "Audio processing hooks (NWA1) are not available in this engine build.",
      )
    }

    if (ctx.checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
      return ScreenAudioStartResult(
        capturer = null,
        audioCaptured = false,
        audioWarning = "RECORD_AUDIO permission is required to capture screen audio on Android.",
      )
    }

    if (mediaProjection == null) {
      return ScreenAudioStartResult(
        capturer = null,
        audioCaptured = false,
        audioWarning = "MediaProjection instance is unavailable for audio playback capture.",
      )
    }

    val initialGain = clampGain(options.audioGain ?: 1.0)
    return ScreenAudioCapturer.start(mediaProjection, initialGain)
  }
}

@RequiresApi(Build.VERSION_CODES.Q)
internal class ScreenAudioCapturer private constructor(
  private val audioRecord: AudioRecord,
  private val channelCount: Int,
  private val sampleRateHz: Int,
  initialMixerPtr: Long,
  private val stageToken: NitroRegistrationToken,
) : ScreenAudioController {
  private val running = AtomicBoolean(true)
  private val stopped = AtomicBoolean(false)
  private val nativeLock = Any()
  private var nativeMixerPtr: Long = initialMixerPtr
  private var readerFinished = false
  private var destroyRequested = false

  private val readerThread = Thread({
    try {
      Process.setThreadPriority(Process.THREAD_PRIORITY_URGENT_AUDIO)
    } catch (_: Throwable) {
    }

    val chunkFrames = FRAMES_PER_CHUNK
    val pcmBuffer = ShortArray(chunkFrames * channelCount)

    try {
      while (running.get()) {
        val shortsRead = audioRecord.read(
          pcmBuffer,
          0,
          pcmBuffer.size,
          AudioRecord.READ_BLOCKING,
        )
        if (shortsRead > 0) {
          val frames = shortsRead / channelCount
          if (frames > 0 && running.get()) {
            val ptr = synchronized(nativeLock) {
              if (destroyRequested) 0L else nativeMixerPtr
            }
            if (ptr != 0L) {
              ScreenAudioMixerNative.nativePushPcmI16(
                ptr,
                pcmBuffer,
                frames,
                sampleRateHz,
                channelCount,
              )
            }
          }
        } else if (shortsRead < 0) {
          if (!running.get() ||
              shortsRead == AudioRecord.ERROR_INVALID_OPERATION ||
              shortsRead == AudioRecord.ERROR_BAD_VALUE ||
              shortsRead == AudioRecord.ERROR_DEAD_OBJECT) {
            break
          }
        }
      }
    } catch (_: Throwable) {
    } finally {
      var ptrToDestroy = 0L
      var shouldReleaseRecord = false
      synchronized(nativeLock) {
        readerFinished = true
        if (destroyRequested) {
          ptrToDestroy = nativeMixerPtr
          nativeMixerPtr = 0L
          shouldReleaseRecord = true
        }
      }
      if (ptrToDestroy != 0L) {
        ScreenAudioMixerNative.nativeDestroy(ptrToDestroy)
      }
      if (shouldReleaseRecord) {
        try { audioRecord.release() } catch (_: Throwable) {}
      }
    }
  }, "NitroWebRTC-ScreenAudio").apply {
    isDaemon = true
  }

  private fun startReader() {
    readerThread.start()
  }

  override fun setGain(gain: Float) {
    synchronized(nativeLock) {
      if (nativeMixerPtr != 0L) {
        ScreenAudioMixerNative.nativeSetGain(nativeMixerPtr, gain)
      }
    }
  }

  override fun setMuted(muted: Boolean) {
    synchronized(nativeLock) {
      if (nativeMixerPtr != 0L) {
        ScreenAudioMixerNative.nativeSetMuted(nativeMixerPtr, muted)
      }
    }
  }

  override fun stop() {
    if (!stopped.compareAndSet(false, true)) return
    running.set(false)

    // Detach stage immediately so Chromium stops pulling screen audio right away.
    try { stageToken.cancel() } catch (_: Throwable) {}
    synchronized(nativeLock) {
      if (nativeMixerPtr != 0L) {
        ScreenAudioMixerNative.nativeReset(nativeMixerPtr)
      }
    }
    try { audioRecord.stop() } catch (_: Throwable) {}

    try {
      readerThread.join(150L)
    } catch (_: InterruptedException) {
      Thread.currentThread().interrupt()
    }

    var ptrToDestroy = 0L
    var shouldReleaseRecord = false
    synchronized(nativeLock) {
      destroyRequested = true
      if (readerFinished) {
        ptrToDestroy = nativeMixerPtr
        nativeMixerPtr = 0L
        shouldReleaseRecord = true
      }
    }
    if (ptrToDestroy != 0L) {
      ScreenAudioMixerNative.nativeDestroy(ptrToDestroy)
    }
    if (shouldReleaseRecord) {
      try { audioRecord.release() } catch (_: Throwable) {}
    }
  }

  companion object {
    private const val SAMPLE_RATE_HZ = 48000
    private const val FRAMES_PER_CHUNK = 480 // 10 ms at 48 kHz

    @SuppressLint("MissingPermission")
    fun start(mediaProjection: MediaProjection, initialGain: Float): ScreenAudioStartResult {
      var audioRecord: AudioRecord? = null
      var mixerPtr = 0L
      var stageToken: NitroRegistrationToken? = null

      try {
        val playbackConfig = AudioPlaybackCaptureConfiguration.Builder(mediaProjection)
          .addMatchingUsage(AudioAttributes.USAGE_MEDIA)
          .addMatchingUsage(AudioAttributes.USAGE_GAME)
          .addMatchingUsage(AudioAttributes.USAGE_UNKNOWN)
          .build()

        val created = createAudioRecord(playbackConfig)
          ?: return ScreenAudioStartResult(
            capturer = null,
            audioCaptured = false,
            audioWarning = "Failed to initialize Android AudioPlaybackCapture AudioRecord.",
          )
        audioRecord = created.first
        val channelCount = created.second

        mixerPtr = ScreenAudioMixerNative.nativeCreate(initialGain)
        if (mixerPtr == 0L) {
          audioRecord.release()
          return ScreenAudioStartResult(
            capturer = null,
            audioCaptured = false,
            audioWarning = "Failed to allocate native ScreenAudioMixer.",
          )
        }

        val bridgeToken = ScreenAudioMixerNative.nativeRegisterBridge(mixerPtr)
        if (bridgeToken == 0L) {
          ScreenAudioMixerNative.nativeDestroy(mixerPtr)
          audioRecord.release()
          return ScreenAudioStartResult(
            capturer = null,
            audioCaptured = false,
            audioWarning = "Failed to register native ScreenAudioMixer bridge.",
          )
        }

        stageToken = NitroWebRTCSPI.attachAudioStage(
          id = ScreenAudioSupport.SCREEN_AUDIO_STAGE_ID,
          stage = NitroAudioStage.MIX,
          handle = bridgeToken,
        )

        audioRecord.startRecording()
        if (audioRecord.recordingState != AudioRecord.RECORDSTATE_RECORDING) {
          throw IllegalStateException("AudioRecord did not enter RECORDSTATE_RECORDING.")
        }

        val capturer = ScreenAudioCapturer(
          audioRecord = audioRecord,
          channelCount = channelCount,
          sampleRateHz = SAMPLE_RATE_HZ,
          initialMixerPtr = mixerPtr,
          stageToken = stageToken,
        )
        capturer.startReader()

        val hasLiveLocalAudio = NitroWebRTCSPI.listAudioTracks().any {
          it.kind == NitroMediaKind.AUDIO && it.isLocal && it.readyState == NitroTrackState.LIVE
        }
        val warning = if (hasLiveLocalAudio) {
          null
        } else {
          "No active local microphone audio track detected yet; screen audio will mix once microphone capture is active."
        }

        return ScreenAudioStartResult(
          capturer = capturer,
          audioCaptured = true,
          audioWarning = warning,
        )
      } catch (error: Throwable) {
        try { stageToken?.cancel() } catch (_: Throwable) {}
        if (mixerPtr != 0L) {
          try { ScreenAudioMixerNative.nativeDestroy(mixerPtr) } catch (_: Throwable) {}
        }
        try { audioRecord?.stop() } catch (_: Throwable) {}
        try { audioRecord?.release() } catch (_: Throwable) {}
        val reason = error.message?.takeIf { it.isNotBlank() } ?: error::class.java.simpleName
        return ScreenAudioStartResult(
          capturer = null,
          audioCaptured = false,
          audioWarning = "Failed to start Android screen audio capture: $reason",
        )
      }
    }

    @SuppressLint("MissingPermission")
    private fun createAudioRecord(
      playbackConfig: AudioPlaybackCaptureConfiguration,
    ): Pair<AudioRecord, Int>? {
      val layouts = arrayOf(
        AudioFormat.CHANNEL_IN_STEREO to 2,
        AudioFormat.CHANNEL_IN_MONO to 1,
      )
      for ((channelMask, channelCount) in layouts) {
        val minBuf = AudioRecord.getMinBufferSize(
          SAMPLE_RATE_HZ,
          channelMask,
          AudioFormat.ENCODING_PCM_16BIT,
        )
        if (minBuf <= 0) continue

        val minTargetBytes = FRAMES_PER_CHUNK * channelCount * 2 * 4
        val bufferSizeBytes = maxOf(minBuf * 2, minTargetBytes)
        val format = AudioFormat.Builder()
          .setEncoding(AudioFormat.ENCODING_PCM_16BIT)
          .setSampleRate(SAMPLE_RATE_HZ)
          .setChannelMask(channelMask)
          .build()

        var record: AudioRecord? = null
        try {
          record = AudioRecord.Builder()
            .setAudioFormat(format)
            .setBufferSizeInBytes(bufferSizeBytes)
            .setAudioPlaybackCaptureConfig(playbackConfig)
            .build()
          if (record.state == AudioRecord.STATE_INITIALIZED) {
            return record to channelCount
          }
          record.release()
        } catch (_: Throwable) {
          try { record?.release() } catch (_: Throwable) {}
        }
      }
      return null
    }
  }
}
