package com.freelock.app

import android.accessibilityservice.AccessibilityService
import android.accessibilityservice.GestureDescription
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.app.KeyguardManager
import android.graphics.Bitmap
import android.graphics.Path
import android.view.Display
import java.io.ByteArrayOutputStream
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.util.DisplayMetrics
import android.view.WindowManager
import android.view.accessibility.AccessibilityEvent
import android.view.accessibility.AccessibilityNodeInfo
import android.view.inputmethod.InputMethodManager
import org.json.JSONObject
import kotlin.math.hypot

/** Remote control (tap / swipe / type / back / home) and locking of apps, folders and websites, via Android's Accessibility API.
 *  Locking runs fully on the phone: it keeps working while the screen is off, offline, and after a restart (Android restarts this service by itself). */
class ControlService : AccessibilityService() {
    companion object { @Volatile var instance: ControlService? = null }

    private val main = Handler(Looper.getMainLooper())
    private var down = false
    private var dx = 0f; private var dy = 0f; private var dt = 0L
    private val labels = HashMap<String, String>()
    private var overlay: LockOverlay? = null
    private val temp = HashMap<String, Long>()         // "kind|name" -> time until the manager opened it
    private val allowed = HashMap<String, Long>()      // item -> time until it stays open after the right code
    private var current = ""
    private var lastScan = 0L
    private var imePkgs: Set<String> = emptySet()
    private var rules: JSONObject = JSONObject()
    private val screenOff = object : BroadcastReceiver() { override fun onReceive(c: Context, i: Intent) { allowed.clear(); overlay?.hide() } }

    override fun onServiceConnected() {
        instance = this
        overlay = LockOverlay(this)
        policyChanged()
        imePkgs = runCatching { (getSystemService(Context.INPUT_METHOD_SERVICE) as InputMethodManager).enabledInputMethodList.map { it.packageName }.toSet() }.getOrDefault(emptySet())
        runCatching { registerReceiver(screenOff, IntentFilter(Intent.ACTION_SCREEN_OFF)) }
        if (Prefs.devId(this).isNotEmpty()) runCatching { FreeLockService.start(this) }      // after a reboot Android starts this first: bring the connection up too
        State.onChange?.invoke()
        FreeLockService.instance?.reportProt()
    }
    override fun onUnbind(intent: Intent?): Boolean { instance = null; shotsOn = false; FreeLockService.instance?.let { s -> main.postDelayed({ s.reportProt() }, 500) }; runCatching { unregisterReceiver(screenOff) }; overlay?.hide(); return super.onUnbind(intent) }
    override fun onInterrupt() {}

    fun policyChanged() {
        rules = runCatching { JSONObject(Prefs.policy(this)) }.getOrDefault(JSONObject()); labels.clear()
        main.post { if (current.isNotEmpty() && needsLock(current)) lockScreen(label(current).ifEmpty { current }, current) }   // an app that is open right now gets locked at once
    }

    // ---------- locking ----------
    private fun onNames(kind: String): List<String> {
        val a = rules.optJSONArray(kind) ?: return emptyList()
        return (0 until a.length()).mapNotNull { a.optJSONObject(it) }.filter { it.optBoolean("on") }.map { it.optString("n").trim() }.filter { it.isNotEmpty() }
    }

    /** The manager opens an item for a while (from the website): no code asked on this phone. */
    fun allow(kind: String, n: String, secs: Long) { temp["$kind|${n.lowercase()}"] = System.currentTimeMillis() + secs * 1000; main.post { overlay?.hide() } }
    private fun tempOpen(kind: String, name: String) = (temp["$kind|${name.lowercase()}"] ?: 0L) > System.currentTimeMillis()
    private fun tempApp(pkg: String): Boolean {
        val now = System.currentTimeMillis(); val p = pkg.lowercase()
        return temp.any { (k, until) -> until > now && k.startsWith("apps|") && k.removePrefix("apps|").removeSuffix(".exe").let { n -> p == n || label(pkg) == n || (!n.contains('.') && p.split('.').contains(n)) } }
    }
    private fun needsLock(pkg: String) = isBlockedApp(pkg) && !isOpen(pkg) && !tempApp(pkg)

    private fun isOpen(key: String) = (allowed[key] ?: 0L) > System.currentTimeMillis()

