package com.margelo.nitro.webrtcprocessors

import android.graphics.Bitmap
import android.graphics.Matrix
import android.opengl.GLES11Ext
import android.opengl.GLES20
import android.opengl.GLUtils
import android.os.Handler
import android.os.Looper
import com.margelo.nitro.webrtc.spi.NitroWebRTCSPI
import org.webrtc.EglBase
import org.webrtc.GlShader
import org.webrtc.GlTextureFrameBuffer
import org.webrtc.GlUtil
import org.webrtc.RendererCommon
import org.webrtc.TextureBufferImpl
import org.webrtc.VideoFrame
import java.nio.ByteBuffer
import java.nio.FloatBuffer
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt

internal data class GlProcessOutcome(
  val frame: VideoFrame,
  val segmentationTimeMs: Double?,
  val detectedLuma: Double?,
  val appliedLowLightBoost: Double?,
)

/**
 * Multi-pass hardware-accelerated OpenGL ES 2.0/3.0 video processor running directly on WebRTC's
 * `SurfaceTextureHelper` EGL thread:
 * - Pass 0 (optional): GPU downscale into a tiny <=256px FBO for ML Kit Selfie Segmentation and
 *   sparse auto low-light luma measurement (avoiding full-res readbacks).
 * - Pass 1 & 2 (optional): Half-resolution separable 9-tap Gaussian bokeh blur for portrait blur.
 * - Pass 3 (final): Single-pass composite (edge-preserving bilateral beauty + highlight-safe
 *   low-light/studio lighting + feathered person-mask background blur/image/color + creative look)
 *   into a 6-slot ref-tracked FBO pool synchronized via `GLES20.glFinish()`.
 */
