package com.freelock.app

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent

/** Starts FreeLock by itself when the phone turns on, restarts, or the app is updated. */
class BootReceiver : BroadcastReceiver() {
    override fun onReceive(c: Context, i: Intent) {
        if (Prefs.devId(c).isEmpty()) return
        runCatching { FreeLockService.start(c) }
        Watchdog.schedule(c, 60_000L)
    }
}