    override fun onAccessibilityEvent(e: AccessibilityEvent?) {
        if (e == null) return
        val pkg = e.packageName?.toString() ?: return
        if (pkg == packageName || pkg == "com.android.systemui" || pkg in imePkgs) return
        if (e.eventType == AccessibilityEvent.TYPE_WINDOW_STATE_CHANGED) {
            if (pkg != current) {                                          // we left an app: it stays open for the "ask again" time chosen on the website (default 15 s), then locks again
                if (current.isNotEmpty()) allowed.keys.filter { it == current || it.startsWith("$current|") }.forEach { allowed[it] = System.currentTimeMillis() + LockCode.relock(this) * 1000 }
                current = pkg
            }
            if (tamper(pkg)) lockScreen("FreeLock protection", "tamper", 120_000L)
            else if (needsLock(pkg)) lockScreen(label(pkg).ifEmpty { pkg }, pkg)
            else scan(pkg, true)
        } else if (e.eventType == AccessibilityEvent.TYPE_WINDOW_CONTENT_CHANGED) {
            val now = SystemClock.uptimeMillis()
            if (now - lastScan < 600) return
            lastScan = now
            if (tamper(pkg)) lockScreen("FreeLock protection", "tamper", 120_000L)
            else if (needsLock(pkg)) lockScreen(label(pkg).ifEmpty { pkg }, pkg) else scan(pkg, false)
        }
    }

    private fun lockScreen(title: String, key: String, openMs: Long = Long.MAX_VALUE) {
        val o = overlay ?: return
        if (o.showing) return
        o.show(title, onUnlocked = { allowed[key] = if (openMs == Long.MAX_VALUE) openMs else System.currentTimeMillis() + openMs }, onClose = { performGlobalAction(GLOBAL_ACTION_HOME) })
    }

    // ---------- always-on protection: FreeLock protects itself ----------
    /** With "Always-on protection" ON, the screens that could switch FreeLock off (its Settings page, the Accessibility list, Uninstall / Force stop dialogs)
     *  ask for the lock code first. Whoever does not know the code is sent back to the home screen. */
    private val guarded = listOf("com.android.settings", "packageinstaller", "securitycenter", "com.samsung.android.lool", "com.samsung.android.sm", "coloros.safecenter", "oplus.battery", "systemmanager", "phonemanager", "com.vivo.permissionmanager", "iqoo.secure")
    private fun tamper(pkg: String): Boolean {
        if (!LockCode.always(this) || LockCode.cfg(this) == null || isOpen("tamper")) return false
        val p = pkg.lowercase()
        if (guarded.none { p.contains(it) }) return false
        val me = label(packageName).ifEmpty { "freelock" }
        val root = rootInActiveWindow ?: return false
        return nodes(root, 250).any { n -> n.text?.toString()?.lowercase()?.contains(me) == true || n.contentDescription?.toString()?.lowercase()?.contains(me) == true }
    }

    private fun label(pkg: String): String = labels.getOrPut(pkg) {
        try { packageManager.getApplicationLabel(packageManager.getApplicationInfo(pkg, 0)).toString().lowercase() } catch (e: Exception) { "" }
    }

    private fun isBlockedApp(pkg: String): Boolean {
        val p = pkg.lowercase()
        for (raw in onNames("apps")) {
            val n = raw.lowercase().removeSuffix(".exe")
            if (p == n || label(pkg) == n || (!n.contains('.') && p.split('.').contains(n))) return true
        }
        return false
    }

    /** Websites (browser address bar) and folders (file manager screens). Best effort: reads what the screen shows. */
    private fun scan(pkg: String, force: Boolean) {
        val sites = onNames("sites"); val folders = onNames("folders")
        if (sites.isEmpty() && folders.isEmpty()) return
        val isBrowser = listOf("chrome", "firefox", "browser", "opera", "brave", "emmx", "sbrowser", "duckduckgo", "vivaldi").any { pkg.contains(it) }
        val isFiles = listOf("documentsui", "filemanager", "myfiles", "nbu.files", "fileexplorer", "explorer", "files").any { pkg.contains(it) }
        if (!isBrowser && !isFiles) return
        val root = rootInActiveWindow ?: return
        if (isBrowser && sites.isNotEmpty()) {
            val url = findUrl(root)?.lowercase()
            if (url != null) sites.firstOrNull { url.contains(it.lowercase()) }?.let { s ->
                if (!isOpen("$pkg|site:$s") && !tempOpen("sites", s)) lockScreen("This website has been closed\n$s", "$pkg|site:$s")
                return
            }
        }
        if (isFiles && folders.isNotEmpty()) {
            val names = folders.associateBy { it.replace('\\', '/').trimEnd('/').substringAfterLast('/').lowercase() }
            val hit = findText(root) { t -> names.containsKey(t.lowercase()) }
            if (hit != null) { val f = names[hit.lowercase()]!!; if (!isOpen("$pkg|dir:$f") && !tempOpen("folders", f)) lockScreen(f, "$pkg|dir:$f") }
        }
    }

