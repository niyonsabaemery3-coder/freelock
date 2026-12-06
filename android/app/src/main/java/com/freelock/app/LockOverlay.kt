package com.freelock.app

import android.accessibilityservice.AccessibilityService
import android.content.Context
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.view.MotionEvent
import android.graphics.PixelFormat
import android.graphics.Typeface
import android.hardware.biometrics.BiometricPrompt
import android.os.Build
import android.os.CancellationSignal
import android.text.InputType
import android.view.Gravity
import android.view.KeyEvent
import android.view.View
import android.view.WindowManager
import android.view.inputmethod.EditorInfo
import android.widget.Button
import android.widget.EditText
import android.widget.GridLayout
import android.widget.LinearLayout
import android.widget.TextView

/** Full-screen "this is locked" screen drawn over the locked app. Asks for the PIN / password (or fingerprint) the account owner chose. */
class LockOverlay(private val svc: AccessibilityService) {
    private val wm = svc.getSystemService(Context.WINDOW_SERVICE) as WindowManager
    private var root: View? = null
    private var cancel: CancellationSignal? = null
    val showing get() = root != null
    private fun dp(v: Int) = (v * svc.resources.displayMetrics.density).toInt()

    fun show(title: String, onUnlocked: () -> Unit, onClose: () -> Unit) {
        if (root != null) return
        val cfg = LockCode.cfg(svc)
        val mode = cfg?.optString("mode") ?: "none"
        val box = LinearLayout(svc).apply {
            orientation = LinearLayout.VERTICAL; gravity = Gravity.CENTER_HORIZONTAL; setBackgroundColor(Color.parseColor("#0B1220")); setPadding(dp(24), dp(48), dp(24), dp(24))
            isFocusableInTouchMode = true
        }
        fun tv(t: String, size: Float, color: String, bold: Boolean = false) = TextView(svc).apply {
            text = t; textSize = size; setTextColor(Color.parseColor(color)); gravity = Gravity.CENTER; if (bold) setTypeface(typeface, Typeface.BOLD)
        }
        box.addView(tv("\uD83D\uDD12", 44f, "#FFFFFF"))
        box.addView(tv(title, 22f, "#FFFFFF", true).apply { setPadding(0, dp(8), 0, dp(4)) })
        val hintTv = tv(if (cfg == null) "Locked by FreeLock. Ask the person who manages this phone." else if (mode == "pin") "Enter your PIN" else if (mode == "pattern") "Draw your pattern" else "Enter your password", 15f, "#A3AEC6")
        box.addView(hintTv)
        val err = tv("", 14f, "#FF7A7A").apply { setPadding(0, dp(6), 0, dp(6)) }

        fun ok() { cancel?.cancel(); hide(); onUnlocked() }
        fun close() { cancel?.cancel(); hide(); onClose() }

        if (cfg != null && mode == "pattern") {
            box.addView(err)
            val pad = PatternView(svc) { code ->
                if (LockCode.waitSecs() > 0) err.text = "Too many tries. Wait ${LockCode.waitSecs()} s"
                else if (LockCode.attempt(svc, code)) ok() else err.text = if (LockCode.waitSecs() > 0) "Too many tries. Wait ${LockCode.waitSecs()} s" else "Wrong pattern"
            }
            box.addView(pad, LinearLayout.LayoutParams(dp(280), dp(280)).apply { topMargin = dp(8) })
        } else if (cfg != null && mode == "pin") {
            var pin = ""
            val dots = tv("", 30f, "#FFFFFF").apply { setPadding(0, dp(12), 0, dp(4)) }
            fun draw() { dots.text = if (pin.isEmpty()) " " else "\u25CF ".repeat(pin.length).trim() }
            fun submit() {
                if (pin.isEmpty()) return
                if (LockCode.waitSecs() > 0) { err.text = "Too many tries. Wait ${LockCode.waitSecs()} s"; pin = ""; draw(); return }
                if (LockCode.attempt(svc, pin)) ok() else { err.text = if (LockCode.waitSecs() > 0) "Too many tries. Wait ${LockCode.waitSecs()} s" else "Wrong PIN"; pin = ""; draw() }
            }
            box.addView(dots); box.addView(err)
            val grid = GridLayout(svc).apply { columnCount = 3 }
            fun key(label: String, bg: String, act: () -> Unit) = Button(svc).apply {
                text = label; textSize = 22f; setTextColor(Color.WHITE); setBackgroundColor(Color.parseColor(bg)); setOnClickListener { act() }
                layoutParams = GridLayout.LayoutParams().apply { width = dp(84); height = dp(64); setMargins(dp(6), dp(6), dp(6), dp(6)) }
            }
            for (n in listOf("1", "2", "3", "4", "5", "6", "7", "8", "9"))
                grid.addView(key(n, "#1B2A4A") { if (pin.length < 8) { pin += n; err.text = ""; draw(); if (pin.length >= 4 && LockCode.check(svc, pin)) ok() else if (pin.length == 8) { LockCode.failOnce(); err.text = if (LockCode.waitSecs() > 0) "Too many tries. Wait ${LockCode.waitSecs()} s" else "Wrong PIN"; pin = ""; draw() } } })
            grid.addView(key("\u232B", "#26324D") { pin = pin.dropLast(1); draw() })
            grid.addView(key("0", "#1B2A4A") { if (pin.length < 8) { pin += "0"; err.text = ""; draw(); if (pin.length >= 4 && LockCode.check(svc, pin)) ok() else if (pin.length == 8) { LockCode.failOnce(); err.text = if (LockCode.waitSecs() > 0) "Too many tries. Wait ${LockCode.waitSecs()} s" else "Wrong PIN"; pin = ""; draw() } } })
            grid.addView(key("OK", "#2563EB") { submit() })
            box.addView(grid)
        } else if (cfg != null) {
            val et = EditText(svc).apply {
                inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_PASSWORD; setTextColor(Color.WHITE); setHintTextColor(Color.GRAY); hint = "Password"
                gravity = Gravity.CENTER; imeOptions = EditorInfo.IME_ACTION_DONE; setSingleLine()
            }
            fun submit() { if (LockCode.attempt(svc, et.text.toString())) ok() else { err.text = if (LockCode.waitSecs() > 0) "Too many tries. Wait ${LockCode.waitSecs()} s" else "Wrong password"; et.setText("") } }
            et.setOnEditorActionListener { _, _, _ -> submit(); true }
            box.addView(et, LinearLayout.LayoutParams(dp(280), LinearLayout.LayoutParams.WRAP_CONTENT).apply { topMargin = dp(16) })
            box.addView(err)
            box.addView(Button(svc).apply { text = "Unlock"; setOnClickListener { submit() } }, LinearLayout.LayoutParams(dp(280), LinearLayout.LayoutParams.WRAP_CONTENT))
        }

        if (cfg != null && cfg.optBoolean("fp") && Build.VERSION.SDK_INT >= 28 && svc.packageManager.hasSystemFeature("android.hardware.fingerprint")) {
            box.addView(Button(svc).apply { text = "Use fingerprint"; setOnClickListener { fingerprint(title) { ok() } } }, LinearLayout.LayoutParams(dp(280), LinearLayout.LayoutParams.WRAP_CONTENT).apply { topMargin = dp(8) })
        }
        box.addView(Button(svc).apply { text = "Close"; setOnClickListener { close() } }, LinearLayout.LayoutParams(dp(280), LinearLayout.LayoutParams.WRAP_CONTENT).apply { topMargin = dp(12) })
        box.setOnKeyListener { _, code, ev -> if (code == KeyEvent.KEYCODE_BACK && ev.action == KeyEvent.ACTION_UP) { close(); true } else false }

        val lp = WindowManager.LayoutParams(
            WindowManager.LayoutParams.MATCH_PARENT, WindowManager.LayoutParams.MATCH_PARENT, WindowManager.LayoutParams.TYPE_ACCESSIBILITY_OVERLAY,
            WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN or WindowManager.LayoutParams.FLAG_HARDWARE_ACCELERATED or WindowManager.LayoutParams.FLAG_SECURE, PixelFormat.OPAQUE
        ).apply { softInputMode = WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE; gravity = Gravity.TOP }
        runCatching { wm.addView(box, lp); root = box; box.requestFocus() }
        if (cfg != null && cfg.optBoolean("fp") && Build.VERSION.SDK_INT >= 28) fingerprint(title) { ok() }
    }

