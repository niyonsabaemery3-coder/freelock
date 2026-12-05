package com.freelock.app

import android.app.AlarmManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent

/** Wakes FreeLock every few minutes (even in Doze) and restarts it if the system killed it. */
object Watchdog {
    fun schedule(c: Context, delayMs: Long = 5 * 60_000L) {
        runCatching {
            val am = c.getSystemService(Context.ALARM_SERVICE) as AlarmManager
            val pi = PendingIntent.getBroadcast(c, 7, Intent(c, WatchdogReceiver::class.java), PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
            am.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, System.currentTimeMillis() + delayMs, pi)
        }
    }
}

class WatchdogReceiver : BroadcastReceiver() {
    override fun onReceive(c: Context, i: Intent) {
        if (Prefs.devId(c).isEmpty()) return
        runCatching { FreeLockService.start(c) }
        FreeLockService.instance?.ensureConnected()
        Watchdog.schedule(c)
    }
}
