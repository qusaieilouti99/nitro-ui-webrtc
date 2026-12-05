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
      signalForegroundReady(null)
    } catch (error: Throwable) {
      signalForegroundReady(error)
      stopSelf()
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

    private val syncLock = Any()
    @Volatile private var readyLatch: CountDownLatch? = null
    @Volatile private var startError: Throwable? = null

    private fun signalForegroundReady(error: Throwable?) {
      synchronized(syncLock) {
        startError = error
        readyLatch?.countDown()
      }
    }

    /**
     * Starts the foreground service and blocks the caller (off main thread) until
     * `startForeground(..., FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION)` has actually completed.
     */
    fun startAndAwait(context: Context, timeoutMs: Long = 5000L) {
      val latch = CountDownLatch(1)
      synchronized(syncLock) {
        startError = null
        readyLatch = latch
      }

      val intent = Intent(context, ScreenCaptureForegroundService::class.java).apply {
        action = ACTION_START
      }

      try {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
          context.startForegroundService(intent)
        } else {
          context.startService(intent)
        }
      } catch (error: Throwable) {
        synchronized(syncLock) {
          if (readyLatch === latch) {
            readyLatch = null
          }
        }
        throw error
      }

      val completed = try {
        latch.await(timeoutMs, TimeUnit.MILLISECONDS)
      } catch (interrupted: InterruptedException) {
        Thread.currentThread().interrupt()
        throw IllegalStateException("Interrupted while starting ScreenCaptureForegroundService.", interrupted)
      }

      val error: Throwable?
      synchronized(syncLock) {
        error = startError
        if (readyLatch === latch) {
          readyLatch = null
        }
      }

      if (error != null) {
        throw error
      }
      if (!completed) {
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
