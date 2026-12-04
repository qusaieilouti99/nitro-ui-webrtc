package com.margelo.nitro.webrtcprocessors

import androidx.annotation.Keep
import com.facebook.proguard.annotations.DoNotStrip
import com.margelo.nitro.webrtc.WebRTCEngine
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
  companion object : HybridVideoProcessorSpec.Companion {
    private val activeFilters = ConcurrentHashMap<String, VideoFilterType>()
    private val glRenderer = ThreadLocal.withInitial { GlVideoFilterRenderer() }

    override fun setFilter(trackId: String, filter: VideoFilterType, intensity: Double?) {
      if (filter == VideoFilterType.NONE) {
        activeFilters.remove(trackId)
        WebRTCEngine.setFrameProcessor(trackId, null)
        return
      }
      activeFilters[trackId] = filter
      val clamped = (intensity ?: 0.85).coerceIn(0.0, 1.0)
      WebRTCEngine.setFrameProcessor(trackId) { frame ->
        applyFilter(filter, clamped, frame)
      }
    }

    override fun clearFilter(trackId: String) {
      activeFilters.remove(trackId)
      WebRTCEngine.setFrameProcessor(trackId, null)
    }

    override fun getActiveFilter(trackId: String): VideoFilterType {
      return activeFilters[trackId] ?: VideoFilterType.NONE
    }

    private fun applyFilter(
      filter: VideoFilterType,
      intensity: Double,
      frame: VideoFrame
    ): VideoFrame {
      // Fast zero-CPU-copy OpenGL ES 2.0 GPU shader path for hardware camera TextureBuffers.
      val buffer = frame.buffer
      if (buffer is TextureBufferImpl) {
        val gpuFrame = try {
          glRenderer.get()?.processTextureFrame(frame, buffer, filter, intensity)
        } catch (_: Throwable) {
          null
        }
        if (gpuFrame != null) {
          return gpuFrame
        }
      }

      // Software fallback for non-texture I420 frames.
      val srcI420 = frame.buffer.toI420() ?: return frame
      try {
        val width = srcI420.width
        val height = srcI420.height
        val dst = JavaI420Buffer.allocate(width, height)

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
            copyPlane(srcY, srcStrideY, dstY, dstStrideY, width, height)
            copyPlane(srcU, srcStrideU, dstU, dstStrideU, cw, ch)
            copyPlane(srcV, srcStrideV, dstV, dstStrideV, cw, ch)
          }

          VideoFilterType.NOIR -> {
            // Boost contrast on Y and zero chroma (128) for dramatic noir B&W.
            val contrast = 1.0 + intensity * 0.45
            for (y in 0 until height) {
              val sRow = y * srcStrideY
              val dRow = y * dstStrideY
              for (x in 0 until width) {
                val v = srcY.get(sRow + x).toInt() and 0xFF
                val out = (((v - 128) * contrast) + 128.0).roundToInt().coerceIn(0, 255)
                dstY.put(dRow + x, out.toByte())
              }
            }
            fillPlane(dstU, dstStrideU, cw, ch, 128.toByte())
            fillPlane(dstV, dstStrideV, cw, ch, 128.toByte())
          }

          VideoFilterType.SEPIA -> {
            copyPlane(srcY, srcStrideY, dstY, dstStrideY, width, height)
            // Warm sepia chroma target: U ~ 106, V ~ 148
            val uVal = (128.0 - 22.0 * intensity).roundToInt().coerceIn(0, 255).toByte()
            val vVal = (128.0 + 22.0 * intensity).roundToInt().coerceIn(0, 255).toByte()
            fillPlane(dstU, dstStrideU, cw, ch, uVal)
            fillPlane(dstV, dstStrideV, cw, ch, vVal)
          }

          VideoFilterType.INVERT -> {
            for (y in 0 until height) {
              val sRow = y * srcStrideY
              val dRow = y * dstStrideY
              for (x in 0 until width) {
                val v = srcY.get(sRow + x).toInt() and 0xFF
                dstY.put(dRow + x, (255 - v).toByte())
              }
            }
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
            for (y in 0 until height) {
              val sRow = y * srcStrideY
              val dRow = y * dstStrideY
              for (x in 0 until width) {
                val v = srcY.get(sRow + x).toInt() and 0xFF
                val out = (((v - 128) * contrast) + 128.0).roundToInt().coerceIn(0, 255)
                dstY.put(dRow + x, out.toByte())
              }
            }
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
            // Fast separable box blur in O(W*H) using running sums for real-time 30fps performance.
            val radius = max(3, (intensity * 14.0).roundToInt())
            val cRadius = max(2, radius / 2)
            boxBlurPlane(srcY, srcStrideY, dstY, dstStrideY, width, height, radius)
            boxBlurPlane(srcU, srcStrideU, dstU, dstStrideU, cw, ch, cRadius)
            boxBlurPlane(srcV, srcStrideV, dstV, dstStrideV, cw, ch, cRadius)
          }
        }

        return VideoFrame(dst, frame.rotation, frame.timestampNs)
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
      height: Int
    ) {
      val rowBuf = ByteArray(width)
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
      value: Byte
    ) {
      val row = ByteArray(width) { value }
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
      radius: Int
    ) {
      val tmp = ByteArray(width * height)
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

      // Vertical pass
      for (x in 0 until width) {
        var sum = 0
        for (k in -radius..radius) {
          val y = k.coerceIn(0, height - 1)
          sum += tmp[y * width + x].toInt() and 0xFF
        }
        for (y in 0 until height) {
          dst.put(y * dstStride + x, (sum / window).toByte())
          val outY = (y - radius).coerceIn(0, height - 1)
          val inY = (y + radius + 1).coerceIn(0, height - 1)
          sum += (tmp[inY * width + x].toInt() and 0xFF) - (tmp[outY * width + x].toInt() and 0xFF)
        }
      }
    }
  }
}
