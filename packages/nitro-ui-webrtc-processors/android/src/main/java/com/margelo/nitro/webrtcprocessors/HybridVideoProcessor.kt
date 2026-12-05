package com.margelo.nitro.webrtcprocessors

import android.os.Handler
import androidx.annotation.Keep
import com.facebook.proguard.annotations.DoNotStrip
import com.margelo.nitro.webrtc.spi.NitroVideoFrame
import com.margelo.nitro.webrtc.spi.NitroVideoFrameProcessor
import com.margelo.nitro.webrtc.spi.NitroVideoProcessResult
import com.margelo.nitro.webrtc.spi.NitroVideoProcessorStage
import com.margelo.nitro.webrtc.spi.NitroWebRTCSPI
import org.webrtc.JavaI420Buffer
import org.webrtc.TextureBufferImpl
import org.webrtc.VideoFrame
import java.nio.ByteBuffer
import java.util.concurrent.ConcurrentHashMap
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt

@DoNotStrip
@Keep
class HybridVideoProcessor : HybridVideoProcessorSpec() {
  private class CpuScratchBuffers {
    private var rowBuf = ByteArray(0)
    private var blurTmp = ByteArray(0)
    private var colSums = IntArray(0)

    fun obtainRowBuf(size: Int): ByteArray {
      if (rowBuf.size < size) {
        rowBuf = ByteArray(size)
      }
      return rowBuf
    }

    fun obtainBlurTmp(size: Int): ByteArray {
      if (blurTmp.size < size) {
        blurTmp = ByteArray(size)
      }
      return blurTmp
    }

    fun obtainColSums(size: Int): IntArray {
      if (colSums.size < size) {
        colSums = IntArray(size)
      }
      return colSums
    }
  }

