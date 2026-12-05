package com.freelock.app

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import androidx.core.app.NotificationCompat
import androidx.core.app.ServiceCompat
import androidx.core.content.ContextCompat
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import okio.ByteString.Companion.toByteString
import org.json.JSONObject
import java.util.concurrent.TimeUnit

/** Keeps the phone connected to the FreeLock server, receives requests, relays screen + control. */
class FreeLockService : Service() {
    companion object {
        @Volatile var instance: FreeLockService? = null
        const val ACTION_CANCEL = "com.freelock.app.CANCEL"
        fun start(c: Context) = ContextCompat.startForegroundService(c, Intent(c, FreeLockService::class.java))
    }

    private var ws: WebSocket? = null
    private var stopped = false
    private var prompted = false
    private val handler = Handler(Looper.getMainLooper())
    private val client = OkHttpClient.Builder().pingInterval(20, TimeUnit.SECONDS).readTimeout(0, TimeUnit.MILLISECONDS).build()

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onCreate() {
        super.onCreate()
        instance = this
        val nm = getSystemService(NotificationManager::class.java)
        if (Build.VERSION.SDK_INT >= 26) {
            nm.createNotificationChannel(NotificationChannel("svc", "FreeLock running", NotificationManager.IMPORTANCE_LOW))
            nm.createNotificationChannel(NotificationChannel("req", "Connection requests", NotificationManager.IMPORTANCE_HIGH))
        }
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        val open = PendingIntent.getActivity(this, 0, Intent(this, MainActivity::class.java), PendingIntent.FLAG_IMMUTABLE)
        val n = NotificationCompat.Builder(this, "svc").setSmallIcon(android.R.drawable.ic_lock_lock)
            .setContentTitle("FreeLock is running").setContentText("This phone can be managed with its ID").setOngoing(true).setContentIntent(open).build()
        ServiceCompat.startForeground(this, 1, n, if (Build.VERSION.SDK_INT >= 34) ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE else 0)
        stopped = false
        if (ws == null) connect()
        return START_STICKY
    }

    private fun connect() {
        if (stopped) return
        val id = Prefs.devId(this); val key = Prefs.key(this)
        if (id.isEmpty()) return
        State.update("Connecting...", 0)
        val url = Prefs.server(this).replaceFirst("http", "ws") + "/ws"
        ws = client.newWebSocket(Request.Builder().url(url).build(), object : WebSocketListener() {
            override fun onOpen(webSocket: WebSocket, response: Response) {
                webSocket.send(JSONObject().put("t", "auth").put("role", "agent").put("id", id).put("key", key)
                    .put("approve", Prefs.approve(this@FreeLockService)).toString())
                State.update("Online - ready for connections", 0)
            }
            override fun onMessage(webSocket: WebSocket, text: String) { onMsg(text) }
            override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) { closed(webSocket) }
            override fun onClosed(webSocket: WebSocket, code: Int, reason: String) { closed(webSocket) }
        })
    }

    private fun closed(w: WebSocket) {
        if (w !== ws) return
        ws = null
        State.update("Connection lost - retrying...", 0)
        stopCapture()
        if (!stopped) handler.postDelayed({ if (ws == null) connect() }, 3000)
    }

    private fun onMsg(text: String) {
        val m = try { JSONObject(text) } catch (e: Exception) { return }
        when (m.optString("t")) {
            "policy" -> Prefs.setPolicy(this, m.optJSONObject("policy")?.toString() ?: "{}")
            "viewers" -> {
                val n = m.optInt("n")
                if (n > 0) {
                    State.update("Connected: someone is viewing this phone", n)
                    // Connected with the secret key: Android still needs a tap on the system "Start now" dialog.
                    if (!CaptureService.running && !CaptureService.pending && !prompted) {
                        prompted = true
                        notifyAction(11, "Someone connected with your secret key", "Tap to start sharing your screen",
                            Intent(this, RequestActivity::class.java).putExtra("mode", "capture").putExtra("ip", "?"))
                    }
                } else {
                    prompted = false
                    State.update("Online - ready for connections", 0)
                    stopCapture()
                }
            }
            "request" -> {
                val rid = m.optString("rid"); val ip = m.optString("ip", "?")
                notifyAction(10, "Someone wants to connect", "From $ip - tap to Accept or Deny",
                    Intent(this, RequestActivity::class.java).putExtra("mode", "request").putExtra("rid", rid).putExtra("ip", ip).putExtra("keyed", m.optBoolean("keyed")))
            }
            "cancel" -> {
                getSystemService(NotificationManager::class.java).cancel(10)
                sendBroadcast(Intent(ACTION_CANCEL).setPackage(packageName).putExtra("rid", m.optString("rid")))
            }
            "error" -> { stopped = true; State.update(m.optString("msg", "Error"), 0) }
            else -> ControlService.instance?.handle(m)
        }
    }

    private fun notifyAction(id: Int, title: String, text: String, i: Intent) {
        i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP)
        val pi = PendingIntent.getActivity(this, id, i, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
        val n = NotificationCompat.Builder(this, "req").setSmallIcon(android.R.drawable.ic_lock_lock).setContentTitle(title).setContentText(text)
            .setPriority(NotificationCompat.PRIORITY_MAX).setCategory(NotificationCompat.CATEGORY_CALL).setAutoCancel(true)
            .setFullScreenIntent(pi, true).setContentIntent(pi).build()
        getSystemService(NotificationManager::class.java).notify(id, n)
        try { startActivity(i) } catch (e: Exception) { /* blocked in background: the notification does the job */ }
    }

    private fun stopCapture() { stopService(Intent(this, CaptureService::class.java)) }

    fun answer(rid: String, ok: Boolean) {
        getSystemService(NotificationManager::class.java).cancel(10)
        ws?.send(JSONObject().put("t", "answer").put("rid", rid).put("ok", ok).toString())
    }
    fun end() { ws?.send(JSONObject().put("t", "end").toString()); stopCapture() }
    fun setApprove(on: Boolean) { Prefs.setApprove(this, on); ws?.send(JSONObject().put("t", "cfg").put("approve", on).toString()) }
    fun sendFrame(b: ByteArray) { val w = ws ?: return; if (w.queueSize() < 2_000_000) w.send(b.toByteString(0, b.size)) }

    override fun onDestroy() {
        stopped = true; instance = null
        ws?.close(1000, null); ws = null
        super.onDestroy()
    }
}