    private fun nodes(root: AccessibilityNodeInfo, limit: Int = 350): List<AccessibilityNodeInfo> {
        val out = ArrayList<AccessibilityNodeInfo>(); val q = ArrayDeque<AccessibilityNodeInfo>(); q.add(root)
        while (q.isNotEmpty() && out.size < limit) {
            val n = q.removeFirst(); out.add(n)
            for (i in 0 until n.childCount) n.getChild(i)?.let { q.add(it) }
        }
        return out
    }

    private fun findUrl(root: AccessibilityNodeInfo): String? =
        nodes(root).firstOrNull { (it.viewIdResourceName ?: "").lowercase().let { id -> id.contains("url") || id.contains("location_bar") } && !it.text.isNullOrBlank() }?.text?.toString()

    private fun findText(root: AccessibilityNodeInfo, ok: (String) -> Boolean): String? =
        nodes(root).mapNotNull { it.text?.toString()?.trim() }.firstOrNull { it.isNotEmpty() && ok(it) }

    // ---------- remote input (messages relayed from the viewer) ----------
    private fun size(): Pair<Int, Int> {
        val wm = getSystemService(Context.WINDOW_SERVICE) as WindowManager
        if (Build.VERSION.SDK_INT >= 30) { val b = wm.maximumWindowMetrics.bounds; return b.width() to b.height() }
        val dm = DisplayMetrics(); @Suppress("DEPRECATION") wm.defaultDisplay.getRealMetrics(dm); return dm.widthPixels to dm.heightPixels
    }