  companion object : HybridVideoProcessorSpec.Companion {
    private const val BUILTIN_PROCESSOR_ID = "com.nitroui.processors.builtin"
    private val configLock = Any()
    private val stateLock = Any()
    private val activeFilters = ConcurrentHashMap<String, VideoFilterType>()
    private val activeProcessors = ConcurrentHashMap<String, BuiltinVideoFilterProcessor>()

    // Tracked per-track, per-SurfaceTextureHelper GL handler so every renderer is released
    // on its owning EGL thread when clearFilter(trackId) or onDetach(trackId) is called
    // (preventing ~50MB VRAM leaks).
    private val trackRenderers =
      ConcurrentHashMap<String, ConcurrentHashMap<Handler, GlVideoFilterRenderer>>()

    private val cpuScratch = ThreadLocal.withInitial { CpuScratchBuffers() }

    private class BuiltinVideoFilterProcessor(
      private val trackId: String,
      private val filter: VideoFilterType,
      private val intensity: Double,
    ) : NitroVideoFrameProcessor {
      override fun process(frame: NitroVideoFrame): NitroVideoProcessResult {
        return applyFilter(trackId, filter, intensity, frame)
      }

      override fun onDetach(trackId: String) {
        handleDetach(trackId, this)
      }
    }

    override fun setFilter(trackId: String, filter: VideoFilterType, intensity: Double?) {
      if (filter == VideoFilterType.NONE) {
        clearFilter(trackId)
        return
      }
      val clamped = (intensity ?: 0.85).coerceIn(0.0, 1.0)
      synchronized(configLock) {
        val processor = BuiltinVideoFilterProcessor(trackId, filter, clamped)
        synchronized(stateLock) {
          activeFilters[trackId] = filter
          activeProcessors[trackId] = processor
        }
        NitroWebRTCSPI.addVideoProcessor(
          trackId = trackId,
          id = BUILTIN_PROCESSOR_ID,
          stage = NitroVideoProcessorStage.EFFECTS,
          processor = processor,
        )
      }
    }

    override fun clearFilter(trackId: String) {
      synchronized(configLock) {
        NitroWebRTCSPI.removeVideoProcessor(trackId, BUILTIN_PROCESSOR_ID)
        synchronized(stateLock) {
          activeProcessors.remove(trackId)
          activeFilters.remove(trackId)
        }
        releaseTrackRenderers(trackId)
      }
    }

    override fun getActiveFilter(trackId: String): VideoFilterType {
      return activeFilters[trackId] ?: VideoFilterType.NONE
    }

    private fun handleDetach(trackId: String, processor: BuiltinVideoFilterProcessor) {
      val shouldRelease = synchronized(stateLock) {
        if (activeProcessors[trackId] !== processor) {
          false
        } else {
          activeProcessors.remove(trackId)
          activeFilters.remove(trackId)
          true
        }
      }
      if (shouldRelease) {
        releaseTrackRenderers(trackId)
      }
    }

    private fun releaseTrackRenderers(trackId: String) {
      val renderersForTrack = trackRenderers.remove(trackId) ?: return
      for ((_, renderer) in renderersForTrack) {
        try {
          renderer.release()
        } catch (_: Throwable) {
        }
      }
      renderersForTrack.clear()
    }

    private fun obtainGlRenderer(trackId: String, handler: Handler): GlVideoFilterRenderer {
      val perHandler = trackRenderers.computeIfAbsent(trackId) { ConcurrentHashMap() }
      return perHandler.computeIfAbsent(handler) { GlVideoFilterRenderer(handler) }
    }

    private fun applyFilter(
      trackId: String,
      filter: VideoFilterType,
      intensity: Double,
      frame: NitroVideoFrame
    ): NitroVideoProcessResult {
      if (filter == VideoFilterType.NONE) {
        return NitroVideoProcessResult.PassThrough
      }

      // Fast zero-CPU-copy OpenGL ES 2.0/3.0 GPU shader path for hardware camera TextureBuffers.
      val buffer = frame.buffer
      if (buffer is TextureBufferImpl) {
        val gpuFrame = try {
          val renderer = obtainGlRenderer(trackId, buffer.toI420Handler)
          renderer.processTextureFrame(frame.nativeFrame, buffer, filter, intensity)
        } catch (_: Throwable) {
          null
        }
        // Fail closed while a filter is active: drop the frame on FBO slot exhaustion or GL error
        // so unfiltered video frames never leak through blur/pixelate/etc.
        return if (gpuFrame != null) {
          NitroVideoProcessResult.Transformed(NitroVideoFrame(gpuFrame))
        } else {
          NitroVideoProcessResult.Drop
        }
      }

      // Software path for genuine CPU I420 frames. Fail closed if conversion fails while filtered.
      val srcI420 = frame.toI420() ?: return NitroVideoProcessResult.Drop
      val scratch = cpuScratch.get() ?: CpuScratchBuffers()
      var dstBuffer: JavaI420Buffer? = null
      try {
        val width = srcI420.width
        val height = srcI420.height
        val dst = JavaI420Buffer.allocate(width, height)
        dstBuffer = dst

        val srcY = srcI420.dataY
        val srcU = srcI420.dataU
        val srcV = srcI420.dataV
        val srcStrideY = srcI420.strideY
        val srcStrideU = srcI420.strideU
        val srcStrideV = srcI420.strideV

        val dstY = dst.dataY
        val dstU = dst.dataU
        val dstV = dst.dataV
        val dstStrideY = dst.strideY
        val dstStrideU = dst.strideU
        val dstStrideV = dst.strideV

        val cw = (width + 1) / 2
        val ch = (height + 1) / 2

        when (filter) {
          VideoFilterType.NONE -> {
            copyPlane(srcY, srcStrideY, dstY, dstStrideY, width, height, scratch)
            copyPlane(srcU, srcStrideU, dstU, dstStrideU, cw, ch, scratch)
            copyPlane(srcV, srcStrideV, dstV, dstStrideV, cw, ch, scratch)
          }

          VideoFilterType.NOIR -> {
            val contrast = 1.0 + intensity * 0.45
            val rowOut = scratch.obtainRowBuf(width)
            for (y in 0 until height) {
              val sRow = y * srcStrideY
              for (x in 0 until width) {
                val v = srcY.get(sRow + x).toInt() and 0xFF
                rowOut[x] = (((v - 128) * contrast) + 128.0).roundToInt().coerceIn(0, 255).toByte()
              }
              dstY.position(y * dstStrideY)
              dstY.put(rowOut, 0, width)
            }
            dstY.rewind()
            fillPlane(dstU, dstStrideU, cw, ch, 128.toByte(), scratch)
            fillPlane(dstV, dstStrideV, cw, ch, 128.toByte(), scratch)
          }

          VideoFilterType.SEPIA -> {
            copyPlane(srcY, srcStrideY, dstY, dstStrideY, width, height, scratch)
            val uVal = (128.0 - 22.0 * intensity).roundToInt().coerceIn(0, 255).toByte()
            val vVal = (128.0 + 22.0 * intensity).roundToInt().coerceIn(0, 255).toByte()
            fillPlane(dstU, dstStrideU, cw, ch, uVal, scratch)
            fillPlane(dstV, dstStrideV, cw, ch, vVal, scratch)
          }

          VideoFilterType.INVERT -> {
            val rowOut = scratch.obtainRowBuf(width)
            for (y in 0 until height) {
              val sRow = y * srcStrideY
              for (x in 0 until width) {
                val v = srcY.get(sRow + x).toInt() and 0xFF
                rowOut[x] = (255 - v).toByte()
              }
              dstY.position(y * dstStrideY)
              dstY.put(rowOut, 0, width)
            }
            dstY.rewind()
            for (y in 0 until ch) {
              val sRowU = y * srcStrideU
              val dRowU = y * dstStrideU
              val sRowV = y * srcStrideV
              val dRowV = y * dstStrideV
              for (x in 0 until cw) {
                val u = srcU.get(sRowU + x).toInt() and 0xFF
                val v = srcV.get(sRowV + x).toInt() and 0xFF
                dstU.put(dRowU + x, (255 - u).toByte())
                dstV.put(dRowV + x, (255 - v).toByte())
              }
            }
          }

          VideoFilterType.VIVID -> {
            val contrast = 1.0 + intensity * 0.25
            val sat = 1.0 + intensity * 0.9
            val rowOut = scratch.obtainRowBuf(width)
            for (y in 0 until height) {
              val sRow = y * srcStrideY
              for (x in 0 until width) {
                val v = srcY.get(sRow + x).toInt() and 0xFF
                rowOut[x] = (((v - 128) * contrast) + 128.0).roundToInt().coerceIn(0, 255).toByte()
              }
              dstY.position(y * dstStrideY)
              dstY.put(rowOut, 0, width)
            }
            dstY.rewind()
            for (y in 0 until ch) {
              val sRowU = y * srcStrideU
              val dRowU = y * dstStrideU
              val sRowV = y * srcStrideV
              val dRowV = y * dstStrideV
              for (x in 0 until cw) {
                val u = srcU.get(sRowU + x).toInt() and 0xFF
                val v = srcV.get(sRowV + x).toInt() and 0xFF
                val outU = (((u - 128) * sat) + 128.0).roundToInt().coerceIn(0, 255)
                val outV = (((v - 128) * sat) + 128.0).roundToInt().coerceIn(0, 255)
                dstU.put(dRowU + x, outU.toByte())
                dstV.put(dRowV + x, outV.toByte())
              }
            }
          }

          VideoFilterType.PIXELATE -> {
            val block = max(6, (intensity * 24.0).roundToInt())
            val cBlock = max(3, block / 2)
            pixelatePlane(srcY, srcStrideY, dstY, dstStrideY, width, height, block)
            pixelatePlane(srcU, srcStrideU, dstU, dstStrideU, cw, ch, cBlock)
            pixelatePlane(srcV, srcStrideV, dstV, dstStrideV, cw, ch, cBlock)
          }

          VideoFilterType.BLUR -> {
            val radius = max(3, (intensity * 14.0).roundToInt())
            val cRadius = max(2, radius / 2)
            boxBlurPlane(srcY, srcStrideY, dstY, dstStrideY, width, height, radius, scratch)
            boxBlurPlane(srcU, srcStrideU, dstU, dstStrideU, cw, ch, cRadius, scratch)
            boxBlurPlane(srcV, srcStrideV, dstV, dstStrideV, cw, ch, cRadius, scratch)
          }
        }

        val result = NitroVideoProcessResult.Transformed(
          NitroVideoFrame(VideoFrame(dst, frame.rotation, frame.timestampNs))
        )
        dstBuffer = null
        return result
      } catch (_: Throwable) {
        dstBuffer?.release()
        return NitroVideoProcessResult.Drop
      } finally {
        srcI420.release()
      }
    }

    private fun copyPlane(
      src: ByteBuffer,
      srcStride: Int,
      dst: ByteBuffer,
      dstStride: Int,
      width: Int,
      height: Int,
      scratch: CpuScratchBuffers
    ) {
      val rowBuf = scratch.obtainRowBuf(width)
      for (y in 0 until height) {
        src.position(y * srcStride)
        src.get(rowBuf, 0, width)
        dst.position(y * dstStride)
        dst.put(rowBuf, 0, width)
      }
      src.rewind()
      dst.rewind()
    }

    private fun fillPlane(
      dst: ByteBuffer,
      dstStride: Int,
      width: Int,
      height: Int,
      value: Byte,
      scratch: CpuScratchBuffers
    ) {
      val row = scratch.obtainRowBuf(width)
      row.fill(value, 0, width)
      for (y in 0 until height) {
        dst.position(y * dstStride)
        dst.put(row, 0, width)
      }
      dst.rewind()
    }

    private fun pixelatePlane(
      src: ByteBuffer,
      srcStride: Int,
      dst: ByteBuffer,
      dstStride: Int,
      width: Int,
      height: Int,
      block: Int
    ) {
      var by = 0
      while (by < height) {
        val sampleY = min(by + block / 2, height - 1)
        val endY = min(by + block, height)
        var bx = 0
        while (bx < width) {
          val sampleX = min(bx + block / 2, width - 1)
          val endX = min(bx + block, width)
          val sample = src.get(sampleY * srcStride + sampleX)
          for (y in by until endY) {
            val dRow = y * dstStride
            for (x in bx until endX) {
              dst.put(dRow + x, sample)
            }
          }
          bx += block
        }
        by += block
      }
    }

    private fun boxBlurPlane(
      src: ByteBuffer,
      srcStride: Int,
      dst: ByteBuffer,
      dstStride: Int,
      width: Int,
      height: Int,
      radius: Int,
      scratch: CpuScratchBuffers
    ) {
      val tmp = scratch.obtainBlurTmp(width * height)
      val window = radius * 2 + 1

      // Horizontal pass
      for (y in 0 until height) {
        val sRow = y * srcStride
        val tRow = y * width
        var sum = 0
        for (k in -radius..radius) {
          val x = k.coerceIn(0, width - 1)
          sum += src.get(sRow + x).toInt() and 0xFF
        }
        for (x in 0 until width) {
          tmp[tRow + x] = (sum / window).toByte()
          val outX = (x - radius).coerceIn(0, width - 1)
          val inX = (x + radius + 1).coerceIn(0, width - 1)
          sum += (src.get(sRow + inX).toInt() and 0xFF) - (src.get(sRow + outX).toInt() and 0xFF)
        }
      }

      // Vertical pass (row-major iteration for L1/L2 cache locality)
      val colSums = scratch.obtainColSums(width)
      for (x in 0 until width) {
        var sum = 0
        for (k in -radius..radius) {
          val y = k.coerceIn(0, height - 1)
          sum += tmp[y * width + x].toInt() and 0xFF
        }
        colSums[x] = sum
      }

      val rowOut = scratch.obtainRowBuf(width)
      for (y in 0 until height) {
        val outRow = (y - radius).coerceIn(0, height - 1) * width
        val inRow = (y + radius + 1).coerceIn(0, height - 1) * width
        for (x in 0 until width) {
          val sum = colSums[x]
          rowOut[x] = (sum / window).toByte()
          colSums[x] = sum + (tmp[inRow + x].toInt() and 0xFF) - (tmp[outRow + x].toInt() and 0xFF)
        }
        dst.position(y * dstStride)
        dst.put(rowOut, 0, width)
      }
      dst.rewind()
    }
  }
}
