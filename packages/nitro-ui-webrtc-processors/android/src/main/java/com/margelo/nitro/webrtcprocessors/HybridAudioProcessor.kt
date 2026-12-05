package com.margelo.nitro.webrtcprocessors

import androidx.annotation.Keep
import com.facebook.proguard.annotations.DoNotStrip
import com.margelo.nitro.webrtc.WebRTCEngine
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.atomic.AtomicReference
import kotlin.math.PI
import kotlin.math.sin
import kotlin.math.sqrt
import kotlin.math.tanh

@DoNotStrip
@Keep
class HybridAudioProcessor : HybridAudioProcessorSpec() {
  private data class FilterSnapshot(
    val filter: AudioFilterType,
    val intensity: Double
  )

  private class ChannelDspState {
    val prevIn = FloatArray(MAX_CHANNELS)
    val prevOut = FloatArray(MAX_CHANNELS)
    var phase: Double = 0.0
  }

  companion object : HybridAudioProcessorSpec.Companion {
    private const val MAX_CHANNELS = 8
    private val activeParams = ConcurrentHashMap<String, AtomicReference<FilterSnapshot>>()

    // Default Chromium builds do not mutate outbound microphone PCM in-place via monitoring
    // callbacks; flips to true only when linked with a NitroAudioProcessingBridge engine patch.
    override val isInPlaceAudioProcessingSupported: Boolean
      get() = false

    override fun setFilter(trackId: String, filter: AudioFilterType, intensity: Double?) {
      if (filter == AudioFilterType.NONE) {
        clearFilter(trackId)
        return
      }
      val clamped = (intensity ?: 0.75).coerceIn(0.0, 1.0)
      val snapshot = FilterSnapshot(filter, clamped)
      val existingRef = activeParams[trackId]
      if (existingRef != null) {
        // Lock-free atomic parameter update on the existing audio processor closure.
        existingRef.set(snapshot)
        return
      }

      val paramsRef = AtomicReference(snapshot)
      activeParams[trackId] = paramsRef
      val state = ChannelDspState()

      WebRTCEngine.setAudioProcessor(trackId) { pcm16, sampleRate, channels ->
        val sampleCount = pcm16.size / 2
        if (sampleCount <= 0) return@setAudioProcessor

        val params = paramsRef.get()
        val ch = channels.coerceAtLeast(1)
        val trackedCh = ch.coerceAtMost(MAX_CHANNELS)
        val frames = sampleCount / ch
        val safeRate = sampleRate.coerceAtLeast(8000)

        when (params.filter) {
          AudioFilterType.NONE -> return@setAudioProcessor

          AudioFilterType.NOISE_GATE -> {
            var sumSq = 0.0
            for (i in 0 until sampleCount) {
              val s = readInt16LE(pcm16, i) / 32768.0
              sumSq += s * s
            }
            val rms = sqrt(sumSq / sampleCount)
            val threshold = 0.015 + params.intensity * 0.08
            if (rms < threshold) {
              for (i in 0 until sampleCount) {
                val out = (readInt16LE(pcm16, i) * 0.08f).toInt().coerceIn(-32768, 32767)
                writeInt16LE(pcm16, i, out)
              }
            }
          }

          AudioFilterType.HIGH_PASS -> {
            val cutoff = 120.0 + params.intensity * 230.0
            val dt = 1.0 / safeRate
            val rc = 1.0 / (2.0 * PI * cutoff)
            val alpha = (rc / (rc + dt)).toFloat()
            val prevIn = state.prevIn
            val prevOut = state.prevOut
            for (f in 0 until frames) {
              val base = f * ch
              for (c in 0 until trackedCh) {
                val idx = base + c
                val x = readInt16LE(pcm16, idx).toFloat()
                val y = alpha * (prevOut[c] + x - prevIn[c])
                prevIn[c] = x
                prevOut[c] = y
                writeInt16LE(pcm16, idx, y.toInt().coerceIn(-32768, 32767))
              }
            }
          }

          AudioFilterType.GAIN_BOOST -> {
            val gain = 1.0 + params.intensity * 2.2
            for (i in 0 until sampleCount) {
              val norm = (readInt16LE(pcm16, i) / 32768.0) * gain
              val clipped = (tanh(norm) * 32767.0).toInt().coerceIn(-32768, 32767)
              writeInt16LE(pcm16, i, clipped)
            }
          }

          AudioFilterType.VOICE_CLARITY -> {
            val alpha = 0.88f
            val boost = 1.0 + params.intensity * 0.55
            val prevIn = state.prevIn
            val prevOut = state.prevOut
            for (f in 0 until frames) {
              val base = f * ch
              for (c in 0 until trackedCh) {
                val idx = base + c
                val x = readInt16LE(pcm16, idx).toFloat()
                val hp = alpha * (prevOut[c] + x - prevIn[c])
                prevIn[c] = x
                prevOut[c] = hp
                val mixed = ((x * 0.65 + hp * 0.35) / 32768.0) * boost
                val out = (tanh(mixed) * 32767.0).toInt().coerceIn(-32768, 32767)
                writeInt16LE(pcm16, idx, out)
              }
            }
          }

          AudioFilterType.ROBOT -> {
            val modFreq = 55.0 + params.intensity * 85.0
            val inc = (2.0 * PI * modFreq) / safeRate
            var phase = state.phase
            for (f in 0 until frames) {
              val carrier = sin(phase)
              phase += inc
              if (phase > 2.0 * PI) phase -= 2.0 * PI
              val base = f * ch
              for (c in 0 until ch) {
                val idx = base + c
                val out = (readInt16LE(pcm16, idx) * carrier).toInt().coerceIn(-32768, 32767)
                writeInt16LE(pcm16, idx, out)
              }
            }
            state.phase = phase
          }
        }
      }
    }

    override fun clearFilter(trackId: String) {
      activeParams.remove(trackId)
      WebRTCEngine.setAudioProcessor(trackId, null)
    }

    override fun getActiveFilter(trackId: String): AudioFilterType {
      return activeParams[trackId]?.get()?.filter ?: AudioFilterType.NONE
    }

    private fun readInt16LE(buf: ByteArray, index: Int): Int {
      val off = index * 2
      val lo = buf[off].toInt() and 0xFF
      val hi = buf[off + 1].toInt()
      return (hi shl 8) or lo
    }

    private fun writeInt16LE(buf: ByteArray, index: Int, value: Int) {
      val off = index * 2
      buf[off] = (value and 0xFF).toByte()
      buf[off + 1] = ((value shr 8) and 0xFF).toByte()
    }
  }
}
