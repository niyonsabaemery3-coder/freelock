package com.freelock.app

import android.accessibilityservice.AccessibilityService
import android.accessibilityservice.GestureDescription
import android.content.Context
import android.graphics.Path
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.util.DisplayMetrics
import android.view.WindowManager
import android.view.accessibility.AccessibilityEvent
import android.view.accessibility.AccessibilityNodeInfo
import android.widget.Toast
import org.json.JSONObject
import kotlin.math.hypot

/** Remote control (tap / swipe / type / back / home) and app locking, via Android's Accessibility API. */
class ControlService : AccessibilityService() {
    companion object { @Volatile var instance: ControlService? = null }

    private val main = Handler(Looper.getMainLooper())
    private var down = false
    private var dx = 0f; private var dy = 0f; private var dt = 0L
    private val labels = HashMap<String, String>()

    override fun onServiceConnected() { instance = this; State.onChange?.invoke() }
    override fun onUnbind(intent: android.content.Intent?): Boolean { instance = null; return super.onUnbind(intent) }
    override fun onInterrupt() {}

    // ---------- app locking ----------
    override fun onAccessibilityEvent(e: AccessibilityEvent?) {
        if (e == null || e.eventType != AccessibilityEvent.TYPE_WINDOW_STATE_CHANGED) return
        val pkg = e.packageName?.toString() ?: return
        if (pkg == packageName || pkg == "com.android.systemui") return
        if (isBlocked(pkg)) {
            performGlobalAction(GLOBAL_ACTION_HOME)
            Toast.makeText(this, "This app is locked by FreeLock", Toast.LENGTH_SHORT).show()
        }
    }

    private fun label(pkg: String): String = labels.getOrPut(pkg) {
        try { packageManager.getApplicationLabel(packageManager.getApplicationInfo(pkg, 0)).toString().lowercase() } catch (e: Exception) { "" }
    }

    private fun isBlocked(pkg: String): Boolean {
        val arr = runCatching { JSONObject(Prefs.policy(this)).optJSONArray("apps") }.getOrNull() ?: return false
        val p = pkg.lowercase()
        for (i in 0 until arr.length()) {
            val o = arr.optJSONObject(i) ?: continue
            if (!o.optBoolean("on")) continue
            val n = o.optString("n").trim().lowercase().removeSuffix(".exe")
            if (n.isEmpty()) continue
            if (p == n || label(pkg) == n || (!n.contains('.') && p.split('.').contains(n))) return true
        }
        return false
    }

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
        }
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
