package com.margelo.nitro.webrtcprocessors

import android.graphics.Bitmap
import com.google.android.gms.tasks.Task
import com.google.android.gms.tasks.Tasks
import com.google.mlkit.vision.common.InputImage
import com.google.mlkit.vision.segmentation.Segmentation
import com.google.mlkit.vision.segmentation.Segmenter
import com.google.mlkit.vision.segmentation.SegmentationMask
import com.google.mlkit.vision.segmentation.selfie.SelfieSegmenterOptions
import com.margelo.nitro.webrtc.spi.NitroWebRTCSPI
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean

internal data class MaskSnapshot(
  val width: Int,
  val height: Int,
  val bytes: ByteArray,
  val elapsedMs: Double,
)

/**
 * Bundled offline ML Kit Selfie Segmentation (`STREAM_MODE` + `enableRawSizeMask()`).
 *
 * Key invariants:
 * - Only one ML Kit task is ever in flight at a time, and each submitted `InputImage` owns an
 *   isolated snapshot `Bitmap` copy so a slow/timed-out inference can never read from a mutated or
 *   recycled caller buffer.
 * - `warmUpAsync()` initializes the ML Kit client off the capture thread when `setConfig()` runs.
 * - `close()` never blocks the calling (JS) thread waiting on an in-flight inference; if a task is
 *   still running, the client is closed asynchronously once that task completes.
 */
internal class SelfiePersonSegmenter {
  private val stateLock = Any()
  private val closed = AtomicBoolean(false)
  private var segmenter: Segmenter? = null

  private var pendingTask: Task<SegmentationMask>? = null
  private var pendingStartNs: Long = 0L
  private var pendingRotation: Int = 0
  // Kept alive solely until `pendingTask` completes so ML Kit never reads a collected bitmap.
  @Suppress("unused")
  private var pendingBitmap: Bitmap? = null

  private var smoothedBytes = ByteArray(0)
  private var maskWidth: Int = 0
  private var maskHeight: Int = 0
  private var lastRotation: Int = -1

  fun warmUpAsync() {
    if (closed.get()) return
    try {
      NitroWebRTCSPI.captureExecutor.execute {
        synchronized(stateLock) {
          ensureClientLocked()
        }
      }
    } catch (_: Throwable) {
    }
  }

  private fun ensureClientLocked(): Segmenter? {
    if (closed.get()) return null
    segmenter?.let { return it }
    return try {
      val options = SelfieSegmenterOptions.Builder()
        .setDetectorMode(SelfieSegmenterOptions.STREAM_MODE)
        .enableRawSizeMask()
        .build()
      Segmentation.getClient(options).also { segmenter = it }
    } catch (_: Throwable) {
      null
    }
  }

  /**
   * Segments `smallTopDownBitmap` using `rotationDegrees` (`0`, `90`, `180`, `270`).
   * Returns an immutable `UInt8` alpha mask (`0` = background, `255` = foreground) in upright
   * top-down layout, or `null` if ML Kit timed out, failed, or the segmenter was closed.
   */
  fun segment(smallTopDownBitmap: Bitmap, rotationDegrees: Int): MaskSnapshot? {
    if (closed.get()) return null
    val normRot = normalizedRotationDegrees(rotationDegrees)

    val taskToAwait: Task<SegmentationMask>
    val taskStartNs: Long
    val taskRotation: Int

    synchronized(stateLock) {
      if (closed.get()) return null

      // Do not pile up overlapping ML Kit tasks if the previous inference timed out and is still
      // running; wait briefly on the existing task instead of mutating or spawning another.
      val existing = pendingTask
      if (existing != null) {
        if (!existing.isComplete) {
          taskToAwait = existing
          taskStartNs = pendingStartNs
          taskRotation = pendingRotation
        } else {
          pendingTask = null
          pendingBitmap = null
          val submitted = submitTaskLocked(smallTopDownBitmap, normRot) ?: return null
          taskToAwait = submitted
          taskStartNs = pendingStartNs
          taskRotation = normRot
        }
      } else {
        val submitted = submitTaskLocked(smallTopDownBitmap, normRot) ?: return null
        taskToAwait = submitted
        taskStartNs = pendingStartNs
        taskRotation = normRot
      }
    }

    val mask = try {
      Tasks.await(taskToAwait, 120L, TimeUnit.MILLISECONDS)
    } catch (_: Throwable) {
      return null
    } ?: return null

    synchronized(stateLock) {
      if (pendingTask === taskToAwait) {
        pendingTask = null
        pendingBitmap = null
      }
      if (closed.get()) {
        closeClientLocked()
        return null
      }
      return convertAndSmoothLocked(mask, taskRotation, taskStartNs)
    }
  }

