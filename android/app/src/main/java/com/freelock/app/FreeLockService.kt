package com.freelock.app

import android.app.AlarmManager
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.net.ConnectivityManager
import android.net.Network
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.PowerManager
import androidx.core.app.NotificationCompat
import androidx.core.app.ServiceCompat
import androidx.core.content.ContextCompat
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import okio.ByteString.Companion.toByteString
import org.json.JSONArray
import org.json.JSONObject
import android.os.Environment
import android.provider.Settings
import java.util.concurrent.TimeUnit

/** Keeps the phone connected to the FreeLock server, receives requests, relays screen + control.
 *  Starts at boot, restarts itself, reconnects the moment the network returns. Lock rules are saved on the phone, so locking works offline and while the screen is off. */
class FreeLockService : Service() {
    companion object {
        @Volatile var instance: FreeLockService? = null
        const val ACTION_CANCEL = "com.freelock.app.CANCEL"
        fun start(c: Context) = ContextCompat.startForegroundService(c, Intent(c, FreeLockService::class.java))
    }

    private var ws: WebSocket? = null
    private var stopped = false
    private var prompted = false
    private var iconsSent = false
    private var tries = 0
    private var wake: PowerManager.WakeLock? = null
    private var alive: PowerManager.WakeLock? = null
    private var wifi: android.net.wifi.WifiManager.WifiLock? = null
    private val handler = Handler(Looper.getMainLooper())
    private val client = OkHttpClient.Builder().pingInterval(25, TimeUnit.SECONDS).connectTimeout(15, TimeUnit.SECONDS).readTimeout(0, TimeUnit.MILLISECONDS).build()
    private val net = object : ConnectivityManager.NetworkCallback() {
        override fun onAvailable(network: Network) { handler.post { if (ws == null && !stopped) { tries = 0; connect() } } }
    }

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onCreate() {
        super.onCreate()
        instance = this
        val nm = getSystemService(NotificationManager::class.java)
        if (Build.VERSION.SDK_INT >= 26) {
            nm.createNotificationChannel(NotificationChannel("svc", "FreeLock running", NotificationManager.IMPORTANCE_MIN))
            nm.createNotificationChannel(NotificationChannel("req", "Connection requests", NotificationManager.IMPORTANCE_HIGH))
        }
        runCatching { (getSystemService(Context.CONNECTIVITY_SERVICE) as ConnectivityManager).registerDefaultNetworkCallback(net) }
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        val open = PendingIntent.getActivity(this, 0, Intent(this, MainActivity::class.java), PendingIntent.FLAG_IMMUTABLE)
        val n = NotificationCompat.Builder(this, "svc").setSmallIcon(android.R.drawable.ic_lock_lock)
            .setContentTitle("FreeLock is protecting this phone").setOngoing(true).setContentIntent(open).setPriority(NotificationCompat.PRIORITY_MIN).build()
        ServiceCompat.startForeground(this, 1, n, if (Build.VERSION.SDK_INT >= 34) ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE else 0)
        stopped = false
        applyKeepAlive()
        if (ws == null) connect()
        Watchdog.schedule(this)
        return START_STICKY
    }

    /** Called by the watchdog: if the socket silently died while the phone slept, reconnect now. */
    fun ensureConnected() { applyKeepAlive(); handler.post { if (ws == null && !stopped) { tries = 0; connect() } }; reportProt() }

    /** Is protection really working on this phone? Tells the website (so the manager sees "Protection OFF"), and with always-on protection nags the person until it is fixed. */
    fun reportProt() {
        val issues = ArrayList<String>()
        if (LockCode.cfg(this) == null) issues.add("No lock code set")
        if (ControlService.instance == null) issues.add("Accessibility is OFF")
        if (!(getSystemService(Context.POWER_SERVICE) as PowerManager).isIgnoringBatteryOptimizations(packageName)) issues.add("Battery saver may stop FreeLock")
        runCatching { ws?.send(JSONObject().put("t", "prot").put("kind", "apk").put("ver", Updater.installed(this)).put("ok", issues.none { it != "Battery saver may stop FreeLock" }).put("issues", JSONArray(issues)).toString()) }
        val nm = getSystemService(NotificationManager::class.java)
        if (ControlService.instance == null && LockCode.always(this)) {
            val i = Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            val pi = PendingIntent.getActivity(this, 20, i, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
            nm.notify(20, NotificationCompat.Builder(this, "req").setSmallIcon(android.R.drawable.ic_lock_lock).setContentTitle("Protection is OFF")
                .setContentText("Tap and turn on Accessibility > FreeLock").setPriority(NotificationCompat.PRIORITY_MAX).setOngoing(true).setContentIntent(pi).build())
        } else nm.cancel(20)
    }

    /** Keeps the CPU and the Wi-Fi radio awake while the screen is off, so the connection to the server does not die in Doze and the manager can reach a phone left at home.
     *  Renewed by the watchdog. Can be switched off in the app (more battery saved, but a sleeping phone may then be unreachable). */
    @Suppress("DEPRECATION")
    fun applyKeepAlive() {
        runCatching {
            if (Prefs.keepAlive(this)) {
                if (alive == null) alive = (getSystemService(Context.POWER_SERVICE) as PowerManager).newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "freelock:alive").apply { setReferenceCounted(false) }
                alive?.acquire(6 * 3600_000L)
                if (wifi == null) wifi = (applicationContext.getSystemService(Context.WIFI_SERVICE) as android.net.wifi.WifiManager).createWifiLock(android.net.wifi.WifiManager.WIFI_MODE_FULL_HIGH_PERF, "freelock:wifi").apply { setReferenceCounted(false) }
                if (wifi?.isHeld != true) wifi?.acquire()
            } else {
                if (alive?.isHeld == true) alive?.release()
                if (wifi?.isHeld == true) wifi?.release()
            }
        }
    }

