package com.margelo.nitro.webrtcprocessors

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Matrix
import androidx.exifinterface.media.ExifInterface
import java.io.File
import java.net.URI
import kotlin.math.abs
import kotlin.math.max
import kotlin.math.min

internal data class RgbColor(
  val r: Float,
  val g: Float,
  val b: Float,
  val hex: String,
) {
  companion object {
    val DEFAULT_STUDIO = RgbColor(17f / 255f, 24f / 255f, 39f / 255f, "#111827")

    fun parse(raw: String?): RgbColor {
      if (raw == null) return DEFAULT_STUDIO
      val trimmed = raw.trim()
      if (trimmed.isEmpty()) return DEFAULT_STUDIO
      var hexStr = when {
        trimmed.startsWith("#") -> trimmed.substring(1)
        trimmed.startsWith("0x", ignoreCase = true) -> trimmed.substring(2)
        else -> trimmed
      }
      if (hexStr.length == 3) {
        hexStr = "${hexStr[0]}${hexStr[0]}${hexStr[1]}${hexStr[1]}${hexStr[2]}${hexStr[2]}"
      }
      if (hexStr.length != 6) {
        throw IllegalArgumentException("Invalid hex color '$raw'. Expected #RGB or #RRGGBB.")
      }
      val value = hexStr.toLongOrNull(16)
        ?: throw IllegalArgumentException("Invalid hex color '$raw'. Expected #RGB or #RRGGBB.")
      val r = ((value shr 16) and 0xFF).toFloat() / 255f
      val g = ((value shr 8) and 0xFF).toFloat() / 255f
      val b = (value and 0xFF).toFloat() / 255f
      return RgbColor(r, g, b, "#${hexStr.uppercase()}")
    }
  }
}

internal data class NormalizedBackgroundConfig(
  val mode: BackgroundMode,
  val blurIntensity: Double,
  val imagePath: String?,
  val resolvedFile: File?,
  val color: RgbColor,
  val edgeSoftness: Double,
  val quality: SegmentationQuality,
) {
  fun toPublicConfig(): BackgroundConfig = BackgroundConfig(
    mode = mode,
    blurIntensity = if (mode == BackgroundMode.BLUR) blurIntensity else null,
    imagePath = if (mode == BackgroundMode.IMAGE) imagePath else null,
    color = if (mode == BackgroundMode.COLOR) color.hex else null,
    edgeSoftness = edgeSoftness,
    quality = quality,
  )

  companion object {
    fun normalize(raw: BackgroundConfig?): NormalizedBackgroundConfig? {
      if (raw == null || raw.mode == BackgroundMode.NONE) return null
      val blurIntensity = clampUnit(raw.blurIntensity, 0.7)
      val edgeSoftness = clampUnit(raw.edgeSoftness, 0.35)
      val quality = raw.quality ?: SegmentationQuality.BALANCED
      val color = RgbColor.parse(raw.color)

      var resolvedPath: String? = null
      var resolvedFile: File? = null
      if (raw.mode == BackgroundMode.IMAGE) {
        val trimmed = (raw.imagePath ?: "").trim()
        if (trimmed.isEmpty()) {
          throw IllegalArgumentException("Background mode 'image' requires a non-empty local imagePath.")
        }
        val file = if (trimmed.startsWith("file://")) {
          try {
            File(URI(trimmed))
          } catch (_: Throwable) {
            File(trimmed.removePrefix("file://"))
          }
        } else {
          File(trimmed)
        }
        if (!file.isFile || !file.canRead()) {
          throw IllegalArgumentException("Failed to load virtual background image at '$trimmed'.")
        }
        resolvedPath = trimmed
        resolvedFile = file
      }

      return NormalizedBackgroundConfig(
        mode = raw.mode,
        blurIntensity = blurIntensity,
        imagePath = resolvedPath,
        resolvedFile = resolvedFile,
        color = color,
        edgeSoftness = edgeSoftness,
        quality = quality,
      )
    }
  }
}

