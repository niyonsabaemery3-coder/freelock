package com.freelock.app

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.graphics.Color
import android.media.projection.MediaProjectionManager
import android.os.Bundle
import android.view.Gravity
import android.widget.Button
import android.widget.LinearLayout
import android.widget.TextView
import androidx.activity.ComponentActivity
import androidx.activity.result.contract.ActivityResultContracts
import androidx.core.content.ContextCompat

/** Popup: "Someone wants to connect" -> Accept (then Android asks to share the screen) or Deny. */
class RequestActivity : ComponentActivity() {
    private var rid = ""
    private var mode = "request"

    private val projection = registerForActivityResult(ActivityResultContracts.StartActivityForResult()) { r ->
        val data = r.data
        val svc = FreeLockService.instance
        if (r.resultCode == RESULT_OK && data != null) {
            CaptureService.pending = true
            ContextCompat.startForegroundService(this, Intent(this, CaptureService::class.java).putExtra("code", r.resultCode).putExtra("data", data))
            if (mode == "request") svc?.answer(rid, true)
        } else {
            if (mode == "request") svc?.answer(rid, false) else svc?.end()
        }
        finish()
    }

    private val cancel = object : BroadcastReceiver() {
        override fun onReceive(c: Context, i: Intent) { if (i.getStringExtra("rid") == rid) finish() }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        rid = intent.getStringExtra("rid") ?: ""
        mode = intent.getStringExtra("mode") ?: "request"
        val ip = intent.getStringExtra("ip") ?: "?"
        val keyed = intent.getBooleanExtra("keyed", false)
        ContextCompat.registerReceiver(this, cancel, IntentFilter(FreeLockService.ACTION_CANCEL), ContextCompat.RECEIVER_NOT_EXPORTED)

        val d = resources.displayMetrics.density
        val box = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL; setPadding((24 * d).toInt(), (20 * d).toInt(), (24 * d).toInt(), (12 * d).toInt()) }
        box.addView(TextView(this).apply {
            text = if (mode == "request") "Someone wants to connect" else "Someone connected with your secret key"
            textSize = 20f; setTextColor(Color.BLACK); setTypeface(typeface, android.graphics.Typeface.BOLD)
        })
        box.addView(TextView(this).apply {
            text = if (mode == "request") "From $ip\nThey will SEE and CONTROL this phone." + (if (keyed) "\n(They used the secret key.)" else "\n(They only know your Device ID.)")
                   else "To let them see your screen, tap Share and then \"Start now\"."
            setPadding(0, (8 * d).toInt(), 0, (16 * d).toInt())
        })
        val row = LinearLayout(this).apply { orientation = LinearLayout.HORIZONTAL; gravity = Gravity.END }
        row.addView(Button(this).apply {
            text = if (mode == "request") "Deny" else "Not now"
            setOnClickListener { val s = FreeLockService.instance; if (mode == "request") s?.answer(rid, false) else s?.end(); finish() }
        })
        row.addView(Button(this).apply {
            text = if (mode == "request") "Accept" else "Share"
            setOnClickListener {
                if (CaptureService.running) { if (mode == "request") FreeLockService.instance?.answer(rid, true); finish() }
                else projection.launch((getSystemService(Context.MEDIA_PROJECTION_SERVICE) as MediaProjectionManager).createScreenCaptureIntent())
            }
        })
        box.addView(row)
        setContentView(box)
        setFinishOnTouchOutside(false)
    }

    override fun onDestroy() { runCatching { unregisterReceiver(cancel) }; super.onDestroy() }
}
