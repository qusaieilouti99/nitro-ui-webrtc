package com.margelo.nitro.webrtcscreen

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicLong

/**
 * Android 14+ (API 34+) compliant foreground service of type `mediaProjection`.
 *
 * Register in your app's `AndroidManifest.xml`:
 * ```xml
 * <uses-permission android:name="android.permission.FOREGROUND_SERVICE" />
 * <uses-permission android:name="android.permission.FOREGROUND_SERVICE_MEDIA_PROJECTION" />
 *
 * <service
 *   android:name="com.margelo.nitro.webrtcscreen.ScreenCaptureForegroundService"
 *   android:exported="false"
 *   android:foregroundServiceType="mediaProjection" />
 * ```
 */
class ScreenCaptureForegroundService : Service() {
  override fun onBind(intent: Intent?): IBinder? = null

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    if (intent?.action == ACTION_STOP) {
      stopForegroundCompat()
      stopSelf()
      return START_NOT_STICKY
    }

    val requestId = intent?.getLongExtra(EXTRA_REQUEST_ID, 0L) ?: 0L
    try {
      ensureChannel()
      val notification = buildNotification()
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
        startForeground(
          NOTIFICATION_ID,
          notification,
          ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION
        )
      } else {
        startForeground(NOTIFICATION_ID, notification)
      }
      val hasPendingWaiter = completeStartRequest(requestId, null)
      if (!hasPendingWaiter) {
        // startAndAwait() already timed out or was interrupted and removed its pending entry;
        // tear down the foreground notification and stop immediately so no orphan service remains.
        stopForegroundCompat()
        stopSelf(startId)
      }
    } catch (error: Throwable) {
      completeStartRequest(requestId, error)
      stopForegroundCompat()
      stopSelf(startId)
    }
    return START_NOT_STICKY
  }

  override fun onDestroy() {
    stopForegroundCompat()
    super.onDestroy()
  }

  private fun stopForegroundCompat() {
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
      stopForeground(STOP_FOREGROUND_REMOVE)
    } else {
      @Suppress("DEPRECATION")
      stopForeground(true)
    }
  }

  private fun ensureChannel() {
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
      val manager = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
      if (manager.getNotificationChannel(CHANNEL_ID) == null) {
        val channel = NotificationChannel(
          CHANNEL_ID,
          "Screen Sharing",
          NotificationManager.IMPORTANCE_LOW
        ).apply {
          description = "Active WebRTC screen sharing session"
        }
        manager.createNotificationChannel(channel)
      }
    }
  }

  private fun buildNotification(): Notification {
    val builder = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
      Notification.Builder(this, CHANNEL_ID)
    } else {
      @Suppress("DEPRECATION")
      Notification.Builder(this)
    }
    return builder
      .setContentTitle("Screen sharing active")
      .setContentText("Your screen is being shared over WebRTC.")
      .setSmallIcon(android.R.drawable.presence_video_online)
      .setOngoing(true)
      .build()
  }

  companion object {
    private const val CHANNEL_ID = "nitro_ui_webrtc_screen_capture"
    private const val NOTIFICATION_ID = 0x5754
    const val ACTION_START = "com.margelo.nitro.webrtcscreen.ACTION_START"
    const val ACTION_STOP = "com.margelo.nitro.webrtcscreen.ACTION_STOP"
    private const val EXTRA_REQUEST_ID = "com.margelo.nitro.webrtcscreen.EXTRA_REQUEST_ID"

    private class PendingStart {
      val latch = CountDownLatch(1)
      @Volatile var error: Throwable? = null

      fun complete(err: Throwable?) {
        error = err
        latch.countDown()
      }
    }

    private val nextRequestId = AtomicLong(1L)
    private val syncLock = Any()
    private val pendingStarts = HashMap<Long, PendingStart>()

    private fun completeStartRequest(requestId: Long, error: Throwable?): Boolean {
      val toNotify: List<PendingStart> = synchronized(syncLock) {
        if (requestId > 0L) {
          val target = pendingStarts.remove(requestId)
          if (target != null) listOf(target) else emptyList()
        } else {
          val all = pendingStarts.values.toList()
          pendingStarts.clear()
          all
        }
      }
      for (pending in toNotify) {
        pending.complete(error)
      }
      return toNotify.isNotEmpty()
    }

    /**
     * Starts the foreground service and blocks the caller (off main thread) until
     * `startForeground(..., FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION)` has actually completed.
     * Each invocation tracks its own request ID + latch so concurrent/repeated `startCapture()`
     * calls never overwrite or race on a shared latch.
     */
    fun startAndAwait(context: Context, timeoutMs: Long = 5000L) {
      val requestId = nextRequestId.getAndIncrement()
      val pending = PendingStart()
      synchronized(syncLock) {
        pendingStarts[requestId] = pending
      }

      val intent = Intent(context, ScreenCaptureForegroundService::class.java).apply {
        action = ACTION_START
        putExtra(EXTRA_REQUEST_ID, requestId)
      }

      try {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
          context.startForegroundService(intent)
        } else {
          context.startService(intent)
        }
      } catch (error: Throwable) {
        synchronized(syncLock) {
          pendingStarts.remove(requestId)
        }
        throw error
      }

      var timedOut = false
      try {
        val completed = pending.latch.await(timeoutMs, TimeUnit.MILLISECONDS)
        if (!completed) {
          timedOut = true
        }
      } catch (interrupted: InterruptedException) {
        val removedBeforeComplete = synchronized(syncLock) {
          pendingStarts.remove(requestId) != null
        }
        if (!removedBeforeComplete) {
          stop(context)
        }
        Thread.currentThread().interrupt()
        throw IllegalStateException("Interrupted while starting ScreenCaptureForegroundService.", interrupted)
      }

      if (timedOut) {
        val removedBeforeComplete = synchronized(syncLock) {
          pendingStarts.remove(requestId) != null
        }
        if (!removedBeforeComplete) {
          // onStartCommand() consumed the waiter right at the timeout boundary; stop the service
          // since this start request is being rejected.
          stop(context)
        }
      } else {
        synchronized(syncLock) {
          pendingStarts.remove(requestId)
        }
      }

      val error = pending.error
      if (error != null) {
        throw error
      }
      if (timedOut) {
        throw IllegalStateException(
          "Timed out waiting for ScreenCaptureForegroundService to enter foreground mode. " +
            "Ensure it is declared in AndroidManifest.xml with foregroundServiceType=\"mediaProjection\"."
        )
      }
    }

    /**
     * Stops the foreground service safely even when the host app is backgrounded on Android 8+.
     */
    fun stop(context: Context) {
      try {
        context.stopService(Intent(context, ScreenCaptureForegroundService::class.java))
      } catch (_: Throwable) {
        // Ignore if not running.
      }
    }
  }
}