internal data class NormalizedLightingConfig(
  val autoLowLight: Boolean,
  val lowLightStrength: Double,
  val exposure: Double,
  val contrast: Double,
  val warmth: Double,
  val saturation: Double,
) {
  val isActive: Boolean
    get() = autoLowLight ||
      abs(exposure) > 0.001 ||
      abs(contrast) > 0.001 ||
      abs(warmth) > 0.001 ||
      abs(saturation) > 0.001

  fun toPublicConfig(): LightingConfig = LightingConfig(
    autoLowLight = autoLowLight,
    lowLightStrength = if (autoLowLight) lowLightStrength else null,
    exposure = exposure,
    contrast = contrast,
    warmth = warmth,
    saturation = saturation,
  )

  companion object {
    fun normalize(raw: LightingConfig?): NormalizedLightingConfig? {
      if (raw == null) return null
      val normalized = NormalizedLightingConfig(
        autoLowLight = raw.autoLowLight ?: false,
        lowLightStrength = clampUnit(raw.lowLightStrength, 0.65),
        exposure = clampSignedUnit(raw.exposure, 0.0),
        contrast = clampSignedUnit(raw.contrast, 0.0),
        warmth = clampSignedUnit(raw.warmth, 0.0),
        saturation = clampSignedUnit(raw.saturation, 0.0),
      )
      return if (normalized.isActive) normalized else null
    }
  }
}

internal data class NormalizedBeautyConfig(
  val enabled: Boolean,
  val smoothing: Double,
  val brighten: Double,
) {
  val isActive: Boolean
    get() = enabled && (smoothing > 0.001 || brighten > 0.001)

  fun toPublicConfig(): BeautyConfig = BeautyConfig(
    enabled = enabled,
    smoothing = smoothing,
    brighten = brighten,
  )

  companion object {
    fun normalize(raw: BeautyConfig?): NormalizedBeautyConfig? {
      if (raw == null) return null
      val enabled = raw.enabled ?: true
      val normalized = NormalizedBeautyConfig(
        enabled = enabled,
        smoothing = clampUnit(raw.smoothing, 0.45),
        brighten = clampUnit(raw.brighten, 0.15),
      )
      return if (normalized.isActive) normalized else null
    }
  }
}

internal data class NormalizedProcessorConfig(
  val background: NormalizedBackgroundConfig?,
  val lighting: NormalizedLightingConfig?,
  val beauty: NormalizedBeautyConfig?,
  val filter: VideoFilterType,
  val filterIntensity: Double,
) {
  val isActive: Boolean
    get() = background != null || lighting != null || beauty != null || filter != VideoFilterType.NONE

  fun withFilter(nextFilter: VideoFilterType, intensity: Double?): NormalizedProcessorConfig {
    return copy(
      filter = nextFilter,
      filterIntensity = if (nextFilter == VideoFilterType.NONE) 0.85 else clampUnit(intensity, 0.85),
    )
  }

  fun toPublicConfig(): VideoProcessorConfig = VideoProcessorConfig(
    background = background?.toPublicConfig(),
    lighting = lighting?.toPublicConfig(),
    beauty = beauty?.toPublicConfig(),
    filter = if (filter == VideoFilterType.NONE) null else filter,
    filterIntensity = if (filter == VideoFilterType.NONE) null else filterIntensity,
  )

  companion object {
    val EMPTY = NormalizedProcessorConfig(
      background = null,
      lighting = null,
      beauty = null,
      filter = VideoFilterType.NONE,
      filterIntensity = 0.85,
    )

    fun normalize(raw: VideoProcessorConfig): NormalizedProcessorConfig {
      val background = NormalizedBackgroundConfig.normalize(raw.background)
      val lighting = NormalizedLightingConfig.normalize(raw.lighting)
      val beauty = NormalizedBeautyConfig.normalize(raw.beauty)
      val filter = raw.filter ?: VideoFilterType.NONE
      val filterIntensity = clampUnit(raw.filterIntensity, 0.85)
      return NormalizedProcessorConfig(
        background = background,
        lighting = lighting,
        beauty = beauty,
        filter = filter,
        filterIntensity = filterIntensity,
      )
    }
  }
}

internal class VideoProcessorTelemetry {
  private val lock = Any()
  private var processedFrames: Double = 0.0
  private var droppedFrames: Double = 0.0
  private var averageProcessTimeMs: Double = 0.0
  private var averageSegmentationTimeMs: Double = 0.0
  private var detectedLuma: Double = 0.0
  private var appliedLowLightBoost: Double = 0.0

  fun recordProcessed(
    processTimeMs: Double,
    segmentationTimeMs: Double?,
    detectedLuma: Double?,
    appliedLowLightBoost: Double?,
  ) {
    synchronized(lock) {
      processedFrames += 1.0
      averageProcessTimeMs = if (processedFrames == 1.0) {
        processTimeMs
      } else {
        averageProcessTimeMs * 0.9 + processTimeMs * 0.1
      }
      if (segmentationTimeMs != null) {
        averageSegmentationTimeMs = if (averageSegmentationTimeMs == 0.0) {
          segmentationTimeMs
        } else {
          averageSegmentationTimeMs * 0.9 + segmentationTimeMs * 0.1
        }
      }
      if (detectedLuma != null) {
        this.detectedLuma = detectedLuma
      }
      if (appliedLowLightBoost != null) {
        this.appliedLowLightBoost = appliedLowLightBoost
      }
    }
  }

