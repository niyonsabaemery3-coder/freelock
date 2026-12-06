package com.freelock.app

import android.Manifest
import android.app.AlertDialog
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Color
import android.graphics.Typeface
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Environment
import android.os.PowerManager
import android.provider.Settings
import android.text.InputType
import android.widget.Button
import android.widget.CheckBox
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import android.widget.Toast
import androidx.activity.ComponentActivity

/** First run: log in (email + password, or Google). The phone then joins your account by itself.
 *  After that: one screen that shows what FreeLock still needs permission for. */
class MainActivity : ComponentActivity() {
    private var statusTv: TextView? = null
    private var permTv: TextView? = null
    private var endBtn: Button? = null
    private var updTv: TextView? = null
    private var updBar: android.widget.ProgressBar? = null
    private var updBtn: Button? = null
    private var updInfo: Updater.Info? = null
    private var updBusy = false
    private val d by lazy { resources.displayMetrics.density }
    private fun dp(v: Int) = (v * d).toInt()

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        if (Build.VERSION.SDK_INT >= 33 && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED)
            requestPermissions(arrayOf(Manifest.permission.POST_NOTIFICATIONS), 1)
        if (Prefs.devId(this).isEmpty()) setup() else main()
        handleLink(intent)
    }

    override fun onNewIntent(intent: Intent) { super.onNewIntent(intent); handleLink(intent) }

    override fun onResume() {
        super.onResume()
        State.onChange = { refresh() }
        if (Prefs.devId(this).isNotEmpty() && FreeLockService.instance == null) runCatching { FreeLockService.start(this) }
        refresh()
        if (Prefs.devId(this).isNotEmpty() && updTv != null) checkUpdate()
    }

    override fun onPause() { State.onChange = null; super.onPause() }

    private fun page(): LinearLayout {
        val box = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL; setPadding(dp(22), dp(28), dp(22), dp(22)) }
        setContentView(ScrollView(this).apply { setBackgroundColor(Color.parseColor("#f8fafc")); addView(box) })
        box.addView(TextView(this).apply { text = "FreeLock"; textSize = 28f; setTextColor(Color.parseColor("#2563eb")); setTypeface(typeface, Typeface.BOLD) })
        return box
    }

    private fun label(t: String) = TextView(this).apply { text = t; textSize = 12f; setTextColor(Color.parseColor("#64748b")); setPadding(0, dp(14), 0, dp(4)); setTypeface(typeface, Typeface.BOLD) }

    // ---------- login ----------
    private var msg: TextView? = null
    private var serverEt: EditText? = null

    private fun setup() {
        val box = page()
        box.addView(TextView(this).apply { text = "Log in with your FreeLock account. This phone will appear in your account by itself."; setPadding(0, dp(6), 0, dp(6)) })
        val saved = Prefs.draftServer(this).ifEmpty { BuildConfig.SERVER }
        box.addView(label("Server"))
        val server = EditText(this).apply { setText(saved); hint = "https://your-app.onrender.com"; inputType = InputType.TYPE_TEXT_VARIATION_URI; setSingleLine() }
        serverEt = server; box.addView(server)
        box.addView(label("Email"))
        val email = EditText(this).apply { hint = "you@example.com"; inputType = InputType.TYPE_TEXT_VARIATION_EMAIL_ADDRESS; setSingleLine() }
        box.addView(email)
        box.addView(label("Password"))
        val pw = EditText(this).apply { inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_PASSWORD; setSingleLine() }
        box.addView(pw)
        msg = TextView(this).apply { setTextColor(Color.parseColor("#dc2626")); setPadding(0, dp(8), 0, dp(4)) }
        fun go(signup: Boolean) {
            val url = server.text.toString().trim().trimEnd('/')
            if (!url.startsWith("http")) { msg?.text = "Enter the server address (https://...)"; return }
            msg?.text = "Please wait..."
            Thread {
                try {
                    val token = Api.login(url, email.text.toString().trim(), pw.text.toString(), signup)
                    link(url, token, email.text.toString().trim())
                } catch (e: Exception) { runOnUiThread { msg?.text = e.message ?: "Cannot reach the server" } }
            }.start()
        }
        box.addView(Button(this).apply { text = "Log in"; setOnClickListener { go(false) } })
        box.addView(Button(this).apply { text = "Create account"; setOnClickListener { go(true) } })
        box.addView(Button(this).apply {
            text = "Continue with Google"
            setOnClickListener {
                val url = server.text.toString().trim().trimEnd('/')
                if (!url.startsWith("http")) { msg?.text = "Enter the server address (https://...)"; return@setOnClickListener }
                Prefs.draftServer(context, url)
                startActivity(Intent(Intent.ACTION_VIEW, Uri.parse("$url/link/?cb=" + Uri.encode("freelock://auth"))))
            }
        })
        box.addView(msg)
    }

    /** Back from the browser (Google login): freelock://auth?token=... */
    private fun handleLink(i: Intent?) {
        val u = i?.data ?: return
        if (u.scheme != "freelock" || Prefs.devId(this).isNotEmpty()) return
        val token = u.getQueryParameter("token") ?: return
        val url = Prefs.draftServer(this).ifEmpty { BuildConfig.SERVER }
        msg?.text = "Linking this phone..."
        Thread {
            try { link(url, token, "Google account") } catch (e: Exception) { runOnUiThread { msg?.text = e.message ?: "Failed" } }
        }.start()
    }

    private fun link(url: String, token: String, email: String) {
        val (id, key) = Api.register(url, Build.MODEL ?: "Phone", token)
        Prefs.saveCreds(this, url, id, key, email)
        runOnUiThread { runCatching { FreeLockService.start(this) }; Watchdog.schedule(this, 60_000L); main() }
    }

    // ---------- main screen ----------
    private fun perm(box: LinearLayout, title: String, why: String, action: () -> Unit) {
        box.addView(label(title))
        box.addView(TextView(this).apply { text = why; setTextColor(Color.parseColor("#475569")) })
        box.addView(Button(this).apply { text = "Allow"; setOnClickListener { action() } })
    }

    private fun main() {
        val box = page()
        box.addView(TextView(this).apply { text = "Linked to ${Prefs.email(context)}\nDevice ID: ${Prefs.devId(context)}"; setPadding(0, dp(6), 0, 0) })
        // ---- updates ----
        updTv = TextView(this).apply { setPadding(0, dp(12), 0, dp(4)); setTextColor(Color.parseColor("#334155")); text = "Version ${Updater.installedName(context)}" }
        updBar = android.widget.ProgressBar(this, null, android.R.attr.progressBarStyleHorizontal).apply { max = 100; visibility = android.view.View.GONE }
        updBtn = Button(this).apply { text = "Check for updates"; setOnClickListener { if (updInfo != null) startUpdate() else checkUpdate(true) } }
        box.addView(updTv); box.addView(updBar); box.addView(updBtn)
        statusTv = TextView(this).apply { setPadding(0, dp(14), 0, dp(6)); textSize = 16f; setTextColor(Color.BLACK) }
        box.addView(statusTv)
        endBtn = Button(this).apply { text = "Disconnect viewer"; setOnClickListener { FreeLockService.instance?.end() } }
        box.addView(endBtn)
        box.addView(CheckBox(this).apply {
            text = "Always ask me before someone opens this phone"; isChecked = Prefs.approve(context); setPadding(0, dp(10), 0, dp(4))
            setOnCheckedChangeListener { _, on -> Prefs.setApprove(context, on); FreeLockService.instance?.setApprove(on) }
        })
        box.addView(CheckBox(this).apply {
            text = "Stay reachable while the phone sleeps (uses a little more battery)"; isChecked = Prefs.keepAlive(context); setPadding(0, dp(4), 0, dp(4))
            setOnCheckedChangeListener { _, on -> Prefs.setKeepAlive(context, on); FreeLockService.instance?.applyKeepAlive() }
        })
        permTv = TextView(this).apply { setPadding(0, dp(14), 0, 0); setTypeface(typeface, Typeface.BOLD) }
        box.addView(permTv)
        perm(box, "1. Accessibility (needed)", "Lets FreeLock lock apps, folders and websites and lets your manager control this phone. Open Accessibility > FreeLock > turn on.") { startActivity(Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS)) }
        perm(box, "2. Always running (needed)", "Keeps FreeLock alive when the phone sleeps and starts it by itself after the phone restarts.") {
            val pm = getSystemService(Context.POWER_SERVICE) as PowerManager
            if (!pm.isIgnoringBatteryOptimizations(packageName)) startActivity(Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, Uri.parse("package:$packageName")))
            else Toast.makeText(this, "Already allowed", Toast.LENGTH_SHORT).show()
        }
        perm(box, "3. Display over other apps", "Lets your manager open an app on this phone from the website while the phone is in your pocket or at home.") {
            if (!Settings.canDrawOverlays(this)) startActivity(Intent(Settings.ACTION_MANAGE_OVERLAY_PERMISSION, Uri.parse("package:$packageName")))
            else Toast.makeText(this, "Already allowed", Toast.LENGTH_SHORT).show()
        }
        perm(box, "4. Storage access", "Lets FreeLock list your folders so they can be locked from the list.") {
            if (Build.VERSION.SDK_INT >= 30) startActivity(Intent(Settings.ACTION_MANAGE_APP_ALL_FILES_ACCESS_PERMISSION, Uri.parse("package:$packageName")))
            else requestPermissions(arrayOf(Manifest.permission.READ_EXTERNAL_STORAGE, Manifest.permission.WRITE_EXTERNAL_STORAGE), 2)
        }
        box.addView(TextView(this).apply {
            text = "Some phone brands (Xiaomi, Tecno, Infinix, Oppo, Vivo, Huawei) also have an \"Autostart\" or \"App launch\" setting. Turn FreeLock on there so it starts after a restart.\nAndroid always asks you to tap \"Start now\" before your screen is shared. That cannot be skipped."
            setTextColor(Color.parseColor("#64748b")); setPadding(0, dp(14), 0, dp(8))
        })
        box.addView(Button(this).apply { text = "Log out of this phone"; setOnClickListener { logout() } })
        refresh()
    }

    /** Asks the server if a newer FreeLock exists; shows "Update now" with a progress bar. */
    private fun checkUpdate(manual: Boolean = false) {
        if (updBusy) return
        if (manual) updTv?.text = "Checking..."
        Thread {
            val info = Updater.latest(Prefs.server(this)); val mine = Updater.installed(this)
            runOnUiThread {
                if (info != null && info.code > mine) { updInfo = info; updTv?.text = "New version ${info.name} is ready (you have ${Updater.installedName(this)})"; updBtn?.text = "Update now" }
                else { updInfo = null; updTv?.text = if (info == null && manual) "Cannot check now. Check your internet." else "You have the latest version (${Updater.installedName(this)})"; updBtn?.text = "Check for updates" }
            }
        }.start()
    }

    private fun startUpdate() {
        val info = updInfo ?: return
        if (updBusy) return
        updBusy = true; updBtn?.isEnabled = false; updBar?.visibility = android.view.View.VISIBLE; updBar?.progress = 0
        Thread {
            try {
                val f = Updater.download(this, Prefs.server(this), info) { p -> runOnUiThread { updBar?.progress = p; updTv?.text = "Downloading update... $p%" } }
                runOnUiThread {
                    updTv?.text = "100% - downloaded. Tap Install on the next screen."
                    updBusy = false; updBtn?.isEnabled = true; updBtn?.text = "Install now"
                    updBtn?.setOnClickListener { if (!Updater.install(this, f)) Toast.makeText(this, "Allow FreeLock to install apps, then press Install now again", Toast.LENGTH_LONG).show() }
                    if (!Updater.install(this, f)) Toast.makeText(this, "Allow FreeLock to install apps, then press Install now again", Toast.LENGTH_LONG).show()
                }
            } catch (e: Exception) {
                runOnUiThread { updBusy = false; updBtn?.isEnabled = true; updBar?.visibility = android.view.View.GONE; updTv?.text = "Update failed: ${e.message}"; updBtn?.text = "Update now" }
            }
        }.start()
    }

    /** Anyone holding the phone must know the lock code to unlink it (when a code is set). */
    private fun logout() {
        fun doIt() { stopService(Intent(this, FreeLockService::class.java)); Prefs.clear(this); setup() }
        if (LockCode.cfg(this) == null) return doIt()
        if (LockCode.cfg(this)?.optString("mode") == "pattern") {
            lateinit var dlg: AlertDialog
            val pad = PatternView(this) { code -> if (LockCode.attempt(this, code)) { dlg.dismiss(); doIt() } else Toast.makeText(this, if (LockCode.waitSecs() > 0) "Too many tries. Wait ${LockCode.waitSecs()} s" else "Wrong pattern", Toast.LENGTH_SHORT).show() }
            pad.layoutParams = android.widget.FrameLayout.LayoutParams(dp(260), dp(260), android.view.Gravity.CENTER)
            val holder = android.widget.FrameLayout(this).apply { setPadding(0, dp(12), 0, dp(12)); addView(pad) }
            dlg = AlertDialog.Builder(this).setTitle("Draw your pattern").setView(holder).setNegativeButton("Cancel", null).show()
            return
        }
        val et = EditText(this).apply { hint = "Lock code"; inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_PASSWORD }
        AlertDialog.Builder(this).setTitle("Enter the lock code").setView(et)
            .setPositiveButton("Log out") { _, _ -> if (LockCode.attempt(this, et.text.toString())) doIt() else Toast.makeText(this, if (LockCode.waitSecs() > 0) "Too many tries. Wait ${LockCode.waitSecs()} s" else "Wrong code", Toast.LENGTH_SHORT).show() }
            .setNegativeButton("Cancel", null).show()
    }

    private fun refresh() {
        statusTv?.text = "●  " + State.status
        endBtn?.isEnabled = State.viewers > 0
        val a11y = ControlService.instance != null
        val bat = (getSystemService(Context.POWER_SERVICE) as PowerManager).isIgnoringBatteryOptimizations(packageName)
        val sto = if (Build.VERSION.SDK_INT >= 30) Environment.isExternalStorageManager() else checkSelfPermission(Manifest.permission.READ_EXTERNAL_STORAGE) == PackageManager.PERMISSION_GRANTED
        permTv?.text = "Accessibility: " + (if (a11y) "ON" else "OFF") + "    Always running: " + (if (bat) "ON" else "OFF") + "    Storage: " + (if (sto) "ON" else "OFF")
    }
}