  private fun submitTaskLocked(sourceBitmap: Bitmap, normRot: Int): Task<SegmentationMask>? {
    val client = ensureClientLocked() ?: return null
    val snapshotBitmap = try {
      sourceBitmap.copy(Bitmap.Config.ARGB_8888, false)
    } catch (_: Throwable) {
      null
    } ?: return null

    return try {
      val inputImage = InputImage.fromBitmap(snapshotBitmap, normRot)
      val startNs = System.nanoTime()
      val task = client.process(inputImage)
      pendingTask = task
      pendingBitmap = snapshotBitmap
      pendingStartNs = startNs
      pendingRotation = normRot
      task
    } catch (_: Throwable) {
      null
    }
  }

  private fun convertAndSmoothLocked(
    mask: SegmentationMask,
    normRot: Int,
    startNs: Long,
  ): MaskSnapshot? {
    val w = mask.width
    val h = mask.height
    val total = w * h
    if (w <= 0 || h <= 0) return null

    val floatBuf = mask.buffer
    floatBuf.rewind()
    if (floatBuf.remaining() < total * 4) return null

    val resetNeeded = (smoothedBytes.size != total) ||
      (maskWidth != w) ||
      (maskHeight != h) ||
      (lastRotation != normRot)

    if (resetNeeded) {
      smoothedBytes = ByteArray(total)
      maskWidth = w
      maskHeight = h
      lastRotation = normRot
      for (i in 0 until total) {
        val conf = floatBuf.float.coerceIn(0f, 1f)
        smoothedBytes[i] = (conf * 255f + 0.5f).toInt().coerceIn(0, 255).toByte()
      }
    } else {
      // Integer EMA: 200/256 (~78%) current + 56/256 (~22%) previous for smooth hair/shoulder edges.
      for (i in 0 until total) {
        val conf = floatBuf.float.coerceIn(0f, 1f)
        val curr = (conf * 255f + 0.5f).toInt().coerceIn(0, 255)
        val prev = smoothedBytes[i].toInt() and 0xFF
        smoothedBytes[i] = ((curr * 200 + prev * 56 + 128) shr 8).coerceIn(0, 255).toByte()
      }
    }

    val elapsedMs = (System.nanoTime() - startNs).toDouble() / 1_000_000.0
    return MaskSnapshot(
      width = w,
      height = h,
      bytes = smoothedBytes.copyOf(),
      elapsedMs = elapsedMs,
    )
  }

  private fun closeClientLocked() {
    try {
      segmenter?.close()
    } catch (_: Throwable) {
    }
    segmenter = null
    pendingTask = null
    pendingBitmap = null
    smoothedBytes = ByteArray(0)
    maskWidth = 0
    maskHeight = 0
    lastRotation = -1
  }

  /**
   * Non-blocking close safe to call from the JS thread. If an inference task is currently running,
   * defers closing the underlying ML Kit client until that task finishes.
   */
  fun close() {
    if (!closed.compareAndSet(false, true)) return
    val inFlight: Task<SegmentationMask>?
    synchronized(stateLock) {
      val current = pendingTask
      if (current != null && !current.isComplete) {
        inFlight = current
      } else {
        inFlight = null
        closeClientLocked()
      }
    }
    inFlight?.addOnCompleteListener {
      synchronized(stateLock) {
        closeClientLocked()
      }
    }
  }
}