  fun recordDropped() {
    synchronized(lock) {
      droppedFrames += 1.0
    }
  }

  fun reset() {
    synchronized(lock) {
      processedFrames = 0.0
      droppedFrames = 0.0
      averageProcessTimeMs = 0.0
      averageSegmentationTimeMs = 0.0
      detectedLuma = 0.0
      appliedLowLightBoost = 0.0
    }
  }

  fun snapshot(): VideoProcessorStats = synchronized(lock) {
    VideoProcessorStats(
      processedFrames = processedFrames,
      droppedFrames = droppedFrames,
      averageProcessTimeMs = averageProcessTimeMs,
      averageSegmentationTimeMs = averageSegmentationTimeMs,
      detectedLuma = detectedLuma,
      appliedLowLightBoost = appliedLowLightBoost,
    )
  }
}

internal fun clampUnit(value: Double?, fallback: Double): Double {
  if (value == null || !value.isFinite()) return fallback
  return min(1.0, max(0.0, value))
}

internal fun clampSignedUnit(value: Double?, fallback: Double): Double {
  if (value == null || !value.isFinite()) return fallback
  return min(1.0, max(-1.0, value))
}

internal fun normalizedRotationDegrees(rotation: Int): Int {
  val mod = ((rotation % 360) + 360) % 360
  return when (mod) {
    90, 180, 270 -> mod
    else -> 0
  }
}

/**
 * Decodes a local virtual background image off the capture thread, applies EXIF orientation,
 * and caps the maximum dimension to 1920px so GPU texture memory stays bounded.
 */
internal fun decodeVirtualBackgroundBitmap(file: File, rawPath: String): Bitmap {
  val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
  BitmapFactory.decodeFile(file.absolutePath, bounds)
  if (bounds.outWidth <= 0 || bounds.outHeight <= 0) {
    throw IllegalArgumentException("Failed to decode virtual background image at '$rawPath'.")
  }

  val maxDim = 1920
  var sampleSize = 1
  while (bounds.outWidth / sampleSize > maxDim * 2 || bounds.outHeight / sampleSize > maxDim * 2) {
    sampleSize *= 2
  }

  val decodeOpts = BitmapFactory.Options().apply {
    inSampleSize = sampleSize
    inPreferredConfig = Bitmap.Config.ARGB_8888
  }
  val decoded = BitmapFactory.decodeFile(file.absolutePath, decodeOpts)
    ?: throw IllegalArgumentException("Failed to decode virtual background image at '$rawPath'.")

  val exifOrientation = try {
    ExifInterface(file.absolutePath).getAttributeInt(
      ExifInterface.TAG_ORIENTATION,
      ExifInterface.ORIENTATION_NORMAL,
    )
  } catch (_: Throwable) {
    ExifInterface.ORIENTATION_NORMAL
  }

  val matrix = Matrix()
  when (exifOrientation) {
    ExifInterface.ORIENTATION_ROTATE_90 -> matrix.postRotate(90f)
    ExifInterface.ORIENTATION_ROTATE_180 -> matrix.postRotate(180f)
    ExifInterface.ORIENTATION_ROTATE_270 -> matrix.postRotate(270f)
    ExifInterface.ORIENTATION_FLIP_HORIZONTAL -> matrix.postScale(-1f, 1f)
    ExifInterface.ORIENTATION_FLIP_VERTICAL -> matrix.postScale(1f, -1f)
    ExifInterface.ORIENTATION_TRANSPOSE -> {
      matrix.postRotate(90f)
      matrix.postScale(-1f, 1f)
    }
    ExifInterface.ORIENTATION_TRANSVERSE -> {
      matrix.postRotate(270f)
      matrix.postScale(-1f, 1f)
    }
  }

  val largestSide = max(decoded.width, decoded.height)
  if (largestSide > maxDim) {
    val scale = maxDim.toFloat() / largestSide.toFloat()
    matrix.postScale(scale, scale)
  }

  if (matrix.isIdentity) {
    return decoded
  }

  val transformed = Bitmap.createBitmap(decoded, 0, 0, decoded.width, decoded.height, matrix, true)
  if (transformed !== decoded) {
    decoded.recycle()
  }
  return transformed
}
