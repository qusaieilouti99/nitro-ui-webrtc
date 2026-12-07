package com.margelo.nitro.webrtcprocessors

import android.graphics.Bitmap
import android.os.Handler
import android.os.Looper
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
import java.util.concurrent.atomic.AtomicBoolean
import kotlin.math.abs
import kotlin.math.max
import kotlin.math.min
import kotlin.math.pow
import kotlin.math.roundToInt

@DoNotStrip
@Keep
class HybridVideoProcessor : HybridVideoProcessorSpec() {
  private class CpuScratchBuffers {
    private var rowBuf = ByteArray(0)
    private var blurTmp = ByteArray(0)
    private var colSums = IntArray(0)
    private var bgYBytes = ByteArray(0)
    private var bgUBytes = ByteArray(0)
    private var bgVBytes = ByteArray(0)
    private var downscalePixels = IntArray(0)
    private var downscaleBitmap: Bitmap? = null
    private var downscaleW = 0
    private var downscaleH = 0

    fun obtainRowBuf(size: Int): ByteArray {
      if (rowBuf.size < size) rowBuf = ByteArray(size)
      return rowBuf
    }

    fun obtainBlurTmp(size: Int): ByteArray {
      if (blurTmp.size < size) blurTmp = ByteArray(size)
      return blurTmp
    }

    fun obtainColSums(size: Int): IntArray {
      if (colSums.size < size) colSums = IntArray(size)
      return colSums
    }

    fun obtainBgY(size: Int): ByteArray {
      if (bgYBytes.size < size) bgYBytes = ByteArray(size)
      return bgYBytes
    }

    fun obtainBgU(size: Int): ByteArray {
      if (bgUBytes.size < size) bgUBytes = ByteArray(size)
      return bgUBytes
    }

    fun obtainBgV(size: Int): ByteArray {
      if (bgVBytes.size < size) bgVBytes = ByteArray(size)
      return bgVBytes
    }

    fun obtainDownscalePixels(size: Int): IntArray {
      if (downscalePixels.size < size) downscalePixels = IntArray(size)
      return downscalePixels
    }