internal class GlVideoFilterRenderer(
  private val glHandler: Handler,
) {
  private class FboSlot {
    val fbo = GlTextureFrameBuffer(GLES20.GL_RGBA)
    val inUse = AtomicBoolean(false)
  }

  private class DownscaleShader(val shader: GlShader) {
    val uTexMatrix: Int = shader.getUniformLocation("uTexMatrix")
    val uTex: Int = shader.getUniformLocation("uTex")
  }

  private class BlurPassShader(val shader: GlShader) {
    val uTexMatrix: Int = shader.getUniformLocation("uTexMatrix")
    val uTex: Int = shader.getUniformLocation("uTex")
    val uStep: Int = shader.getUniformLocation("uStep")
  }

  private class CompositeShader(val shader: GlShader) {
    val uTexMatrix: Int = shader.getUniformLocation("uTexMatrix")
    val uTexelSize: Int = shader.getUniformLocation("uTexelSize")
    val uTex: Int = shader.getUniformLocation("uTex")
    val uMaskTex: Int = shader.getUniformLocation("uMaskTex")
    val uBgTex: Int = shader.getUniformLocation("uBgTex")

    val uBgMode: Int = shader.getUniformLocation("uBgMode")
    val uRotationDeg: Int = shader.getUniformLocation("uRotationDeg")
    val uEdgeSoftness: Int = shader.getUniformLocation("uEdgeSoftness")
    val uBgColor: Int = shader.getUniformLocation("uBgColor")
    val uBgUvScale: Int = shader.getUniformLocation("uBgUvScale")
    val uBgUvOffset: Int = shader.getUniformLocation("uBgUvOffset")

    val uBeautySmoothing: Int = shader.getUniformLocation("uBeautySmoothing")
    val uBeautyBrighten: Int = shader.getUniformLocation("uBeautyBrighten")

    val uLowLightBoost: Int = shader.getUniformLocation("uLowLightBoost")
    val uExposure: Int = shader.getUniformLocation("uExposure")
    val uContrast: Int = shader.getUniformLocation("uContrast")
    val uWarmth: Int = shader.getUniformLocation("uWarmth")
    val uSaturation: Int = shader.getUniformLocation("uSaturation")

    val uFilterMode: Int = shader.getUniformLocation("uFilterMode")
    val uFilterIntensity: Int = shader.getUniformLocation("uFilterIntensity")
  }

  private val fboPool = Array(6) { FboSlot() }
  private var nextHint = 0
  private val inFlightCount = AtomicInteger(0)
  private val releaseRequested = AtomicBoolean(false)
  private val glResourcesReleased = AtomicBoolean(false)

  // Auxiliary FBOs for downscaled analysis and half-res separable bokeh blur (EGL thread only).
  private var smallFbo: GlTextureFrameBuffer? = null
  private var blurFboA: GlTextureFrameBuffer? = null
  private var blurFboB: GlTextureFrameBuffer? = null

  // Persistent GL textures for segmentation mask and virtual background image (EGL thread only).
  private var maskTexId: Int = 0
  private var maskTexWidth: Int = 0
  private var maskTexHeight: Int = 0
  private var maskUploadBuf: ByteBuffer? = null

  private var bgTexId: Int = 0
  private var uploadedBgBitmapRef: Bitmap? = null
  private var uploadedBgWidth: Int = 0
  private var uploadedBgHeight: Int = 0

  // Reusable small readback buffers for ML Kit input & luma sampling (EGL thread only).
  private var smallReadbackBuf: ByteBuffer? = null
  private var smallBitmap: Bitmap? = null
  private var smallW: Int = 0
  private var smallH: Int = 0

  // Smooth auto low-light EMA state (EGL thread only).
  private var lumaFrameCounter: Int = 0
  private var emaLuma: Double = -1.0

  // Compiled shaders (EGL thread only).
  private var downscaleOesShader: DownscaleShader? = null
  private var downscaleRgbShader: DownscaleShader? = null
  private var blurOesShader: BlurPassShader? = null
  private var blurRgbShader: BlurPassShader? = null
  private var compositeOesShader: CompositeShader? = null
  private var compositeRgbShader: CompositeShader? = null

  private val identityMatrix = Matrix()
  private val identityFloatMatrix = floatArrayOf(
    1f, 0f, 0f, 0f,
    0f, 1f, 0f, 0f,
    0f, 0f, 1f, 0f,
    0f, 0f, 0f, 1f,
  )

  private val fullRectVerts: FloatBuffer = GlUtil.createFloatBuffer(
    floatArrayOf(
      -1f, -1f,
      1f, -1f,
      -1f, 1f,
      1f, 1f,
    )
  )
  private val fullRectTex: FloatBuffer = GlUtil.createFloatBuffer(
    floatArrayOf(
      0f, 0f,
      1f, 0f,
      0f, 1f,
      1f, 1f,
    )
  )

  private fun acquireFreeSlot(): FboSlot? {
    for (i in fboPool.indices) {
      val idx = (nextHint + i) % fboPool.size
      val candidate = fboPool[idx]
      if (candidate.inUse.compareAndSet(false, true)) {
        nextHint = (idx + 1) % fboPool.size
        return candidate
      }
    }
    return null
  }

  fun processTextureFrame(
    frame: VideoFrame,
    texBuffer: TextureBufferImpl,
    config: NormalizedProcessorConfig,
    segmenter: SelfiePersonSegmenter?,
    virtualBgBitmap: Bitmap?,
  ): GlProcessOutcome? {
    if (releaseRequested.get()) return null
    val width = texBuffer.width
    val height = texBuffer.height
    if (width <= 0 || height <= 0) return null

    val isOes = texBuffer.type == VideoFrame.TextureBuffer.Type.OES
    val composite = ensureCompositeShader(isOes) ?: return null
    val normRot = normalizedRotationDegrees(frame.rotation)
    val texMatrix = RendererCommon.convertMatrixFromAndroidGraphicsMatrix(texBuffer.transformMatrix)
    val texTarget = if (isOes) GLES11Ext.GL_TEXTURE_EXTERNAL_OES else GLES20.GL_TEXTURE_2D

    val needsSegmentation = config.background != null
    val needsAutoLowLight = config.lighting?.autoLowLight == true
    val shouldSampleLumaNow = needsAutoLowLight && ((emaLuma < 0.0) || (lumaFrameCounter % 4 == 0))
    if (needsAutoLowLight) {
      lumaFrameCounter++
    }

    var segTimeMs: Double? = null
    var detectedLuma: Double? = null
    var appliedLowLightBoost: Double? = null
    var lowLightBoostFloat = 0f

    // Pass 0: Downscale into tiny <=256px FBO (Y-flipped for top-down Bitmap layout) when
    // segmentation or periodic low-light luma sampling is needed.
    if (needsSegmentation || shouldSampleLumaNow) {
      val bmp = renderDownscaledTopDownBitmap(
        texId = texBuffer.textureId,
        texTarget = texTarget,
        isOes = isOes,
        texMatrix = texMatrix,
        srcWidth = width,
        srcHeight = height,
      ) ?: return null

      if (shouldSampleLumaNow) {
        val sample = sampleLumaFromRgbaBuffer(smallReadbackBuf, smallW, smallH)
        if (sample != null) {
          emaLuma = if (emaLuma < 0.0) sample else (emaLuma * 0.92 + sample * 0.08)
        }
      }

      if (needsSegmentation) {
        val seg = segmenter ?: return null
        val maskSnapshot = seg.segment(bmp, normRot) ?: return null
        segTimeMs = maskSnapshot.elapsedMs
        uploadMaskTexture(maskSnapshot)
      }
    }

    if (needsAutoLowLight) {
      val currentLuma = if (emaLuma < 0.0) 0.5 else emaLuma
      val targetLuma = 0.44
      val deficit = max(0.0, (targetLuma - currentLuma) / targetLuma)
      val boost = min(1.0, deficit) * (config.lighting?.lowLightStrength ?: 0.65)
      detectedLuma = currentLuma
      appliedLowLightBoost = boost
      lowLightBoostFloat = boost.toFloat()
    }

    // Prepare background texture for blur or virtual background image modes.
    val bgConfig = config.background
    var bgModeInt = 0
    var activeBgTexId = 0
    var bgUvScaleX = 1f
    var bgUvScaleY = 1f
    var bgUvOffsetX = 0f
    var bgUvOffsetY = 0f

    if (bgConfig != null) {
      when (bgConfig.mode) {
        BackgroundMode.NONE -> bgModeInt = 0
        BackgroundMode.BLUR -> {
          val blurredTex = renderHalfResSeparableBlur(
            texId = texBuffer.textureId,
            texTarget = texTarget,
            isOes = isOes,
            texMatrix = texMatrix,
            srcWidth = width,
            srcHeight = height,
            blurIntensity = bgConfig.blurIntensity.toFloat(),
          ) ?: return null
          bgModeInt = 1
          activeBgTexId = blurredTex
        }
        BackgroundMode.IMAGE -> {
          val bgBmp = virtualBgBitmap ?: return null
          if (bgBmp.isRecycled) return null
          val uploadedTex = ensureVirtualBackgroundTexture(bgBmp)
          if (uploadedTex == 0) return null
          bgModeInt = 2
          activeBgTexId = uploadedTex

          val isQuarterTurn = (normRot == 90 || normRot == 270)
          val displayW = (if (isQuarterTurn) height else width).toFloat()
          val displayH = (if (isQuarterTurn) width else height).toFloat()
          val displayAspect = displayW / max(1f, displayH)
          val bgAspect = uploadedBgWidth.toFloat() / max(1f, uploadedBgHeight.toFloat())
          if (bgAspect > displayAspect) {
            bgUvScaleX = displayAspect / bgAspect
            bgUvScaleY = 1f
            bgUvOffsetX = (1f - bgUvScaleX) * 0.5f
            bgUvOffsetY = 0f
          } else {
            bgUvScaleX = 1f
            bgUvScaleY = bgAspect / displayAspect
            bgUvOffsetX = 0f
            bgUvOffsetY = (1f - bgUvScaleY) * 0.5f
          }
        }
        BackgroundMode.COLOR -> {
          bgModeInt = 3
        }
      }
    }

    val slot = acquireFreeSlot() ?: return null
    inFlightCount.incrementAndGet()
    if (releaseRequested.get()) {
      slot.inUse.set(false)
      if (inFlightCount.decrementAndGet() == 0) {
        scheduleGlRelease()
      }
      return null
    }

    var inputRetained = false
    try {
      val fbo = slot.fbo
      fbo.setSize(width, height)

      GLES20.glBindFramebuffer(GLES20.GL_FRAMEBUFFER, fbo.frameBufferId)
      GLES20.glViewport(0, 0, width, height)
      GLES20.glDisable(GLES20.GL_BLEND)
      GLES20.glDisable(GLES20.GL_SCISSOR_TEST)

      composite.shader.useProgram()
      GLES20.glUniformMatrix4fv(composite.uTexMatrix, 1, false, texMatrix, 0)
      GLES20.glUniform2f(composite.uTexelSize, 1f / width.toFloat(), 1f / height.toFloat())

      GLES20.glUniform1i(composite.uBgMode, bgModeInt)
      GLES20.glUniform1i(composite.uRotationDeg, normRot)
      GLES20.glUniform1f(composite.uEdgeSoftness, (bgConfig?.edgeSoftness ?: 0.35).toFloat())
      val color = bgConfig?.color ?: RgbColor.DEFAULT_STUDIO
      GLES20.glUniform3f(composite.uBgColor, color.r, color.g, color.b)
      GLES20.glUniform2f(composite.uBgUvScale, bgUvScaleX, bgUvScaleY)
      GLES20.glUniform2f(composite.uBgUvOffset, bgUvOffsetX, bgUvOffsetY)

      val beauty = config.beauty
      GLES20.glUniform1f(composite.uBeautySmoothing, (beauty?.smoothing ?: 0.0).toFloat())
      GLES20.glUniform1f(composite.uBeautyBrighten, (beauty?.brighten ?: 0.0).toFloat())

      val lighting = config.lighting
      GLES20.glUniform1f(composite.uLowLightBoost, lowLightBoostFloat)
      GLES20.glUniform1f(composite.uExposure, (lighting?.exposure ?: 0.0).toFloat())
      GLES20.glUniform1f(composite.uContrast, (lighting?.contrast ?: 0.0).toFloat())
      GLES20.glUniform1f(composite.uWarmth, (lighting?.warmth ?: 0.0).toFloat())
      GLES20.glUniform1f(composite.uSaturation, (lighting?.saturation ?: 0.0).toFloat())

      GLES20.glUniform1i(composite.uFilterMode, filterModeCode(config.filter))
      GLES20.glUniform1f(composite.uFilterIntensity, config.filterIntensity.toFloat())

      composite.shader.setVertexAttribArray("aPos", 2, fullRectVerts)
      composite.shader.setVertexAttribArray("aTex", 2, fullRectTex)

      GLES20.glActiveTexture(GLES20.GL_TEXTURE0)
      GLES20.glBindTexture(texTarget, texBuffer.textureId)
      GLES20.glUniform1i(composite.uTex, 0)

      GLES20.glActiveTexture(GLES20.GL_TEXTURE1)
      GLES20.glBindTexture(GLES20.GL_TEXTURE_2D, if (bgModeInt > 0) maskTexId else 0)
      GLES20.glUniform1i(composite.uMaskTex, 1)

      GLES20.glActiveTexture(GLES20.GL_TEXTURE2)
      GLES20.glBindTexture(GLES20.GL_TEXTURE_2D, if (bgModeInt == 1 || bgModeInt == 2) activeBgTexId else 0)
      GLES20.glUniform1i(composite.uBgTex, 2)

      GLES20.glDrawArrays(GLES20.GL_TRIANGLE_STRIP, 0, 4)

      GLES20.glActiveTexture(GLES20.GL_TEXTURE2)
      GLES20.glBindTexture(GLES20.GL_TEXTURE_2D, 0)
      GLES20.glActiveTexture(GLES20.GL_TEXTURE1)
      GLES20.glBindTexture(GLES20.GL_TEXTURE_2D, 0)
      GLES20.glActiveTexture(GLES20.GL_TEXTURE0)
      GLES20.glBindTexture(texTarget, 0)
      GLES20.glBindFramebuffer(GLES20.GL_FRAMEBUFFER, 0)

      // Ensure FBO writes are fully committed before handing fbo.textureId to shared consumer
      // EGL contexts (MediaCodec encoder / EglRenderer view).
      GLES20.glFinish()

      texBuffer.retain()
      inputRetained = true

      val releasedOnce = AtomicBoolean(false)
      val outBuffer = TextureBufferImpl(
        width,
        height,
        VideoFrame.TextureBuffer.Type.RGB,
        fbo.textureId,
        identityMatrix,
        texBuffer.toI420Handler,
        texBuffer.yuvConverter,
        Runnable {
          if (!releasedOnce.compareAndSet(false, true)) return@Runnable
          slot.inUse.set(false)
          val remaining = inFlightCount.decrementAndGet()
          if (remaining == 0 && releaseRequested.get()) {
            scheduleGlRelease(afterCleanup = { texBuffer.release() })
          } else {
            texBuffer.release()
          }
        }
      )
      return GlProcessOutcome(
        frame = VideoFrame(outBuffer, frame.rotation, frame.timestampNs),
        segmentationTimeMs = segTimeMs,
        detectedLuma = detectedLuma,
        appliedLowLightBoost = appliedLowLightBoost,
      )
    } catch (err: Throwable) {
      slot.inUse.set(false)
      val remaining = inFlightCount.decrementAndGet()
      val releaseInput: (() -> Unit)? = if (inputRetained) {
        { try { texBuffer.release() } catch (_: Throwable) {} }
      } else {
        null
      }
      if (remaining == 0 && releaseRequested.get()) {
        scheduleGlRelease(afterCleanup = releaseInput)
      } else {
        releaseInput?.invoke()
      }
      throw err
    }
  }

  private fun renderDownscaledTopDownBitmap(
    texId: Int,
    texTarget: Int,
    isOes: Boolean,
    texMatrix: FloatArray,
    srcWidth: Int,
    srcHeight: Int,
  ): Bitmap? {
    val shader = ensureDownscaleShader(isOes) ?: return null
    val maxSide = 256
    val scale = min(1.0, maxSide.toDouble() / max(srcWidth, srcHeight).toDouble())
    val targetW = max(32, ((srcWidth * scale).roundToInt() and 0x7FFFFFFE))
    val targetH = max(32, ((srcHeight * scale).roundToInt() and 0x7FFFFFFE))

    val fbo = smallFbo ?: GlTextureFrameBuffer(GLES20.GL_RGBA).also { smallFbo = it }
    fbo.setSize(targetW, targetH)

    GLES20.glBindFramebuffer(GLES20.GL_FRAMEBUFFER, fbo.frameBufferId)
    GLES20.glViewport(0, 0, targetW, targetH)
    GLES20.glDisable(GLES20.GL_BLEND)
    GLES20.glDisable(GLES20.GL_SCISSOR_TEST)

    shader.shader.useProgram()
    GLES20.glUniformMatrix4fv(shader.uTexMatrix, 1, false, texMatrix, 0)
    shader.shader.setVertexAttribArray("aPos", 2, fullRectVerts)
    shader.shader.setVertexAttribArray("aTex", 2, fullRectTex)
    GLES20.glActiveTexture(GLES20.GL_TEXTURE0)
    GLES20.glBindTexture(texTarget, texId)
    GLES20.glUniform1i(shader.uTex, 0)

    GLES20.glDrawArrays(GLES20.GL_TRIANGLE_STRIP, 0, 4)

    if (smallW != targetW || smallH != targetH || smallReadbackBuf == null || smallBitmap == null) {
      smallBitmap?.recycle()
      smallReadbackBuf = ByteBuffer.allocateDirect(targetW * targetH * 4)
      smallBitmap = Bitmap.createBitmap(targetW, targetH, Bitmap.Config.ARGB_8888)
      smallW = targetW
      smallH = targetH
    }
    val buf = smallReadbackBuf ?: return null
    val bmp = smallBitmap ?: return null
    buf.clear()
    GLES20.glReadPixels(0, 0, targetW, targetH, GLES20.GL_RGBA, GLES20.GL_UNSIGNED_BYTE, buf)

    GLES20.glBindTexture(texTarget, 0)
    GLES20.glBindFramebuffer(GLES20.GL_FRAMEBUFFER, 0)

    buf.rewind()
    bmp.copyPixelsFromBuffer(buf)
    buf.rewind()
    return bmp
  }

  private fun sampleLumaFromRgbaBuffer(buf: ByteBuffer?, w: Int, h: Int): Double? {
    if (buf == null || w < 16 || h < 16) return null
    val startX = (w * 0.15).toInt()
    val endX = (w * 0.85).toInt()
    val startY = (h * 0.15).toInt()
    val endY = (h * 0.85).toInt()
    val stepX = max(1, (endX - startX) / 16)
    val stepY = max(1, (endY - startY) / 16)

    var sum = 0.0
    var count = 0
    var y = startY
    while (y < endY) {
      val rowOffset = y * w * 4
      var x = startX
      while (x < endX) {
        val off = rowOffset + x * 4
        val r = buf.get(off).toInt() and 0xFF
        val g = buf.get(off + 1).toInt() and 0xFF
        val b = buf.get(off + 2).toInt() and 0xFF
        sum += (0.299 * r + 0.587 * g + 0.114 * b) / 255.0
        count++
        x += stepX
      }
      y += stepY
    }
    return if (count > 0) sum / count else null
  }

  private fun uploadMaskTexture(snapshot: MaskSnapshot) {
    val w = snapshot.width
    val h = snapshot.height
    if (maskTexId == 0) {
      val ids = IntArray(1)
      GLES20.glGenTextures(1, ids, 0)
      maskTexId = ids[0]
      GLES20.glBindTexture(GLES20.GL_TEXTURE_2D, maskTexId)
      GLES20.glTexParameteri(GLES20.GL_TEXTURE_2D, GLES20.GL_TEXTURE_MIN_FILTER, GLES20.GL_LINEAR)
      GLES20.glTexParameteri(GLES20.GL_TEXTURE_2D, GLES20.GL_TEXTURE_MAG_FILTER, GLES20.GL_LINEAR)
      GLES20.glTexParameteri(GLES20.GL_TEXTURE_2D, GLES20.GL_TEXTURE_WRAP_S, GLES20.GL_CLAMP_TO_EDGE)
      GLES20.glTexParameteri(GLES20.GL_TEXTURE_2D, GLES20.GL_TEXTURE_WRAP_T, GLES20.GL_CLAMP_TO_EDGE)
    } else {
      GLES20.glBindTexture(GLES20.GL_TEXTURE_2D, maskTexId)
    }

    var buf = maskUploadBuf
    if (buf == null || buf.capacity() < snapshot.bytes.size) {
      buf = ByteBuffer.allocateDirect(snapshot.bytes.size)
      maskUploadBuf = buf
    }
    buf.clear()
    buf.put(snapshot.bytes)
    buf.flip()

    GLES20.glPixelStorei(GLES20.GL_UNPACK_ALIGNMENT, 1)
    if (maskTexWidth != w || maskTexHeight != h) {
      GLES20.glTexImage2D(
        GLES20.GL_TEXTURE_2D,
        0,
        GLES20.GL_LUMINANCE,
        w,
        h,
        0,
        GLES20.GL_LUMINANCE,
        GLES20.GL_UNSIGNED_BYTE,
        buf,
      )
      maskTexWidth = w
      maskTexHeight = h
    } else {
      GLES20.glTexSubImage2D(
        GLES20.GL_TEXTURE_2D,
        0,
        0,
        0,
        w,
        h,
        GLES20.GL_LUMINANCE,
        GLES20.GL_UNSIGNED_BYTE,
        buf,
      )
    }
    GLES20.glBindTexture(GLES20.GL_TEXTURE_2D, 0)
  }

  private fun ensureVirtualBackgroundTexture(bitmap: Bitmap): Int {
    if (bgTexId != 0 && uploadedBgBitmapRef === bitmap) {
      return bgTexId
    }
    if (bgTexId == 0) {
      val ids = IntArray(1)
      GLES20.glGenTextures(1, ids, 0)
      bgTexId = ids[0]
    }
    GLES20.glBindTexture(GLES20.GL_TEXTURE_2D, bgTexId)
    GLES20.glTexParameteri(GLES20.GL_TEXTURE_2D, GLES20.GL_TEXTURE_MIN_FILTER, GLES20.GL_LINEAR)
    GLES20.glTexParameteri(GLES20.GL_TEXTURE_2D, GLES20.GL_TEXTURE_MAG_FILTER, GLES20.GL_LINEAR)
    GLES20.glTexParameteri(GLES20.GL_TEXTURE_2D, GLES20.GL_TEXTURE_WRAP_S, GLES20.GL_CLAMP_TO_EDGE)
    GLES20.glTexParameteri(GLES20.GL_TEXTURE_2D, GLES20.GL_TEXTURE_WRAP_T, GLES20.GL_CLAMP_TO_EDGE)
    GLUtils.texImage2D(GLES20.GL_TEXTURE_2D, 0, bitmap, 0)
    GLES20.glBindTexture(GLES20.GL_TEXTURE_2D, 0)
    uploadedBgBitmapRef = bitmap
    uploadedBgWidth = bitmap.width
    uploadedBgHeight = bitmap.height
    return bgTexId
  }

  private fun filterModeCode(filter: VideoFilterType): Int = when (filter) {
    VideoFilterType.NONE -> 0
    VideoFilterType.BLUR -> 1
    VideoFilterType.NOIR -> 2
    VideoFilterType.SEPIA -> 3
    VideoFilterType.PIXELATE -> 4
    VideoFilterType.VIVID -> 5
    VideoFilterType.INVERT -> 6
  }

  private fun renderHalfResSeparableBlur(
    texId: Int,
    texTarget: Int,
    isOes: Boolean,
    texMatrix: FloatArray,
    srcWidth: Int,
    srcHeight: Int,
    blurIntensity: Float,
  ): Int? {
    val pass1Shader = ensureBlurShader(isOes) ?: return null
    val pass2Shader = ensureBlurShader(false) ?: return null

    // Quarter-res for heavy blur (>0.55) or half-res for gentle blur gives lush bokeh at low GPU cost.
    val divisor = if (blurIntensity > 0.55f) 4 else 2
    val bw = max(32, (srcWidth / divisor) and 0x7FFFFFFE)
    val bh = max(32, (srcHeight / divisor) and 0x7FFFFFFE)

    val fboA = blurFboA ?: GlTextureFrameBuffer(GLES20.GL_RGBA).also { blurFboA = it }
    val fboB = blurFboB ?: GlTextureFrameBuffer(GLES20.GL_RGBA).also { blurFboB = it }
    fboA.setSize(bw, bh)
    fboB.setSize(bw, bh)

    val spread = 1.0f + blurIntensity * 2.8f

    // Pass 1: Horizontal Gaussian blur from camera texture -> fboA
    GLES20.glBindFramebuffer(GLES20.GL_FRAMEBUFFER, fboA.frameBufferId)
    GLES20.glViewport(0, 0, bw, bh)
    GLES20.glDisable(GLES20.GL_BLEND)
    GLES20.glDisable(GLES20.GL_SCISSOR_TEST)

    pass1Shader.shader.useProgram()
    GLES20.glUniformMatrix4fv(pass1Shader.uTexMatrix, 1, false, texMatrix, 0)
    GLES20.glUniform2f(pass1Shader.uStep, spread / bw.toFloat(), 0f)
    pass1Shader.shader.setVertexAttribArray("aPos", 2, fullRectVerts)
    pass1Shader.shader.setVertexAttribArray("aTex", 2, fullRectTex)
    GLES20.glActiveTexture(GLES20.GL_TEXTURE0)
    GLES20.glBindTexture(texTarget, texId)
    GLES20.glUniform1i(pass1Shader.uTex, 0)
    GLES20.glDrawArrays(GLES20.GL_TRIANGLE_STRIP, 0, 4)
    GLES20.glBindTexture(texTarget, 0)

    // Pass 2: Vertical Gaussian blur from fboA -> fboB
    GLES20.glBindFramebuffer(GLES20.GL_FRAMEBUFFER, fboB.frameBufferId)
    GLES20.glViewport(0, 0, bw, bh)

    pass2Shader.shader.useProgram()
    GLES20.glUniformMatrix4fv(pass2Shader.uTexMatrix, 1, false, identityFloatMatrix, 0)
    GLES20.glUniform2f(pass2Shader.uStep, 0f, spread / bh.toFloat())
    pass2Shader.shader.setVertexAttribArray("aPos", 2, fullRectVerts)
    pass2Shader.shader.setVertexAttribArray("aTex", 2, fullRectTex)
    GLES20.glActiveTexture(GLES20.GL_TEXTURE0)
    GLES20.glBindTexture(GLES20.GL_TEXTURE_2D, fboA.textureId)
    GLES20.glUniform1i(pass2Shader.uTex, 0)
    GLES20.glDrawArrays(GLES20.GL_TRIANGLE_STRIP, 0, 4)

    GLES20.glBindTexture(GLES20.GL_TEXTURE_2D, 0)
    GLES20.glBindFramebuffer(GLES20.GL_FRAMEBUFFER, 0)
    return fboB.textureId
  }

  fun release() {
    releaseRequested.set(true)
    if (inFlightCount.get() == 0) {
      scheduleGlRelease()
    }
  }

  private fun scheduleGlRelease(afterCleanup: (() -> Unit)? = null) {
    if (glResourcesReleased.get()) {
      afterCleanup?.invoke()
      return
    }

    val looper = glHandler.looper
    if (Looper.myLooper() === looper) {
      try {
        releaseGlResourcesOnGlThread()
      } finally {
        afterCleanup?.invoke()
      }
      return
    }

    if (looper.thread.isAlive) {
      val posted = try {
        glHandler.post {
          try {
            releaseGlResourcesOnGlThread()
          } finally {
            afterCleanup?.invoke()
          }
        }
      } catch (_: Throwable) {
        false
      }
      if (posted) return
    }

    scheduleFallbackSharedEglRelease(afterCleanup)
  }

  private fun scheduleFallbackSharedEglRelease(afterCleanup: (() -> Unit)? = null) {
    NitroWebRTCSPI.renderExecutor.execute {
      var fallbackEgl: EglBase? = null
      try {
        if (!glResourcesReleased.get() && inFlightCount.get() == 0) {
          fallbackEgl = EglBase.create(
            NitroWebRTCSPI.sharedEglBase.eglBaseContext,
            EglBase.CONFIG_PIXEL_BUFFER,
          )
          fallbackEgl.createDummyPbufferSurface()
          fallbackEgl.makeCurrent()
          releaseGlResourcesOnGlThread()
        }
      } catch (_: Throwable) {
      } finally {
        try {
          fallbackEgl?.detachCurrent()
        } catch (_: Throwable) {
        }
        try {
          fallbackEgl?.release()
        } catch (_: Throwable) {
        }
        try {
          afterCleanup?.invoke()
        } catch (_: Throwable) {
        }
      }
    }
  }

  private fun releaseGlResourcesOnGlThread() {
    if (inFlightCount.get() > 0) return
    if (!glResourcesReleased.compareAndSet(false, true)) return

    for (slot in fboPool) {
      try {
        slot.fbo.release()
      } catch (_: Throwable) {
      }
    }
    try { smallFbo?.release() } catch (_: Throwable) {}
    smallFbo = null
    try { blurFboA?.release() } catch (_: Throwable) {}
    blurFboA = null
    try { blurFboB?.release() } catch (_: Throwable) {}
    blurFboB = null

    val texturesToDelete = ArrayList<Int>(2)
    if (maskTexId != 0) {
      texturesToDelete.add(maskTexId)
      maskTexId = 0
    }
    if (bgTexId != 0) {
      texturesToDelete.add(bgTexId)
      bgTexId = 0
    }
    if (texturesToDelete.isNotEmpty()) {
      try {
        GLES20.glDeleteTextures(texturesToDelete.size, texturesToDelete.toIntArray(), 0)
      } catch (_: Throwable) {
      }
    }
    uploadedBgBitmapRef = null
    uploadedBgWidth = 0
    uploadedBgHeight = 0
    maskTexWidth = 0
    maskTexHeight = 0

    try { smallBitmap?.recycle() } catch (_: Throwable) {}
    smallBitmap = null
    smallReadbackBuf = null
    maskUploadBuf = null

    try { downscaleOesShader?.shader?.release() } catch (_: Throwable) {}
    downscaleOesShader = null
    try { downscaleRgbShader?.shader?.release() } catch (_: Throwable) {}
    downscaleRgbShader = null
    try { blurOesShader?.shader?.release() } catch (_: Throwable) {}
    blurOesShader = null
    try { blurRgbShader?.shader?.release() } catch (_: Throwable) {}
    blurRgbShader = null
    try { compositeOesShader?.shader?.release() } catch (_: Throwable) {}
    compositeOesShader = null
    try { compositeRgbShader?.shader?.release() } catch (_: Throwable) {}
    compositeRgbShader = null
  }

  private fun ensureDownscaleShader(isOes: Boolean): DownscaleShader? = try {
    if (isOes) {
      downscaleOesShader ?: DownscaleShader(GlShader(DOWNSCALE_VERTEX_SHADER, buildCopyFragmentShader(true))).also {
        downscaleOesShader = it
      }
    } else {
      downscaleRgbShader ?: DownscaleShader(GlShader(DOWNSCALE_VERTEX_SHADER, buildCopyFragmentShader(false))).also {
        downscaleRgbShader = it
      }
    }
  } catch (_: Throwable) {
    null
  }

  private fun ensureBlurShader(isOes: Boolean): BlurPassShader? = try {
    if (isOes) {
      blurOesShader ?: BlurPassShader(GlShader(BLUR_VERTEX_SHADER, buildBlurFragmentShader(true))).also {
        blurOesShader = it
      }
    } else {
      blurRgbShader ?: BlurPassShader(GlShader(BLUR_VERTEX_SHADER, buildBlurFragmentShader(false))).also {
        blurRgbShader = it
      }
    }
  } catch (_: Throwable) {
    null
  }

  private fun ensureCompositeShader(isOes: Boolean): CompositeShader? = try {
    if (isOes) {
      compositeOesShader ?: CompositeShader(GlShader(COMPOSITE_VERTEX_SHADER, buildCompositeFragmentShader(true))).also {
        compositeOesShader = it
      }
    } else {
      compositeRgbShader ?: CompositeShader(GlShader(COMPOSITE_VERTEX_SHADER, buildCompositeFragmentShader(false))).also {
        compositeRgbShader = it
      }
    }
  } catch (_: Throwable) {
    null
  }

  companion object {
    // Flips aTex.y so glReadPixels row 0 equals the TOP row of the camera frame (matching Bitmap).
    private const val DOWNSCALE_VERTEX_SHADER = """
      attribute vec4 aPos;
      attribute vec4 aTex;
      uniform mat4 uTexMatrix;
      varying vec2 vUv;
      void main() {
        gl_Position = aPos;
        vec4 flipped = vec4(aTex.x, 1.0 - aTex.y, 0.0, 1.0);
        vUv = (uTexMatrix * flipped).xy;
      }
    """

    private const val BLUR_VERTEX_SHADER = """
      attribute vec4 aPos;
      attribute vec4 aTex;
      uniform mat4 uTexMatrix;
      uniform vec2 uStep;
      varying vec2 vUv;
      varying vec2 vStepUv;
      void main() {
        gl_Position = aPos;
        vUv = (uTexMatrix * aTex).xy;
        vStepUv = (uTexMatrix * vec4(uStep.x, uStep.y, 0.0, 0.0)).xy;
      }
    """

    private const val COMPOSITE_VERTEX_SHADER = """
      attribute vec4 aPos;
      attribute vec4 aTex;
      uniform mat4 uTexMatrix;
      uniform vec2 uTexelSize;
      varying vec2 vUv;
      varying vec2 vRawUv;
      varying vec2 vStepX;
      varying vec2 vStepY;
      void main() {
        gl_Position = aPos;
        vRawUv = aTex.xy;
        vUv = (uTexMatrix * aTex).xy;
        vStepX = (uTexMatrix * vec4(uTexelSize.x, 0.0, 0.0, 0.0)).xy;
        vStepY = (uTexMatrix * vec4(0.0, uTexelSize.y, 0.0, 0.0)).xy;
      }
    """

    private fun samplerDecl(isOes: Boolean): String = if (isOes) {
      "#extension GL_OES_EGL_image_external : require\nprecision mediump float;\nuniform samplerExternalOES uTex;"
    } else {
      "precision mediump float;\nuniform sampler2D uTex;"
    }

    private fun buildCopyFragmentShader(isOes: Boolean): String = """
      ${samplerDecl(isOes)}
      varying vec2 vUv;
      void main() {
        gl_FragColor = vec4(texture2D(uTex, vUv).rgb, 1.0);
      }
    """

    private fun buildBlurFragmentShader(isOes: Boolean): String = """
      ${samplerDecl(isOes)}
      varying vec2 vUv;
      varying vec2 vStepUv;
      void main() {
        vec3 sum = texture2D(uTex, vUv).rgb * 0.227027;
        sum += texture2D(uTex, clamp(vUv + vStepUv * 1.384615, 0.0, 1.0)).rgb * 0.316216;
        sum += texture2D(uTex, clamp(vUv - vStepUv * 1.384615, 0.0, 1.0)).rgb * 0.316216;
        sum += texture2D(uTex, clamp(vUv + vStepUv * 3.230769, 0.0, 1.0)).rgb * 0.070270;
        sum += texture2D(uTex, clamp(vUv - vStepUv * 3.230769, 0.0, 1.0)).rgb * 0.070270;
        gl_FragColor = vec4(sum, 1.0);
      }
    """

    private fun buildCompositeFragmentShader(isOes: Boolean): String = """
      ${samplerDecl(isOes)}
      uniform sampler2D uMaskTex;
      uniform sampler2D uBgTex;

      varying vec2 vUv;
      varying vec2 vRawUv;
      varying vec2 vStepX;
      varying vec2 vStepY;

      uniform int uBgMode;
      uniform int uRotationDeg;
      uniform float uEdgeSoftness;
      uniform vec3 uBgColor;
      uniform vec2 uBgUvScale;
      uniform vec2 uBgUvOffset;

      uniform float uBeautySmoothing;
      uniform float uBeautyBrighten;

      uniform float uLowLightBoost;
      uniform float uExposure;
      uniform float uContrast;
      uniform float uWarmth;
      uniform float uSaturation;

      uniform int uFilterMode;
      uniform float uFilterIntensity;

      // Maps raw FBO UV (bottom-left origin) into top-left upright display coordinates matching
      // ML Kit's rotated mask and uploaded Bitmap virtual background textures.
      vec2 toUprightTopLeftUv(vec2 rawUv, int rotDeg) {
        vec2 r = vec2(rawUv.x, 1.0 - rawUv.y);
        if (rotDeg == 90) {
          return vec2(1.0 - r.y, r.x);
        } else if (rotDeg == 180) {
          return vec2(1.0 - r.x, 1.0 - r.y);
        } else if (rotDeg == 270) {
          return vec2(r.y, 1.0 - r.x);
        }
        return r;
      }

      vec3 applyBilateralBeauty(vec3 centerColor, float smoothing, float brighten) {
        vec3 result = centerColor;
        if (smoothing > 0.001) {
          // Edge-preserving bilateral filter: preserves eyes, hair, and glasses while softening skin.
          float radius = 1.5 + smoothing * 2.5;
          float sigmaColor = 0.06 + smoothing * 0.10;
          float invTwoSigma2 = 1.0 / (2.0 * sigmaColor * sigmaColor);
          vec2 dx = vStepX * radius;
          vec2 dy = vStepY * radius;

          vec3 acc = centerColor;
          float wSum = 1.0;

          vec3 s1 = texture2D(uTex, clamp(vUv + dx, 0.0, 1.0)).rgb;
          vec3 d1 = s1 - centerColor;
          float w1 = exp(-dot(d1, d1) * invTwoSigma2) * 0.85;
          acc += s1 * w1; wSum += w1;

          vec3 s2 = texture2D(uTex, clamp(vUv - dx, 0.0, 1.0)).rgb;
          vec3 d2 = s2 - centerColor;
          float w2 = exp(-dot(d2, d2) * invTwoSigma2) * 0.85;
          acc += s2 * w2; wSum += w2;

          vec3 s3 = texture2D(uTex, clamp(vUv + dy, 0.0, 1.0)).rgb;
          vec3 d3 = s3 - centerColor;
          float w3 = exp(-dot(d3, d3) * invTwoSigma2) * 0.85;
          acc += s3 * w3; wSum += w3;

          vec3 s4 = texture2D(uTex, clamp(vUv - dy, 0.0, 1.0)).rgb;
          vec3 d4 = s4 - centerColor;
          float w4 = exp(-dot(d4, d4) * invTwoSigma2) * 0.85;
          acc += s4 * w4; wSum += w4;

          vec3 s5 = texture2D(uTex, clamp(vUv + dx + dy, 0.0, 1.0)).rgb;
          vec3 d5 = s5 - centerColor;
          float w5 = exp(-dot(d5, d5) * invTwoSigma2) * 0.6;
          acc += s5 * w5; wSum += w5;

          vec3 s6 = texture2D(uTex, clamp(vUv - dx + dy, 0.0, 1.0)).rgb;
          vec3 d6 = s6 - centerColor;
          float w6 = exp(-dot(d6, d6) * invTwoSigma2) * 0.6;
          acc += s6 * w6; wSum += w6;

          vec3 s7 = texture2D(uTex, clamp(vUv + dx - dy, 0.0, 1.0)).rgb;
          vec3 d7 = s7 - centerColor;
          float w7 = exp(-dot(d7, d7) * invTwoSigma2) * 0.6;
          acc += s7 * w7; wSum += w7;

          vec3 s8 = texture2D(uTex, clamp(vUv - dx - dy, 0.0, 1.0)).rgb;
          vec3 d8 = s8 - centerColor;
          float w8 = exp(-dot(d8, d8) * invTwoSigma2) * 0.6;
          acc += s8 * w8; wSum += w8;

          vec3 smoothRgb = acc / wSum;
          result = mix(centerColor, smoothRgb, smoothing * 0.82);
        }
        if (brighten > 0.001) {
          // Subtle midtone lift without blowing highlights.
          result = result + result * (1.0 - result) * (brighten * 0.35);
        }
        return clamp(result, 0.0, 1.0);
      }

      vec3 applyLighting(vec3 rgb) {
        vec3 c = rgb;
        if (uLowLightBoost > 0.005) {
          // Highlight-safe shadow curve lifts dark faces while protecting bright windows.
          float gamma = 1.0 / (1.0 + uLowLightBoost * 0.72);
          vec3 lifted = pow(max(c, vec3(0.0001)), vec3(gamma));
          float luma = dot(c, vec3(0.299, 0.587, 0.114));
          float shadowWeight = 1.0 - smoothstep(0.45, 0.92, luma);
          c = mix(c, lifted, 0.35 + 0.65 * shadowWeight);
          c = c * (1.0 + uLowLightBoost * 0.18 * shadowWeight);
        }
        if (abs(uExposure) > 0.005) {
          c = c * pow(2.0, uExposure * 1.35);
        }
        if (abs(uWarmth) > 0.005) {
          c.r *= (1.0 + uWarmth * 0.12);
          c.b *= (1.0 - uWarmth * 0.12);
        }
        if (abs(uContrast) > 0.005) {
          float k = max(0.25, 1.0 + uContrast * 0.5);
          c = (c - 0.5) * k + 0.5;
        }
        if (abs(uSaturation) > 0.005) {
          float luma = dot(c, vec3(0.299, 0.587, 0.114));
          c = mix(vec3(luma), c, max(0.0, 1.0 + uSaturation * 0.85));
        }
        return clamp(c, 0.0, 1.0);
      }

      void main() {
        vec3 src = texture2D(uTex, vUv).rgb;
        vec3 fg = applyBilateralBeauty(src, uBeautySmoothing, uBeautyBrighten);
        fg = applyLighting(fg);

        vec3 color = fg;
        float fgAlpha = 1.0;
        vec3 resolvedBg = vec3(0.0);
        if (uBgMode > 0) {
          vec2 uprightUv = toUprightTopLeftUv(vRawUv, uRotationDeg);
          float rawMask = texture2D(uMaskTex, clamp(uprightUv, 0.0, 1.0)).r;
          float feather = 0.06 + uEdgeSoftness * 0.24;
          fgAlpha = smoothstep(max(0.0, 0.50 - feather), min(1.0, 0.50 + feather), rawMask);

          if (uBgMode == 1) {
            // Apply camera lighting consistently to the blurred room so low-light lift does not
            // leave a bright person floating over a dark blurred background.
            resolvedBg = applyLighting(texture2D(uBgTex, vRawUv).rgb);
          } else if (uBgMode == 2) {
            vec2 bgUv = clamp(uprightUv * uBgUvScale + uBgUvOffset, 0.0, 1.0);
            resolvedBg = texture2D(uBgTex, bgUv).rgb;
          } else {
            resolvedBg = uBgColor;
          }
          color = mix(resolvedBg, fg, fgAlpha);
        }

        if (uFilterMode == 1) {
          // Whole-frame blur (never leak unmasked background when uBgMode > 0).
          float scale = 2.0 + uFilterIntensity * 8.0;
          vec2 sx = vStepX * scale;
          vec2 sy = vStepY * scale;
          vec3 sum = fg * 0.22;
          sum += texture2D(uTex, clamp(vUv + sx, 0.0, 1.0)).rgb * 0.12;
          sum += texture2D(uTex, clamp(vUv - sx, 0.0, 1.0)).rgb * 0.12;
          sum += texture2D(uTex, clamp(vUv + sy, 0.0, 1.0)).rgb * 0.12;
          sum += texture2D(uTex, clamp(vUv - sy, 0.0, 1.0)).rgb * 0.12;
          sum += texture2D(uTex, clamp(vUv + sx + sy, 0.0, 1.0)).rgb * 0.075;
          sum += texture2D(uTex, clamp(vUv - sx + sy, 0.0, 1.0)).rgb * 0.075;
          sum += texture2D(uTex, clamp(vUv + sx - sy, 0.0, 1.0)).rgb * 0.075;
          sum += texture2D(uTex, clamp(vUv - sx - sy, 0.0, 1.0)).rgb * 0.075;
          color = (uBgMode > 0) ? mix(resolvedBg, sum, fgAlpha) : sum;
        } else if (uFilterMode == 2) {
          float luma = dot(color, vec3(0.299, 0.587, 0.114));
          float contrast = 1.0 + uFilterIntensity * 0.55;
          float n = clamp((luma - 0.5) * contrast + 0.5, 0.0, 1.0);
          color = vec3(n);
        } else if (uFilterMode == 3) {
          vec3 sep = vec3(
            dot(color, vec3(0.393, 0.769, 0.189)),
            dot(color, vec3(0.349, 0.686, 0.168)),
            dot(color, vec3(0.272, 0.534, 0.131))
          );
          color = mix(color, clamp(sep, 0.0, 1.0), uFilterIntensity);
        } else if (uFilterMode == 4) {
          float block = max(4.0, 8.0 + uFilterIntensity * 28.0);
          vec2 grid = vec2(length(vStepX), length(vStepY)) * block;
          vec2 safeGrid = max(grid, vec2(0.001));
          vec2 pUv = (floor(vUv / safeGrid) + 0.5) * safeGrid;
          vec3 pixFg = texture2D(uTex, clamp(pUv, 0.0, 1.0)).rgb;
          color = (uBgMode > 0) ? mix(resolvedBg, pixFg, fgAlpha) : pixFg;
        } else if (uFilterMode == 5) {
          float luma = dot(color, vec3(0.299, 0.587, 0.114));
          color = clamp(mix(vec3(luma), color, 1.0 + uFilterIntensity * 1.15), 0.0, 1.0);
        } else if (uFilterMode == 6) {
          color = mix(color, 1.0 - color, uFilterIntensity);
        }

        gl_FragColor = vec4(clamp(color, 0.0, 1.0), 1.0);
      }
    """
  }
}