    fun handle(m: JSONObject) {
        val (sw, sh) = size()
        val x = (m.optDouble("x", 0.0).coerceIn(0.0, 1.0) * sw).toFloat()
        val y = (m.optDouble("y", 0.0).coerceIn(0.0, 1.0) * sh).toFloat()
        when (m.optString("t")) {
            "down" -> if (m.optInt("b", 0) == 2) main.post { performGlobalAction(GLOBAL_ACTION_BACK) } else { down = true; dx = x; dy = y; dt = SystemClock.uptimeMillis() }
            "up" -> if (down) {
                down = false
                val dur = SystemClock.uptimeMillis() - dt
                if (hypot(x - dx, y - dy) < 24f) gesture(dx, dy, dx, dy, if (dur > 600) 700 else 60)
                else gesture(dx, dy, x, y, dur.coerceIn(80, 1500))
            }
            "wheel" -> { val d = m.optDouble("dy", 0.0); val s = if (d > 0) -1f else 1f; gesture(sw / 2f, sh * 0.5f, sw / 2f, sh * 0.5f + s * sh * 0.3f, 250) }
            "nav" -> main.post {
                when (m.optString("a")) {
                    "back" -> performGlobalAction(GLOBAL_ACTION_BACK)
                    "home" -> performGlobalAction(GLOBAL_ACTION_HOME)
                    "recents" -> performGlobalAction(GLOBAL_ACTION_RECENTS)
                }
            }
            "key" -> if (m.optBoolean("down")) {
                val k = m.optString("k")
                when {
                    k == "Escape" -> main.post { performGlobalAction(GLOBAL_ACTION_BACK) }
                    k == "Backspace" -> editText { it.dropLast(1) }
                    k == "Enter" -> main.post { enter() }
                    k.length == 1 -> editText { it + k }
                }
            }
            "type" -> { val t = m.optString("text"); if (t.isNotEmpty()) editText { it + t } }
            "uninstall_self" -> main.post {
                runCatching { startActivity(Intent(Intent.ACTION_DELETE, android.net.Uri.parse("package:$packageName")).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) }
            }
            "uninstall" -> main.post {
                val p = m.optString("p")
                if (p.isNotEmpty() && p != packageName) runCatching {
                    startActivity(Intent(Intent.ACTION_DELETE, android.net.Uri.parse("package:$p")).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
                }
            }
            "launch" -> launchApp(m.optString("p"), m.optString("n"))
            "wake" -> wake()
        }
    }

    // ---------- reaching a sleeping / pocketed phone ----------
    /** Turns the screen on and swipes the lock screen up, so the manager sees the PIN pad (or the home screen when the phone has no screen lock). */
    fun wake() {
        FreeLockService.instance?.wakeScreen()
        main.postDelayed({
            if ((getSystemService(Context.KEYGUARD_SERVICE) as KeyguardManager).isKeyguardLocked) {
                val (sw, sh) = size(); gesture(sw / 2f, sh * 0.85f, sw / 2f, sh * 0.25f, 300)
            }
        }, 700)
    }

    /** Opens one app on the phone (from the website's app list), wherever the phone is. A locked app still asks for the code unless the manager opened it for a while. */
    fun launchApp(pkgIn: String, name: String) {
        wake()
        val pm = packageManager
        var pkg = pkgIn
        if (pkg.isEmpty() || pm.getLaunchIntentForPackage(pkg) == null) {
            pkg = runCatching { pm.queryIntentActivities(Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LAUNCHER), 0).firstOrNull { it.loadLabel(pm).toString().equals(name, true) }?.activityInfo?.packageName }.getOrNull() ?: ""
        }
        val i = if (pkg.isNotEmpty()) pm.getLaunchIntentForPackage(pkg) else null
        val ok = i != null && runCatching { startActivity(i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_RESET_TASK_IF_NEEDED)); true }.getOrDefault(false)
        FreeLockService.instance?.tell(JSONObject().put("t", "launched").put("n", name).put("ok", ok).put("msg", if (ok) "" else "Android blocked opening it. On the phone: FreeLock > allow \"Display over other apps\"."))
    }

    // ---------- screen without the "Start now" popup (Android 11+) ----------
    // The accessibility service can take screenshots by itself, so a manager can look at the phone when nobody is there to tap Start now.
    @Volatile private var shotsOn = false
    private var lastShot: ByteArray? = null
    fun startShots(): Boolean { if (Build.VERSION.SDK_INT < 30) return false; if (!shotsOn) { shotsOn = true; shotLoop() }; return true }
    fun stopShots() { shotsOn = false; lastShot = null }
    private fun shotLoop() {
        if (!shotsOn || Build.VERSION.SDK_INT < 30) return
        if (CaptureService.running) { main.postDelayed({ shotLoop() }, 1000); return }
        runCatching {
            takeScreenshot(Display.DEFAULT_DISPLAY, mainExecutor, object : TakeScreenshotCallback {
                override fun onSuccess(r: ScreenshotResult) {
                    Thread {
                        try {
                            val hb = r.hardwareBuffer
                            val hw = Bitmap.wrapHardwareBuffer(hb, r.colorSpace)
                            val soft = hw?.copy(Bitmap.Config.ARGB_8888, false); hw?.recycle(); hb.close()
                            if (soft != null) {
                                val k = minOf(1f, 1000f / maxOf(soft.width, soft.height))
                                val small = if (k < 1f) Bitmap.createScaledBitmap(soft, (soft.width * k).toInt().coerceAtLeast(2), (soft.height * k).toInt().coerceAtLeast(2), true) else soft
                                val out = ByteArrayOutputStream(); small.compress(Bitmap.CompressFormat.JPEG, 45, out)
                                if (small !== soft) small.recycle(); soft.recycle()
                                val b = out.toByteArray()
                                if (lastShot == null || !lastShot!!.contentEquals(b)) { lastShot = b; FreeLockService.instance?.sendFrame(b) }
                            }
                        } catch (e: Throwable) { }
                        main.postDelayed({ shotLoop() }, 350)
                    }.start()
                }
                override fun onFailure(errorCode: Int) { main.postDelayed({ shotLoop() }, 1200) }
            })
        }.onFailure { main.postDelayed({ shotLoop() }, 2000) }
    }

    private fun gesture(x1: Float, y1: Float, x2: Float, y2: Float, ms: Long) {
        val path = Path().apply { moveTo(x1, y1); if (x1 != x2 || y1 != y2) lineTo(x2, y2) }
        val g = GestureDescription.Builder().addStroke(GestureDescription.StrokeDescription(path, 0, ms)).build()
        main.post { dispatchGesture(g, null, null) }
    }

    private fun editText(f: (String) -> String) = main.post {
        val n = rootInActiveWindow?.findFocus(AccessibilityNodeInfo.FOCUS_INPUT) ?: return@post
        var cur = n.text?.toString() ?: ""
        if (Build.VERSION.SDK_INT >= 26 && n.isShowingHintText) cur = ""
        val b = Bundle(); b.putCharSequence(AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE, f(cur))
        n.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT, b)
    }

    private fun enter() {
        if (Build.VERSION.SDK_INT >= 30) {
            val n = rootInActiveWindow?.findFocus(AccessibilityNodeInfo.FOCUS_INPUT) ?: return
            n.performAction(AccessibilityNodeInfo.AccessibilityAction.ACTION_IME_ENTER.id)
        }
    }
}