    private fun fingerprint(title: String, onOk: () -> Unit) {
        if (Build.VERSION.SDK_INT < 28) return
        runCatching {
            val sig = CancellationSignal(); cancel = sig
            val bp = BiometricPrompt.Builder(svc).setTitle("Unlock $title").setNegativeButton("Use code", svc.mainExecutor) { _, _ -> }.build()
            bp.authenticate(sig, svc.mainExecutor, object : BiometricPrompt.AuthenticationCallback() {
                override fun onAuthenticationSucceeded(result: BiometricPrompt.AuthenticationResult?) { onOk() }
            })
        }
    }

    fun hide() {
        val v = root ?: return
        root = null
        runCatching { wm.removeView(v) }
    }
}


/** 3 x 3 dots. The finger draws a line through at least 4 dots; onDone gets the dot numbers, e.g. "0-1-2-5" (same format as the website). */
class PatternView(ctx: Context, private val onDone: (String) -> Unit) : View(ctx) {
    private val dot = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = Color.parseColor("#4B5B7C") }
    private val hot = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = Color.parseColor("#2563EB") }
    private val line = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = Color.parseColor("#2563EB"); strokeWidth = 10f; strokeCap = Paint.Cap.ROUND }
    private val path = ArrayList<Int>()
    private var fx = 0f; private var fy = 0f; private var drawing = false
    private fun cx(i: Int) = (i % 3 + 0.5f) * width / 3f
    private fun cy(i: Int) = (i / 3 + 0.5f) * height / 3f
    private fun hit(x: Float, y: Float): Int { for (i in 0 until 9) if (Math.hypot((x - cx(i)).toDouble(), (y - cy(i)).toDouble()) < width / 3f * 0.3) return i; return -1 }
    override fun onTouchEvent(e: MotionEvent): Boolean {
        when (e.actionMasked) {
            MotionEvent.ACTION_DOWN -> { parent?.requestDisallowInterceptTouchEvent(true); path.clear(); drawing = true; fx = e.x; fy = e.y; hit(e.x, e.y).let { if (it >= 0) path.add(it) } }
            MotionEvent.ACTION_MOVE -> { fx = e.x; fy = e.y; val i = hit(e.x, e.y); if (i >= 0 && i !in path) path.add(i) }
            MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> {
                drawing = false
                val code = path.joinToString("-"); val n = path.size; path.clear()
                if (n >= 4) onDone(code) else if (n > 0) onDone("")      // too short: counts as a wrong try only when something was drawn
            }
        }
        invalidate(); return true
    }
    override fun onDraw(c: Canvas) {
        for (k in 1 until path.size) c.drawLine(cx(path[k - 1]), cy(path[k - 1]), cx(path[k]), cy(path[k]), line)
        if (drawing && path.isNotEmpty()) c.drawLine(cx(path.last()), cy(path.last()), fx, fy, line)
        for (i in 0 until 9) c.drawCircle(cx(i), cy(i), if (i in path) 22f else 14f, if (i in path) hot else dot)
    }
}
