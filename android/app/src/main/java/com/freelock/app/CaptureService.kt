package com.freelock.app

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.graphics.Bitmap
import android.graphics.PixelFormat
import android.hardware.display.DisplayManager
import android.hardware.display.VirtualDisplay
import android.media.ImageReader
import android.media.projection.MediaProjection
import android.media.projection.MediaProjectionManager
import android.os.Build
import android.os.Handler
import android.os.HandlerThread
import android.os.IBinder
import android.os.SystemClock
import android.util.DisplayMetrics
import android.view.WindowManager
import androidx.core.app.NotificationCompat
import androidx.core.app.ServiceCompat
import java.io.ByteArrayOutputStream
import kotlin.math.max
import kotlin.math.min

/** Captures the screen (after the owner tapped "Start now") and streams JPEG frames through FreeLockService. */
class CaptureService : Service() {
    companion object {
        @Volatile var running = false
        @Volatile var pending = false
    }

    private var proj: MediaProjection? = null
    private var vd: VirtualDisplay? = null
    private var reader: ImageReader? = null
    private var thread: HandlerThread? = null
    private var h: Handler? = null
    private var last: ByteArray? = null
    private var lastAt = 0L
    private var scheduled = false
    private var w = 0
    private var hh = 0

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        pending = true
        val code = intent?.getIntExtra("code", 0) ?: 0
        @Suppress("DEPRECATION")
        val data: Intent? = if (Build.VERSION.SDK_INT >= 33) intent?.getParcelableExtra("data", Intent::class.java) else intent?.getParcelableExtra("data")
        val nm = getSystemService(NotificationManager::class.java)
        if (Build.VERSION.SDK_INT >= 26) nm.createNotificationChannel(NotificationChannel("cap", "Screen sharing", NotificationManager.IMPORTANCE_LOW))
        val n: Notification = NotificationCompat.Builder(this, "cap").setSmallIcon(android.R.drawable.ic_menu_view)
            .setContentTitle("FreeLock: your screen is being shared").setContentText("Open FreeLock and press Disconnect to stop").setOngoing(true).build()
        ServiceCompat.startForeground(this, 2, n, if (Build.VERSION.SDK_INT >= 29) ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION else 0)
        if (data == null) { pending = false; stopSelf(); return START_NOT_STICKY }
        try { begin(code, data) } catch (e: Exception) { pending = false; stopSelf() }
        return START_NOT_STICKY
    }

    private fun begin(code: Int, data: Intent) {
        val mpm = getSystemService(Context.MEDIA_PROJECTION_SERVICE) as MediaProjectionManager
        val p = mpm.getMediaProjection(code, data)
        proj = p
        p.registerCallback(object : MediaProjection.Callback() { override fun onStop() { stopSelf() } }, null)

        val wm = getSystemService(Context.WINDOW_SERVICE) as WindowManager
        val dpi = resources.displayMetrics.densityDpi
        var rw: Int; var rh: Int
        if (Build.VERSION.SDK_INT >= 30) { val b = wm.maximumWindowMetrics.bounds; rw = b.width(); rh = b.height() }
        else { val dm = DisplayMetrics(); @Suppress("DEPRECATION") wm.defaultDisplay.getRealMetrics(dm); rw = dm.widthPixels; rh = dm.heightPixels }
        val scale = min(1f, 1000f / max(rw, rh))
        w = max(2, (rw * scale).toInt()); hh = max(2, (rh * scale).toInt())

        thread = HandlerThread("freelock-capture").also { it.start() }
        val handler = Handler(thread!!.looper); h = handler
        val r = ImageReader.newInstance(w, hh, PixelFormat.RGBA_8888, 2); reader = r
        vd = p.createVirtualDisplay("freelock", w, hh, dpi, DisplayManager.VIRTUAL_DISPLAY_FLAG_AUTO_MIRROR, r.surface, null, null)
        r.setOnImageAvailableListener({ rd ->
            val wait = 40 - (SystemClock.uptimeMillis() - lastAt)
            if (wait > 0) { if (!scheduled) { scheduled = true; handler.postDelayed({ scheduled = false; grab(rd) }, wait) } } else grab(rd)
        }, handler)
        running = true; pending = false
        handler.postDelayed(object : Runnable {   // static screen: re-send the last frame every second so new viewers see it
            override fun run() {
                val l = last
                if (l != null && SystemClock.uptimeMillis() - lastAt >= 1000) { lastAt = SystemClock.uptimeMillis(); FreeLockService.instance?.sendFrame(l) }
                handler.postDelayed(this, 1000)
            }
        }, 1000)
    }

    private fun grab(r: ImageReader) {
        val img = runCatching { r.acquireLatestImage() }.getOrNull() ?: return
        try {
            val p = img.planes[0]
            val padding = p.rowStride - p.pixelStride * w
            val bmp = Bitmap.createBitmap(w + padding / p.pixelStride, hh, Bitmap.Config.ARGB_8888)
            bmp.copyPixelsFromBuffer(p.buffer)
            val crop = if (bmp.width != w) Bitmap.createBitmap(bmp, 0, 0, w, hh) else bmp
            val out = ByteArrayOutputStream()
            crop.compress(Bitmap.CompressFormat.JPEG, 45, out)
            if (crop !== bmp) crop.recycle()
            bmp.recycle()
            val bytes = out.toByteArray()
            val same = last != null && last!!.contentEquals(bytes)       // screen did not change: send nothing (faster, saves data)
            last = bytes; lastAt = SystemClock.uptimeMillis()
            if (!same) FreeLockService.instance?.sendFrame(bytes)
        } finally { img.close() }
    }

    override fun onDestroy() {
        running = false; pending = false
        h?.removeCallbacksAndMessages(null)
        try { vd?.release() } catch (e: Exception) {}
        try { reader?.close() } catch (e: Exception) {}
        try { proj?.stop() } catch (e: Exception) {}
        thread?.quitSafely()
        super.onDestroy()
    }
}
