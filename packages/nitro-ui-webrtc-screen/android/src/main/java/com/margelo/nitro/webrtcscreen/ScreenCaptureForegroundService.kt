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
      stopForeground(STOP_FOREGROUND_REMOVE)
      stopSelf()
      return START_NOT_STICKY
    }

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
    return START_NOT_STICKY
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

    fun start(context: Context) {
      val intent = Intent(context, ScreenCaptureForegroundService::class.java).apply {
        action = ACTION_START
      }
      try {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
          context.startForegroundService(intent)
        } else {
          context.startService(intent)
        }
      } catch (_: Throwable) {
        // Host app may manage its own foreground service or omit manifest registration.
      }
    }

    fun stop(context: Context) {
      val intent = Intent(context, ScreenCaptureForegroundService::class.java).apply {
        action = ACTION_STOP
      }
      try {
        context.startService(intent)
      } catch (_: Throwable) {
        // Ignore if not running.
      }
    }
  }
}