    fun obtainDownscaleBitmap(width: Int, height: Int): Bitmap {
      val current = downscaleBitmap
      if (current != null && !current.isRecycled && downscaleW == width && downscaleH == height) {
        return current
      }
      val created = Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888)
      downscaleBitmap = created
      downscaleW = width
      downscaleH = height
      return created
    }
  }

  private class CachedBackgroundBitmap(
    val sourcePath: String,
    val bitmap: Bitmap,
  ) {
    @Volatile private var cachedPixels: IntArray? = null

    fun getPixelsOnce(): IntArray {
      cachedPixels?.let { return it }
      synchronized(this) {
        cachedPixels?.let { return it }
        val w = bitmap.width
        val h = bitmap.height
        val pixels = IntArray(w * h)
        bitmap.getPixels(pixels, 0, w, 0, 0, w, h)
        cachedPixels = pixels
        return pixels
      }
    }
  }

  companion object : HybridVideoProcessorSpec.Companion {
    private const val BUILTIN_PROCESSOR_ID = "com.nitroui.processors.builtin"
    private val configLock = Any()
    private val stateLock = Any()
    private val activeConfigs = ConcurrentHashMap<String, NormalizedProcessorConfig>()
    private val activeProcessors = ConcurrentHashMap<String, BuiltinVideoPipelineProcessor>()
    private val trackTelemetry = ConcurrentHashMap<String, VideoProcessorTelemetry>()

    // Tracked per-track, per-SurfaceTextureHelper GL handler so every renderer is released
    // on its owning EGL thread when clearConfig(trackId), onDetach(trackId), or dead-handler
    // pruning occurs (preventing VRAM accumulation across sessions under '*').
    private val trackRenderers =
      ConcurrentHashMap<String, ConcurrentHashMap<Handler, GlVideoFilterRenderer>>()

    private val cpuScratch = ThreadLocal.withInitial { CpuScratchBuffers() }

    private class BuiltinVideoPipelineProcessor(
      private val trackId: String,
      val config: NormalizedProcessorConfig,
      private val telemetry: VideoProcessorTelemetry,
      val segmenter: SelfiePersonSegmenter?,
      val cachedBackground: CachedBackgroundBitmap?,
    ) : NitroVideoFrameProcessor {
      private val cpuLumaLock = Any()
      private var cpuEmaLuma: Double = -1.0
      private val ownsSegmenter = AtomicBoolean(true)
      val detached = AtomicBoolean(false)

      fun relinquishSegmenterOwnership() {
        ownsSegmenter.set(false)
      }

      override fun process(frame: NitroVideoFrame): NitroVideoProcessResult {
        val startNs = System.nanoTime()
        val result = applyPipeline(
          trackId = trackId,
          processor = this,
          config = config,
          segmenter = segmenter,
          cachedBackground = cachedBackground,
          frame = frame,
          cpuLumaUpdater = { measured -> updateCpuAutoLowLight(measured) },
          onProcessed = { segMs, luma, boost ->
            val totalMs = (System.nanoTime() - startNs).toDouble() / 1_000_000.0
            telemetry.recordProcessed(totalMs, segMs, luma, boost)
          },
        )
        if (result is NitroVideoProcessResult.Drop) {
          telemetry.recordDropped()
        }
        return result
      }

      override fun onDetach(trackId: String) {
        detached.set(true)
        if (ownsSegmenter.compareAndSet(true, false)) {
          segmenter?.close()
        }
        handleDetach(trackId, this)
      }

      private fun updateCpuAutoLowLight(sample: Double): Pair<Double, Double> {
        val lighting = config.lighting ?: return Pair(0.0, 0.0)
        if (!lighting.autoLowLight) return Pair(0.0, 0.0)
        val ema = synchronized(cpuLumaLock) {
          cpuEmaLuma = if (cpuEmaLuma < 0.0) sample else (cpuEmaLuma * 0.92 + sample * 0.08)
          cpuEmaLuma
        }
        val target = 0.44
        val deficit = max(0.0, (target - ema) / target)
        val boost = min(1.0, deficit) * lighting.lowLightStrength
        return Pair(ema, boost)
      }
    }

    override fun setConfig(trackId: String, config: VideoProcessorConfig) {
      val trimmed = trackId.trim()
      if (trimmed.isEmpty()) {
        throw IllegalArgumentException("VideoProcessor requires a non-empty trackId (or \"*\").")
      }
      val normalized = NormalizedProcessorConfig.normalize(config)
      synchronized(configLock) {
        applyNormalizedConfigLocked(trimmed, normalized)
      }
    }

    override fun getConfig(trackId: String): VideoProcessorConfig {
      val key = trackId.trim()
      return (activeConfigs[key] ?: NormalizedProcessorConfig.EMPTY).toPublicConfig()
    }

    override fun clearConfig(trackId: String) {
      val key = trackId.trim()
      synchronized(configLock) {
        NitroWebRTCSPI.removeVideoProcessor(key, BUILTIN_PROCESSOR_ID)
        synchronized(stateLock) {
          activeProcessors.remove(key)?.detached?.set(true)
          activeConfigs.remove(key)
        }
        releaseTrackRenderers(key)
      }
    }

    override fun getCapabilities(): VideoProcessorCapabilities {
      return VideoProcessorCapabilities(
        supportsGpuPipeline = true,
        supportsPersonSegmentation = true,
        supportsVirtualBackground = true,
        supportsLowLightEnhancement = true,
        supportsBeauty = true,
        segmentationBackend = SegmentationBackend.MLKIT_SELFIE,
      )
    }

    override fun getStats(trackId: String): VideoProcessorStats {
      val key = trackId.trim()
      return trackTelemetry[key]?.snapshot() ?: VideoProcessorStats(
        processedFrames = 0.0,
        droppedFrames = 0.0,
        averageProcessTimeMs = 0.0,
        averageSegmentationTimeMs = 0.0,
        detectedLuma = 0.0,
        appliedLowLightBoost = 0.0,
      )
    }

    override fun resetStats(trackId: String) {
      val key = trackId.trim()
      trackTelemetry[key]?.reset()
    }

    override fun setFilter(trackId: String, filter: VideoFilterType, intensity: Double?) {
      val trimmed = trackId.trim()
      if (trimmed.isEmpty()) {
        throw IllegalArgumentException("VideoProcessor requires a non-empty trackId (or \"*\").")
      }
      synchronized(configLock) {
        val current = activeConfigs[trimmed] ?: NormalizedProcessorConfig.EMPTY
        val updated = current.withFilter(filter, intensity)
        applyNormalizedConfigLocked(trimmed, updated)
      }
    }

    override fun clearFilter(trackId: String) {
      val key = trackId.trim()
      synchronized(configLock) {
        val current = activeConfigs[key] ?: NormalizedProcessorConfig.EMPTY
        val updated = current.withFilter(VideoFilterType.NONE, null)
        applyNormalizedConfigLocked(key, updated)
      }
    }

    override fun getActiveFilter(trackId: String): VideoFilterType {
      val key = trackId.trim()
      return activeConfigs[key]?.filter ?: VideoFilterType.NONE
    }

    private fun applyNormalizedConfigLocked(trackId: String, normalized: NormalizedProcessorConfig) {
      if (!normalized.isActive) {
        NitroWebRTCSPI.removeVideoProcessor(trackId, BUILTIN_PROCESSOR_ID)
        synchronized(stateLock) {
          activeProcessors.remove(trackId)?.detached?.set(true)
          activeConfigs.remove(trackId)
        }
        releaseTrackRenderers(trackId)
        return
      }

      val prevProcessor = synchronized(stateLock) { activeProcessors[trackId] }

      // Reuse decoded virtual background when `imagePath` is unchanged so stage/slider tweaks never
      // re-read disk; otherwise eagerly decode & cap to 1920px before mutating state.
      var cachedBg: CachedBackgroundBitmap? = null
      val bgCfg = normalized.background
      if (bgCfg != null && bgCfg.mode == BackgroundMode.IMAGE) {
        val rawPath = bgCfg.imagePath
          ?: throw IllegalArgumentException("Background mode 'image' requires a local imagePath.")
        val existingBg = prevProcessor?.cachedBackground
        cachedBg = if (existingBg != null && existingBg.sourcePath == rawPath && !existingBg.bitmap.isRecycled) {
          existingBg
        } else {
          val file = bgCfg.resolvedFile
            ?: throw IllegalArgumentException("Background mode 'image' requires a local imagePath.")
          CachedBackgroundBitmap(rawPath, decodeVirtualBackgroundBitmap(file, rawPath))
        }
      }

      // Reuse existing SelfiePersonSegmenter when background remains enabled to keep ML Kit warm
      // and avoid frame drops during live adjustments.
      val segmenter: SelfiePersonSegmenter?
      var transferredSegmenter = false
      if (bgCfg != null) {
        val existingSeg = prevProcessor?.segmenter
        if (existingSeg != null) {
          segmenter = existingSeg
          transferredSegmenter = true
        } else {
          segmenter = SelfiePersonSegmenter().also { it.warmUpAsync() }
        }
      } else {
        segmenter = null
      }

      if (transferredSegmenter) {
        prevProcessor?.relinquishSegmenterOwnership()
      }

      val telemetry = trackTelemetry.computeIfAbsent(trackId) { VideoProcessorTelemetry() }
      val processor = BuiltinVideoPipelineProcessor(
        trackId = trackId,
        config = normalized,
        telemetry = telemetry,
        segmenter = segmenter,
        cachedBackground = cachedBg,
      )

      synchronized(stateLock) {
        activeConfigs[trackId] = normalized
        activeProcessors[trackId] = processor
      }

      val stage = if (bgCfg != null) {
        NitroVideoProcessorStage.SEGMENTATION
      } else {
        NitroVideoProcessorStage.EFFECTS
      }
      NitroWebRTCSPI.addVideoProcessor(
        trackId = trackId,
        id = BUILTIN_PROCESSOR_ID,
        stage = stage,
        processor = processor,
      )
    }

    private fun handleDetach(trackId: String, processor: BuiltinVideoPipelineProcessor) {
      val shouldRelease = synchronized(stateLock) {
        if (activeProcessors[trackId] !== processor) {
          false
        } else {
          activeProcessors.remove(trackId)
          activeConfigs.remove(trackId)
          true
        }
      }
      if (shouldRelease) {
        releaseTrackRenderers(trackId)
      }
    }

    private fun releaseTrackRenderers(trackId: String) {
      val renderersForTrack = synchronized(stateLock) { trackRenderers.remove(trackId) } ?: return
      for ((_, renderer) in renderersForTrack) {
        try {
          renderer.release()
        } catch (_: Throwable) {
        }
      }
      renderersForTrack.clear()
    }

    /**
     * Returns or creates the GL renderer bound to `(trackId, handler)` only while `processor` is
     * still the active processor for `trackId`, and prunes any dead `SurfaceTextureHelper`
     * renderers (preventing VRAM leaks across capture sessions when using `'*'`).
     */
    private fun obtainGlRenderer(
      trackId: String,
      processor: BuiltinVideoPipelineProcessor,
      handler: Handler,
    ): GlVideoFilterRenderer? {
      val staleRenderers = ArrayList<GlVideoFilterRenderer>()
      val renderer = synchronized(stateLock) {
        if (processor.detached.get() || activeProcessors[trackId] !== processor) {
          return null
        }
        val perHandler = trackRenderers.computeIfAbsent(trackId) { ConcurrentHashMap() }
        val iterator = perHandler.entries.iterator()
        while (iterator.hasNext()) {
          val entry = iterator.next()
          if (entry.key !== handler && !entry.key.looper.thread.isAlive) {
            staleRenderers.add(entry.value)
            iterator.remove()
          }
        }
        perHandler.computeIfAbsent(handler) { GlVideoFilterRenderer(handler) }
      }
      for (stale in staleRenderers) {
        try {
          stale.release()
        } catch (_: Throwable) {
        }
      }
      return renderer
    }

    private fun applyPipeline(
      trackId: String,
      processor: BuiltinVideoPipelineProcessor,
      config: NormalizedProcessorConfig,
      segmenter: SelfiePersonSegmenter?,
      cachedBackground: CachedBackgroundBitmap?,
      frame: NitroVideoFrame,
      cpuLumaUpdater: (Double) -> Pair<Double, Double>,
      onProcessed: (segMs: Double?, luma: Double?, boost: Double?) -> Unit,
    ): NitroVideoProcessResult {
      if (!config.isActive) {
        return NitroVideoProcessResult.PassThrough
      }

      // Fast multi-pass OpenGL ES 2.0/3.0 GPU shader path when executing on the texture's EGL thread.
      val buffer = frame.buffer
      if (buffer is TextureBufferImpl && Looper.myLooper() === buffer.toI420Handler.looper) {
        val outcome = try {
          val renderer = obtainGlRenderer(trackId, processor, buffer.toI420Handler) ?: return NitroVideoProcessResult.Drop
          renderer.processTextureFrame(
            frame = frame.nativeFrame,
            texBuffer = buffer,
            config = config,
            segmenter = segmenter,
            virtualBgBitmap = cachedBackground?.bitmap,
          )
        } catch (_: Throwable) {
          null
        }
        return if (outcome != null) {
          onProcessed(outcome.segmentationTimeMs, outcome.detectedLuma, outcome.appliedLowLightBoost)
          NitroVideoProcessResult.Transformed(NitroVideoFrame(outcome.frame))
        } else {
          // Fail closed so unfiltered/unblurred frames never leak through on GL/ML error.
          NitroVideoProcessResult.Drop
        }
      }

      // Software fallback for genuine CPU I420 frames or TextureBuffers pushed off their EGL thread.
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

        copyPlane(srcY, srcStrideY, dstY, dstStrideY, width, height, scratch)
        copyPlane(srcU, srcStrideU, dstU, dstStrideU, cw, ch, scratch)
        copyPlane(srcV, srcStrideV, dstV, dstStrideV, cw, ch, scratch)

        var detectedLuma: Double? = null
        var appliedBoost: Double? = null
        var lowLightBoost = 0.0

        val lighting = config.lighting
        if (lighting != null && lighting.autoLowLight) {
          val sample = sampleI420Luma(dstY, dstStrideY, width, height)
          val (ema, boost) = cpuLumaUpdater(sample)
          detectedLuma = ema
          appliedBoost = boost
          lowLightBoost = boost
        }

        // Software beauty + lighting pass on Y/U/V planes.
        val beauty = config.beauty
        if (beauty != null && beauty.smoothing > 0.001) {
          val radius = max(1, (beauty.smoothing * 2.0).roundToInt())
          boxBlurPlane(dstY, dstStrideY, dstY, dstStrideY, width, height, radius, scratch)
        }
        val extraBrighten = (beauty?.brighten ?: 0.0) * 0.15
        if (lighting != null || extraBrighten > 0.001) {
          applyCpuLighting(dstY, dstStrideY, dstU, dstStrideU, dstV, dstStrideV, width, height, lighting, lowLightBoost, extraBrighten, scratch)
        }

        // Background segmentation on CPU I420 fallback (blur, virtual image, or solid backdrop).
        var segMs: Double? = null
        val bg = config.background
        if (bg != null) {
          val seg = segmenter ?: return NitroVideoProcessResult.Drop
          val smallBmp = downscaleI420ToBitmap(dstY, dstStrideY, dstU, dstStrideU, dstV, dstStrideV, width, height, scratch)
          val maskSnapshot = seg.segment(smallBmp, frame.rotation) ?: return NitroVideoProcessResult.Drop
          segMs = maskSnapshot.elapsedMs

          applyCpuBackgroundComposite(
            dstY = dstY,
            dstStrideY = dstStrideY,
            dstU = dstU,
            dstStrideU = dstStrideU,
            dstV = dstV,
            dstStrideV = dstStrideV,
            width = width,
            height = height,
            rotation = normalizedRotationDegrees(frame.rotation),
            bg = bg,
            cachedBackground = cachedBackground,
            mask = maskSnapshot,
            scratch = scratch,
          )
        }

        if (config.filter != VideoFilterType.NONE) {
          applyCpuCreativeFilter(
            filter = config.filter,
            intensity = config.filterIntensity,
            yBuf = dstY,
            strideY = dstStrideY,
            uBuf = dstU,
            strideU = dstStrideU,
            vBuf = dstV,
            strideV = dstStrideV,
            width = width,
            height = height,
            scratch = scratch,
          )
        }

        onProcessed(segMs, detectedLuma, appliedBoost)
        val result = NitroVideoProcessResult.Transformed(
          NitroVideoFrame(VideoFrame(dst, frame.rotation, frame.timestampNs))
        )
        dstBuffer = null
        return result
      } catch (_: Throwable) {
        return NitroVideoProcessResult.Drop
      } finally {
        // Release dstBuffer on any early Drop return or exception so native I420 memory never leaks.
        dstBuffer?.release()
        srcI420.release()
      }
    }

    private fun sampleI420Luma(yBuf: ByteBuffer, strideY: Int, width: Int, height: Int): Double {
      val startX = (width * 0.15).toInt()
      val endX = (width * 0.85).toInt()
      val startY = (height * 0.15).toInt()
      val endY = (height * 0.85).toInt()
      val stepX = max(1, (endX - startX) / 16)
      val stepY = max(1, (endY - startY) / 16)
      var sum = 0.0
      var count = 0
      var y = startY
      while (y < endY) {
        val row = y * strideY
        var x = startX
        while (x < endX) {
          sum += (yBuf.get(row + x).toInt() and 0xFF) / 255.0
          count++
          x += stepX
        }
        y += stepY
      }
      return if (count > 0) sum / count else 0.5
    }

    private fun applyCpuLighting(
      yBuf: ByteBuffer,
      strideY: Int,
      uBuf: ByteBuffer,
      strideU: Int,
      vBuf: ByteBuffer,
      strideV: Int,
      width: Int,
      height: Int,
      lighting: NormalizedLightingConfig?,
      lowLightBoost: Double,
      extraBrighten: Double,
      scratch: CpuScratchBuffers,
    ) {
      val exposureGain = 2.0.pow((lighting?.exposure ?: 0.0) * 1.35 + extraBrighten)
      val contrast = max(0.25, 1.0 + (lighting?.contrast ?: 0.0) * 0.5)
      val gamma = if (lowLightBoost > 0.005) 1.0 / (1.0 + lowLightBoost * 0.72) else 1.0

      val yLut = ByteArray(256)
      for (i in 0..255) {
        var n = i / 255.0
        if (lowLightBoost > 0.005) {
          val lifted = max(n, 0.0001).pow(gamma)
          val shadowW = (1.0 - ((n - 0.45) / 0.47).coerceIn(0.0, 1.0))
          n = n + (lifted - n) * (0.35 + 0.65 * shadowW)
        }
        n *= exposureGain
        n = (n - 0.5) * contrast + 0.5
        yLut[i] = (n * 255.0).roundToInt().coerceIn(0, 255).toByte()
      }

      val rowOut = scratch.obtainRowBuf(width)
      for (y in 0 until height) {
        val row = y * strideY
        for (x in 0 until width) {
          rowOut[x] = yLut[yBuf.get(row + x).toInt() and 0xFF]
        }
        yBuf.position(row)
        yBuf.put(rowOut, 0, width)
      }
      yBuf.rewind()

      val sat = max(0.0, 1.0 + (lighting?.saturation ?: 0.0) * 0.85)
      val warmth = lighting?.warmth ?: 0.0
      if (abs(sat - 1.0) > 0.005 || abs(warmth) > 0.005) {
        val cw = (width + 1) / 2
        val ch = (height + 1) / 2
        val uShift = -warmth * 12.0
        val vShift = warmth * 12.0
        for (y in 0 until ch) {
          val rU = y * strideU
          val rV = y * strideV
          for (x in 0 until cw) {
            val u = uBuf.get(rU + x).toInt() and 0xFF
            val v = vBuf.get(rV + x).toInt() and 0xFF
            uBuf.put(rU + x, (((u - 128) * sat) + 128.0 + uShift).roundToInt().coerceIn(0, 255).toByte())
            vBuf.put(rV + x, (((v - 128) * sat) + 128.0 + vShift).roundToInt().coerceIn(0, 255).toByte())
          }
        }
      }
    }

    private fun downscaleI420ToBitmap(
      yBuf: ByteBuffer,
      strideY: Int,
      uBuf: ByteBuffer,
      strideU: Int,
      vBuf: ByteBuffer,
      strideV: Int,
      width: Int,
      height: Int,
      scratch: CpuScratchBuffers,
    ): Bitmap {
      val scale = min(1.0, 256.0 / max(width, height).toDouble())
      val tw = max(32, (width * scale).roundToInt())
      val th = max(32, (height * scale).roundToInt())
      val pixels = scratch.obtainDownscalePixels(tw * th)
      for (dy in 0 until th) {
        val sy = min(height - 1, (dy * height) / th)
        val cy = sy / 2
        val rowY = sy * strideY
        val rowU = cy * strideU
        val rowV = cy * strideV
        for (dx in 0 until tw) {
          val sx = min(width - 1, (dx * width) / tw)
          val cx = sx / 2
          val yv = (yBuf.get(rowY + sx).toInt() and 0xFF)
          val uv = (uBuf.get(rowU + cx).toInt() and 0xFF) - 128
          val vv = (vBuf.get(rowV + cx).toInt() and 0xFF) - 128
          val r = (yv + 1.402 * vv).roundToInt().coerceIn(0, 255)
          val g = (yv - 0.344136 * uv - 0.714136 * vv).roundToInt().coerceIn(0, 255)
          val b = (yv + 1.772 * uv).roundToInt().coerceIn(0, 255)
          pixels[dy * tw + dx] = (0xFF shl 24) or (r shl 16) or (g shl 8) or b
        }
      }
      val bmp = scratch.obtainDownscaleBitmap(tw, th)
      bmp.setPixels(pixels, 0, tw, 0, 0, tw, th)
      return bmp
    }

    private fun applyCpuBackgroundComposite(
      dstY: ByteBuffer,
      dstStrideY: Int,
      dstU: ByteBuffer,
      dstStrideU: Int,
      dstV: ByteBuffer,
      dstStrideV: Int,
      width: Int,
      height: Int,
      rotation: Int,
      bg: NormalizedBackgroundConfig,
      cachedBackground: CachedBackgroundBitmap?,
      mask: MaskSnapshot,
      scratch: CpuScratchBuffers,
    ) {
      val cw = (width + 1) / 2
      val ch = (height + 1) / 2

      val bgYBytes = scratch.obtainBgY(width * height)
      val bgUBytes = scratch.obtainBgU(cw * ch)
      val bgVBytes = scratch.obtainBgV(cw * ch)

      if (bg.mode == BackgroundMode.BLUR) {
        val radius = max(4, (bg.blurIntensity * 14.0).roundToInt())
        val cRadius = max(2, radius / 2)
        val tmpY = ByteBuffer.wrap(bgYBytes, 0, width * height)
        val tmpU = ByteBuffer.wrap(bgUBytes, 0, cw * ch)
        val tmpV = ByteBuffer.wrap(bgVBytes, 0, cw * ch)
        boxBlurPlane(dstY, dstStrideY, tmpY, width, width, height, radius, scratch)
        boxBlurPlane(dstU, dstStrideU, tmpU, cw, cw, ch, cRadius, scratch)
        boxBlurPlane(dstV, dstStrideV, tmpV, cw, cw, ch, cRadius, scratch)
      } else if (bg.mode == BackgroundMode.IMAGE && cachedBackground != null && !cachedBackground.bitmap.isRecycled) {
        val bw = cachedBackground.bitmap.width
        val bh = cachedBackground.bitmap.height
        val bgPixels = cachedBackground.getPixelsOnce()

        val isQuarter = (rotation == 90 || rotation == 270)
        val displayW = (if (isQuarter) height else width).toFloat()
        val displayH = (if (isQuarter) width else height).toFloat()
        val displayAspect = displayW / max(1f, displayH)
        val bgAspect = bw.toFloat() / max(1f, bh.toFloat())
        val uvScaleX = if (bgAspect > displayAspect) displayAspect / bgAspect else 1f
        val uvScaleY = if (bgAspect > displayAspect) 1f else bgAspect / displayAspect
        val uvOffsetX = (1f - uvScaleX) * 0.5f
        val uvOffsetY = (1f - uvScaleY) * 0.5f

        val invW = 1f / max(1, width - 1).toFloat()
        val invH = 1f / max(1, height - 1).toFloat()
        for (y in 0 until height) {
          val ny = y * invH
          val rowOff = y * width
          for (x in 0 until width) {
            val nx = x * invW
            val ux: Float
            val uy: Float
            when (rotation) {
              90 -> { ux = 1f - ny; uy = nx }
              180 -> { ux = 1f - nx; uy = 1f - ny }
              270 -> { ux = ny; uy = 1f - nx }
              else -> { ux = nx; uy = ny }
            }
            val bx = ((ux * uvScaleX + uvOffsetX) * (bw - 1)).roundToInt().coerceIn(0, bw - 1)
            val by = ((uy * uvScaleY + uvOffsetY) * (bh - 1)).roundToInt().coerceIn(0, bh - 1)
            val argb = bgPixels[by * bw + bx]
            val r = (argb shr 16) and 0xFF
            val g = (argb shr 8) and 0xFF
            val b = argb and 0xFF
            bgYBytes[rowOff + x] = (0.299f * r + 0.587f * g + 0.114f * b).roundToInt().coerceIn(0, 255).toByte()
            if ((y and 1) == 0 && (x and 1) == 0) {
              val cIdx = (y / 2) * cw + (x / 2)
              bgUBytes[cIdx] = (-0.168736f * r - 0.331264f * g + 0.5f * b + 128f).roundToInt().coerceIn(0, 255).toByte()
              bgVBytes[cIdx] = (0.5f * r - 0.418688f * g - 0.081312f * b + 128f).roundToInt().coerceIn(0, 255).toByte()
            }
          }
        }
      } else {
        val c = bg.color
        val r = c.r * 255f
        val g = c.g * 255f
        val b = c.b * 255f
        val yVal = (0.299f * r + 0.587f * g + 0.114f * b).roundToInt().coerceIn(0, 255).toByte()
        val uVal = (-0.168736f * r - 0.331264f * g + 0.5f * b + 128f).roundToInt().coerceIn(0, 255).toByte()
        val vVal = (0.5f * r - 0.418688f * g - 0.081312f * b + 128f).roundToInt().coerceIn(0, 255).toByte()
        bgYBytes.fill(yVal, 0, width * height)
        bgUBytes.fill(uVal, 0, cw * ch)
        bgVBytes.fill(vVal, 0, cw * ch)
      }

      val mw = mask.width
      val mh = mask.height
      val mBytes = mask.bytes

      fun sampleMask(nx: Float, ny: Float): Int {
        val ux: Float
        val uy: Float
        when (rotation) {
          90 -> { ux = 1f - ny; uy = nx }
          180 -> { ux = 1f - nx; uy = 1f - ny }
          270 -> { ux = ny; uy = 1f - nx }
          else -> { ux = nx; uy = ny }
        }
        val mx = (ux * (mw - 1)).roundToInt().coerceIn(0, mw - 1)
        val my = (uy * (mh - 1)).roundToInt().coerceIn(0, mh - 1)
        return mBytes[my * mw + mx].toInt() and 0xFF
      }

      val rowOut = scratch.obtainRowBuf(width)
      val invW = 1f / max(1, width - 1).toFloat()
      val invH = 1f / max(1, height - 1).toFloat()
      for (y in 0 until height) {
        val ny = y * invH
        val sRow = y * dstStrideY
        val bRow = y * width
        for (x in 0 until width) {
          val a = sampleMask(x * invW, ny)
          val fg = dstY.get(sRow + x).toInt() and 0xFF
          val bv = bgYBytes[bRow + x].toInt() and 0xFF
          rowOut[x] = ((fg * a + bv * (255 - a) + 127) / 255).toByte()
        }
        dstY.position(sRow)
        dstY.put(rowOut, 0, width)
      }
      dstY.rewind()

      val invCw = 1f / max(1, cw - 1).toFloat()
      val invCh = 1f / max(1, ch - 1).toFloat()
      for (y in 0 until ch) {
        val ny = y * invCh
        val rU = y * dstStrideU
        val rV = y * dstStrideV
        val bRow = y * cw
        for (x in 0 until cw) {
          val a = sampleMask(x * invCw, ny)
          val fgU = dstU.get(rU + x).toInt() and 0xFF
          val bgU = bgUBytes[bRow + x].toInt() and 0xFF
          val fgV = dstV.get(rV + x).toInt() and 0xFF
          val bgV = bgVBytes[bRow + x].toInt() and 0xFF
          dstU.put(rU + x, ((fgU * a + bgU * (255 - a) + 127) / 255).toByte())
          dstV.put(rV + x, ((fgV * a + bgV * (255 - a) + 127) / 255).toByte())
        }
      }
    }

    private fun applyCpuCreativeFilter(
      filter: VideoFilterType,
      intensity: Double,
      yBuf: ByteBuffer,
      strideY: Int,
      uBuf: ByteBuffer,
      strideU: Int,
      vBuf: ByteBuffer,
      strideV: Int,
      width: Int,
      height: Int,
      scratch: CpuScratchBuffers,
    ) {
      val cw = (width + 1) / 2
      val ch = (height + 1) / 2
      when (filter) {
        VideoFilterType.NONE -> Unit
        VideoFilterType.NOIR -> {
          val contrast = 1.0 + intensity * 0.45
          val rowOut = scratch.obtainRowBuf(width)
          for (y in 0 until height) {
            val sRow = y * strideY
            for (x in 0 until width) {
              val v = yBuf.get(sRow + x).toInt() and 0xFF
              rowOut[x] = (((v - 128) * contrast) + 128.0).roundToInt().coerceIn(0, 255).toByte()
            }
            yBuf.position(sRow)
            yBuf.put(rowOut, 0, width)
          }
          yBuf.rewind()
          fillPlane(uBuf, strideU, cw, ch, 128.toByte(), scratch)
          fillPlane(vBuf, strideV, cw, ch, 128.toByte(), scratch)
        }
        VideoFilterType.SEPIA -> {
          val uVal = (128.0 - 22.0 * intensity).roundToInt().coerceIn(0, 255).toByte()
          val vVal = (128.0 + 22.0 * intensity).roundToInt().coerceIn(0, 255).toByte()
          fillPlane(uBuf, strideU, cw, ch, uVal, scratch)
          fillPlane(vBuf, strideV, cw, ch, vVal, scratch)
        }
        VideoFilterType.INVERT -> {
          val rowOut = scratch.obtainRowBuf(width)
          for (y in 0 until height) {
            val sRow = y * strideY
            for (x in 0 until width) {
              val v = yBuf.get(sRow + x).toInt() and 0xFF
              rowOut[x] = (255 - v).toByte()
            }
            yBuf.position(sRow)
            yBuf.put(rowOut, 0, width)
          }
          yBuf.rewind()
          for (y in 0 until ch) {
            val rU = y * strideU
            val rV = y * strideV
            for (x in 0 until cw) {
              uBuf.put(rU + x, (255 - (uBuf.get(rU + x).toInt() and 0xFF)).toByte())
              vBuf.put(rV + x, (255 - (vBuf.get(rV + x).toInt() and 0xFF)).toByte())
            }
          }
        }
        VideoFilterType.VIVID -> {
          val contrast = 1.0 + intensity * 0.25
          val sat = 1.0 + intensity * 0.9
          val rowOut = scratch.obtainRowBuf(width)
          for (y in 0 until height) {
            val sRow = y * strideY
            for (x in 0 until width) {
              val v = yBuf.get(sRow + x).toInt() and 0xFF
              rowOut[x] = (((v - 128) * contrast) + 128.0).roundToInt().coerceIn(0, 255).toByte()
            }
            yBuf.position(sRow)
            yBuf.put(rowOut, 0, width)
          }
          yBuf.rewind()
          for (y in 0 until ch) {
            val rU = y * strideU
            val rV = y * strideV
            for (x in 0 until cw) {
              val u = uBuf.get(rU + x).toInt() and 0xFF
              val v = vBuf.get(rV + x).toInt() and 0xFF
              uBuf.put(rU + x, (((u - 128) * sat) + 128.0).roundToInt().coerceIn(0, 255).toByte())
              vBuf.put(rV + x, (((v - 128) * sat) + 128.0).roundToInt().coerceIn(0, 255).toByte())
            }
          }
        }
        VideoFilterType.PIXELATE -> {
          val block = max(6, (intensity * 24.0).roundToInt())
          val cBlock = max(3, block / 2)
          pixelatePlaneInPlace(yBuf, strideY, width, height, block)
          pixelatePlaneInPlace(uBuf, strideU, cw, ch, cBlock)
          pixelatePlaneInPlace(vBuf, strideV, cw, ch, cBlock)
        }
        VideoFilterType.BLUR -> {
          val radius = max(3, (intensity * 14.0).roundToInt())
          val cRadius = max(2, radius / 2)
          boxBlurPlane(yBuf, strideY, yBuf, strideY, width, height, radius, scratch)
          boxBlurPlane(uBuf, strideU, uBuf, strideU, cw, ch, cRadius, scratch)
          boxBlurPlane(vBuf, strideV, vBuf, strideV, cw, ch, cRadius, scratch)
        }
      }
    }

    private fun copyPlane(
      src: ByteBuffer,
      srcStride: Int,
      dst: ByteBuffer,
      dstStride: Int,
      width: Int,
      height: Int,
      scratch: CpuScratchBuffers,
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
      scratch: CpuScratchBuffers,
    ) {
      val row = scratch.obtainRowBuf(width)
      row.fill(value, 0, width)
      for (y in 0 until height) {
        dst.position(y * dstStride)
        dst.put(row, 0, width)
      }
      dst.rewind()
    }

    private fun pixelatePlaneInPlace(
      buf: ByteBuffer,
      stride: Int,
      width: Int,
      height: Int,
      block: Int,
    ) {
      var by = 0
      while (by < height) {
        val sampleY = min(by + block / 2, height - 1)
        val endY = min(by + block, height)
        var bx = 0
        while (bx < width) {
          val sampleX = min(bx + block / 2, width - 1)
          val endX = min(bx + block, width)
          val sample = buf.get(sampleY * stride + sampleX)
          for (y in by until endY) {
            val dRow = y * stride
            for (x in bx until endX) {
              buf.put(dRow + x, sample)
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
      scratch: CpuScratchBuffers,
    ) {
      val tmp = scratch.obtainBlurTmp(width * height)
      val window = radius * 2 + 1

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
