package com.freelock.app

import android.Manifest
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Color
import android.graphics.Typeface
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.PowerManager
import android.provider.Settings
import android.text.InputType
import android.view.Gravity
import android.widget.Button
import android.widget.CheckBox
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import android.widget.Toast
import androidx.activity.ComponentActivity

/** First run: server + "Start". Then: shows this phone's Device ID and Secret key. */
class MainActivity : ComponentActivity() {
    private var statusTv: TextView? = null
    private var a11yTv: TextView? = null
    private var endBtn: Button? = null
    private var keyTv: TextView? = null
    private var showKey = false
    private val d by lazy { resources.displayMetrics.density }
    private fun dp(v: Int) = (v * d).toInt()

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        if (Build.VERSION.SDK_INT >= 33 && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED)
            requestPermissions(arrayOf(Manifest.permission.POST_NOTIFICATIONS), 1)
        if (Prefs.devId(this).isEmpty()) setup() else main()
    }

    override fun onResume() {
        super.onResume()
        State.onChange = { refresh() }
        if (Prefs.devId(this).isNotEmpty() && FreeLockService.instance == null) FreeLockService.start(this)
        refresh()
    }

    override fun onPause() { State.onChange = null; super.onPause() }

    private fun page(): LinearLayout {
        val box = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL; setPadding(dp(22), dp(28), dp(22), dp(22)) }
        setContentView(ScrollView(this).apply { setBackgroundColor(Color.parseColor("#f8fafc")); addView(box) })
        box.addView(TextView(this).apply { text = "FreeLock"; textSize = 28f; setTextColor(Color.parseColor("#4f46e5")); setTypeface(typeface, Typeface.BOLD) })
        return box
    }

    private fun label(t: String) = TextView(this).apply { text = t; textSize = 12f; setTextColor(Color.parseColor("#64748b")); setPadding(0, dp(14), 0, dp(4)); setTypeface(typeface, Typeface.BOLD) }

    // ---------- first run ----------
    private fun setup() {
        val box = page()
        box.addView(TextView(this).apply { text = "Set up this phone. It gets its own Device ID and Secret key."; setPadding(0, dp(6), 0, dp(10)) })
        box.addView(label("Server"))
        val server = EditText(this).apply { setText(BuildConfig.SERVER); hint = "https://your-app.onrender.com"; inputType = InputType.TYPE_TEXT_VARIATION_URI; setSingleLine() }
        box.addView(server)
        val msg = TextView(this).apply { setTextColor(Color.parseColor("#dc2626")); setPadding(0, dp(8), 0, 0) }
        val go = Button(this).apply { text = "Start" }
        go.setOnClickListener {
            val url = server.text.toString().trim().trimEnd('/')
            if (!url.startsWith("http")) { msg.text = "Enter the server address (https://...)"; return@setOnClickListener }
            go.isEnabled = false; msg.text = "Registering..."
            Thread {
                try {
                    val (id, key) = Api.register(url, Build.MODEL ?: "Phone")
                    Prefs.saveCreds(this, url, id, key)
                    runOnUiThread { FreeLockService.start(this); main() }
                } catch (e: Exception) { runOnUiThread { msg.text = "Failed: " + (e.message ?: "cannot reach the server"); go.isEnabled = true } }
            }.start()
        }
        box.addView(go); box.addView(msg)
    }

    // ---------- main screen ----------
    private fun field(box: LinearLayout, title: String, value: () -> String, reveal: Boolean): TextView {
        box.addView(label(title))
        val row = LinearLayout(this).apply { orientation = LinearLayout.HORIZONTAL; gravity = Gravity.CENTER_VERTICAL }
        val tv = TextView(this).apply {
            textSize = 18f; typeface = Typeface.MONOSPACE; setTypeface(typeface, Typeface.BOLD); setTextColor(Color.BLACK); setBackgroundColor(Color.WHITE); setPadding(dp(10), dp(10), dp(10), dp(10))
        }
        row.addView(tv, LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f))
        if (reveal) row.addView(Button(this).apply { text = "Show"; setOnClickListener { showKey = !showKey; text = if (showKey) "Hide" else "Show"; refresh() } })
        row.addView(Button(this).apply {
            text = "Copy"
            setOnClickListener { (getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager).setPrimaryClip(ClipData.newPlainText(title, value())); Toast.makeText(context, "Copied", Toast.LENGTH_SHORT).show() }
        })
        box.addView(row)
        return tv
    }

    private fun main() {
        val box = page()
        box.addView(TextView(this).apply { text = "Give these two to the person who will manage this phone."; setPadding(0, dp(6), 0, 0) })
        val idTv = field(box, "Device ID", { Prefs.devId(this) }, false); idTv.text = Prefs.devId(this)
        keyTv = field(box, "Secret key", { Prefs.key(this) }, true)
        statusTv = TextView(this).apply { setPadding(0, dp(18), 0, dp(6)); textSize = 16f; setTextColor(Color.BLACK) }
        box.addView(statusTv)
        endBtn = Button(this).apply { text = "Disconnect"; setOnClickListener { FreeLockService.instance?.end() } }
        box.addView(endBtn)
        box.addView(CheckBox(this).apply {
            text = "Always ask me to Accept, even when the secret key is used"; isChecked = Prefs.approve(context); setPadding(0, dp(12), 0, dp(4))
            setOnCheckedChangeListener { _, on -> Prefs.setApprove(context, on); FreeLockService.instance?.setApprove(on) }
        })
        box.addView(label("Remote control and app locking"))
        a11yTv = TextView(this)
        box.addView(a11yTv)
        box.addView(Button(this).apply {
            text = "Turn on in Accessibility settings"
            setOnClickListener { startActivity(Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS)) }
        })
        box.addView(Button(this).apply {
            text = "Keep FreeLock running in background"
            setOnClickListener {
                val pm = getSystemService(Context.POWER_SERVICE) as PowerManager
                if (!pm.isIgnoringBatteryOptimizations(packageName))
                    startActivity(Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, Uri.parse("package:$packageName")))
                else Toast.makeText(context, "Already allowed", Toast.LENGTH_SHORT).show()
            }
        })
        box.addView(TextView(this).apply {
            text = "ID + Secret key = direct connection.\nID only = a popup appears here; you press Accept or Deny.\nAndroid always asks you to tap \"Start now\" before your screen is shared."
            setTextColor(Color.parseColor("#64748b")); setPadding(0, dp(16), 0, 0)
        })
        refresh()
    }

    private fun refresh() {
        statusTv?.text = "●  " + State.status
        endBtn?.isEnabled = State.viewers > 0
        keyTv?.text = if (showKey) Prefs.key(this) else "••••-••••-••••-••••"
        a11yTv?.text = if (ControlService.instance != null) "Enabled: the approved person can tap, swipe and type; locked apps are blocked."
                       else "Not enabled yet. Without it, people can only WATCH the screen and apps cannot be locked."
    }
}
