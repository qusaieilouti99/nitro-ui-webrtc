package com.margelo.nitro.webrtcprocessors

import androidx.annotation.Keep
import com.facebook.proguard.annotations.DoNotStrip
import com.margelo.nitro.webrtc.WebRTCEngine
import java.util.concurrent.ConcurrentHashMap
import kotlin.math.PI
import kotlin.math.sin
import kotlin.math.sqrt
import kotlin.math.tanh

@DoNotStrip
@Keep
class HybridAudioProcessor : HybridAudioProcessorSpec() {
  companion object : HybridAudioProcessorSpec.Companion {
    private val activeFilters = ConcurrentHashMap<String, AudioFilterType>()

    override fun setFilter(trackId: String, filter: AudioFilterType, intensity: Double?) {
      if (filter == AudioFilterType.NONE) {
        activeFilters.remove(trackId)
        WebRTCEngine.setAudioProcessor(trackId, null)
        return
      }
      activeFilters[trackId] = filter
      val clamped = (intensity ?: 0.75).coerceIn(0.0, 1.0)
      var prevIn = 0f
      var prevOut = 0f
      var phase = 0.0

      WebRTCEngine.setAudioProcessor(trackId) { pcm16, sampleRate, channels ->
        val sampleCount = pcm16.size / 2
        if (sampleCount <= 0) return@setAudioProcessor

        when (filter) {
          AudioFilterType.NONE -> return@setAudioProcessor

          AudioFilterType.NOISE_GATE -> {
            var sumSq = 0.0
            for (i in 0 until sampleCount) {
              val s = readInt16LE(pcm16, i) / 32768.0
              sumSq += s * s
            }
            val rms = sqrt(sumSq / sampleCount)
            val threshold = 0.015 + clamped * 0.08
            if (rms < threshold) {
              for (i in 0 until sampleCount) {
                val out = (readInt16LE(pcm16, i) * 0.08f).toInt().coerceIn(-32768, 32767)
                writeInt16LE(pcm16, i, out)
              }
            }
          }

          AudioFilterType.HIGH_PASS -> {
            val cutoff = 120.0 + clamped * 230.0
            val dt = 1.0 / sampleRate.coerceAtLeast(8000)
            val rc = 1.0 / (2.0 * PI * cutoff)
            val alpha = (rc / (rc + dt)).toFloat()
            for (i in 0 until sampleCount) {
              val x = readInt16LE(pcm16, i).toFloat()
              val y = alpha * (prevOut + x - prevIn)
              prevIn = x
              prevOut = y
              writeInt16LE(pcm16, i, y.toInt().coerceIn(-32768, 32767))
            }
          }

          AudioFilterType.GAIN_BOOST -> {
            val gain = 1.0 + clamped * 2.2
            for (i in 0 until sampleCount) {
              val norm = (readInt16LE(pcm16, i) / 32768.0) * gain
              val clipped = (tanh(norm) * 32767.0).toInt().coerceIn(-32768, 32767)
              writeInt16LE(pcm16, i, clipped)
            }
          }

          AudioFilterType.VOICE_CLARITY -> {
            val alpha = 0.88f
            val boost = 1.0 + clamped * 0.55
            for (i in 0 until sampleCount) {
              val x = readInt16LE(pcm16, i).toFloat()
              val hp = alpha * (prevOut + x - prevIn)
              prevIn = x
              prevOut = hp
              val mixed = ((x * 0.65 + hp * 0.35) / 32768.0) * boost
              val out = (tanh(mixed) * 32767.0).toInt().coerceIn(-32768, 32767)
              writeInt16LE(pcm16, i, out)
            }
          }

          AudioFilterType.ROBOT -> {
            val ch = channels.coerceAtLeast(1)
            val frames = sampleCount / ch
            val modFreq = 55.0 + clamped * 85.0
            val inc = (2.0 * PI * modFreq) / sampleRate.coerceAtLeast(8000)
            for (f in 0 until frames) {
              val carrier = sin(phase)
              phase += inc
              if (phase > 2.0 * PI) phase -= 2.0 * PI
              for (c in 0 until ch) {
                val idx = f * ch + c
                val out = (readInt16LE(pcm16, idx) * carrier).toInt().coerceIn(-32768, 32767)
                writeInt16LE(pcm16, idx, out)
              }
            }
          }
        }
      }
    }

    override fun clearFilter(trackId: String) {
      activeFilters.remove(trackId)
      WebRTCEngine.setAudioProcessor(trackId, null)
    }

    override fun getActiveFilter(trackId: String): AudioFilterType {
      return activeFilters[trackId] ?: AudioFilterType.NONE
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