    /** Switches the screen on for a while (a manager is opening this phone). */
    @Suppress("DEPRECATION")
    fun wakeScreen() {
        runCatching {
            val w = (getSystemService(Context.POWER_SERVICE) as PowerManager).newWakeLock(PowerManager.SCREEN_BRIGHT_WAKE_LOCK or PowerManager.ACQUIRE_CAUSES_WAKEUP or PowerManager.ON_AFTER_RELEASE, "freelock:screen")
            w.acquire(20_000L)
        }
    }

    fun tell(j: JSONObject) { runCatching { ws?.send(j.toString()) } }

    private fun hold(on: Boolean) {
        runCatching {
            if (on) {
                if (wake == null) wake = (getSystemService(Context.POWER_SERVICE) as PowerManager).newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "freelock:session").apply { setReferenceCounted(false) }
                wake?.acquire(30 * 60_000L)
            } else if (wake?.isHeld == true) {
                wake?.release()
            }
            Unit
        }
    }

    private fun connect() {
        if (stopped) return
        val id = Prefs.devId(this); val key = Prefs.key(this)
        if (id.isEmpty()) return
        State.update("Connecting...", 0)
        hold(true)     // stay awake while (re)connecting; released as soon as we are online and idle
        val url = Prefs.server(this).replaceFirst("http", "ws") + "/ws"
        ws = client.newWebSocket(Request.Builder().url(url).build(), object : WebSocketListener() {
            override fun onOpen(webSocket: WebSocket, response: Response) {
                tries = 0
                webSocket.send(JSONObject().put("t", "auth").put("role", "agent").put("id", id).put("key", key).put("approve", Prefs.approve(this@FreeLockService)).put("v", 4).toString())
                State.update("Online - ready for connections", 0)
                hold(false)
                sendInventory(webSocket, false)
                reportProt()
            }
            override fun onMessage(webSocket: WebSocket, text: String) { onMsg(text) }
            override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) { closed(webSocket) }
            override fun onClosed(webSocket: WebSocket, code: Int, reason: String) { closed(webSocket) }
        })
    }

    /** App names first (small), then the real icons in pieces. Icons are sent once per start (or when the website asks), not at every reconnect. */
    private fun sendInventory(w: WebSocket, forceIcons: Boolean) {
        Thread {
            try {
                w.send(Inventory.build(this).toString())
                if (forceIcons || !iconsSent) {
                    iconsSent = true
                    for (b in Inventory.iconBatches(this, 20)) { if (!w.send(b.toString())) break; Thread.sleep(60) }
                }
            } catch (e: Throwable) {
                runCatching { w.send(JSONObject().put("t", "inv_err").put("msg", "The phone could not read its apps. Open the FreeLock app and allow everything it asks for.").toString()) }
            }
        }.start()
    }

    private fun closed(w: WebSocket) {
        if (w !== ws) return
        ws = null
        State.update("Connection lost - retrying...", 0)
        stopCapture(); hold(false)
        if (!stopped) { val wait = minOf(30_000L, 1_500L shl minOf(tries++, 5)); handler.postDelayed({ if (ws == null && !stopped) connect() }, wait) }
    }

    private fun onMsg(text: String) {
        val m = try { JSONObject(text) } catch (e: Exception) { return }
        when (m.optString("t")) {
            "policy" -> { Prefs.setPolicy(this, m.optJSONObject("policy")?.toString() ?: "{}"); ControlService.instance?.policyChanged() }
            "viewers" -> {
                val n = m.optInt("n")
                if (n > 0) {
                    hold(true)
                    State.update("Connected: someone is viewing this phone", n)
                    wakeScreen()
                    // Android 11+: the accessibility service takes the screenshots itself, so nobody has to tap "Start now" (the phone can be at home).
                    // Older phones: Android always needs a tap on its own "Start now" dialog (cannot be skipped).
                    val unattended = ControlService.instance?.startShots() == true
                    if (!unattended && !CaptureService.running && !CaptureService.pending && !prompted) {
                        prompted = true
                        notifyAction(11, "Your manager opened this phone", "Tap to start sharing your screen",
                            Intent(this, RequestActivity::class.java).putExtra("mode", "capture").putExtra("ip", "?"))
                    }
                } else {
                    prompted = false; hold(false); ControlService.instance?.stopShots()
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
            "fs" -> { val rid = m.optString("rid"); val p = m.optString("path")
                Thread {   // always answer, even when the folder cannot be read: silence is what made the website say "did not answer"
                    val r = try { if (m.optBoolean("get")) readFile(rid, p) else listDir(rid, p) } catch (e: Throwable) { JSONObject().put("t", "fsr").put("rid", rid).put("path", p).put("items", JSONArray()).put("err", "Cannot open this folder") }
                    runCatching { ws?.send(r.toString()) }
                }.start() }
            "scan" -> ws?.let { sendInventory(it, true) }
            "allow" -> ControlService.instance?.allow(m.optString("kind"), m.optString("n"), m.optLong("secs"))
            "error" -> { stopped = true; State.update(m.optString("msg", "Error"), 0) }
            else -> ControlService.instance?.handle(m)
        }
    }

    /** Storage browser for the manager: lists one folder of this phone (needs the Storage access permission). */
    private fun listDir(rid: String, path: String): JSONObject {
        val root = Environment.getExternalStorageDirectory().absolutePath
        val dir = java.io.File(when (path) { "" -> root; "~pictures" -> "$root/DCIM/Camera"; else -> path })
        val out = JSONObject().put("t", "fsr").put("rid", rid).put("path", dir.absolutePath)
        val files = dir.listFiles()
        val arr = JSONArray()
        if (files == null) out.put("err", "Cannot open this folder. Turn on Storage access in the FreeLock app on the phone.")
        else files.map { it to it.isDirectory }.sortedWith(compareBy({ !it.second }, { it.first.name.lowercase() })).take(500)
            .forEach { (f, d) -> arr.put(JSONObject().put("n", f.name).put("d", d).put("s", if (d) 0L else f.length())) }
        return out.put("items", arr)
    }

    /** One file (up to 8 MB) for the manager. The phone's user is told with a notification. */
    private fun readFile(rid: String, path: String): JSONObject {
        val f = java.io.File(path)
        val out = JSONObject().put("t", "fsr").put("rid", rid).put("path", path).put("items", JSONArray())
        if (!f.isFile || !f.canRead()) return out.put("err", "Cannot read this file")
        if (f.length() > 8L * 1024 * 1024) return out.put("err", "This file is larger than 8 MB.")
        out.put("data", android.util.Base64.encodeToString(f.readBytes(), android.util.Base64.NO_WRAP))
        val n = NotificationCompat.Builder(this, "req").setSmallIcon(android.R.drawable.stat_sys_upload_done)
            .setContentTitle("File sent to your FreeLock manager").setContentText(f.name).build()
        getSystemService(android.app.NotificationManager::class.java).notify(f.path.hashCode(), n)
        return out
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

    private fun stopCapture() { ControlService.instance?.stopShots(); stopService(Intent(this, CaptureService::class.java)) }

    fun answer(rid: String, ok: Boolean) {
        getSystemService(NotificationManager::class.java).cancel(10)
        ws?.send(JSONObject().put("t", "answer").put("rid", rid).put("ok", ok).toString())
    }
    fun end() { ws?.send(JSONObject().put("t", "end").toString()); stopCapture() }
    fun setApprove(on: Boolean) { Prefs.setApprove(this, on); ws?.send(JSONObject().put("t", "cfg").put("approve", on).toString()) }
    fun sendFrame(b: ByteArray) { val w = ws ?: return; if (w.queueSize() < 250_000) w.send(b.toByteString(0, b.size)) }

    override fun onTaskRemoved(rootIntent: Intent?) { Watchdog.schedule(this, 2_000L); super.onTaskRemoved(rootIntent) }

    override fun onDestroy() {
        stopped = true; instance = null
        runCatching { (getSystemService(Context.CONNECTIVITY_SERVICE) as ConnectivityManager).unregisterNetworkCallback(net) }
        hold(false); runCatching { if (alive?.isHeld == true) alive?.release(); if (wifi?.isHeld == true) wifi?.release() }
        ws?.close(1000, null); ws = null
        if (Prefs.devId(this).isNotEmpty()) Watchdog.schedule(this, 3_000L)     // the system stopped us: come back
        super.onDestroy()
    }
}
