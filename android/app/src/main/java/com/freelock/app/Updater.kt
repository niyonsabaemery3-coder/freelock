package com.freelock.app

import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.provider.Settings
import androidx.core.content.FileProvider
import org.json.JSONObject
import java.io.File
import java.net.HttpURLConnection
import java.net.URL
import java.security.MessageDigest

/** In-app update: asks the server for the newest version, downloads it with a 0-100% progress, checks it, and opens Android's installer. */
object Updater {
    class Info(val code: Int, val name: String, val size: Long, val sha: String)

    @Suppress("DEPRECATION")
    fun installed(c: Context): Int = runCatching {
        val p = c.packageManager.getPackageInfo(c.packageName, 0)
        if (Build.VERSION.SDK_INT >= 28) p.longVersionCode.toInt() else p.versionCode
    }.getOrDefault(0)

    fun installedName(c: Context): String = runCatching { c.packageManager.getPackageInfo(c.packageName, 0).versionName ?: "" }.getOrDefault("")

    /** The newest version on the server, or null (no update file uploaded / server not reachable). */
    fun latest(server: String): Info? = runCatching {
        val u = URL(server.trimEnd('/') + "/api/version").openConnection() as HttpURLConnection
        u.connectTimeout = 10000; u.readTimeout = 15000
        val a = JSONObject(u.inputStream.bufferedReader().use { it.readText() }).optJSONObject("apk") ?: return null
        if (a.optInt("code") <= 0) null else Info(a.optInt("code"), a.optString("name"), a.optLong("size"), a.optString("sha"))
    }.getOrNull()

    /** Downloads the APK. onProgress gets 0..100. Throws with a readable message when it fails. */
    fun download(c: Context, server: String, info: Info, onProgress: (Int) -> Unit): File {
        val dir = File(c.cacheDir, "update").apply { mkdirs(); listFiles()?.forEach { it.delete() } }
        val f = File(dir, "FreeLock.apk")
        val u = URL(server.trimEnd('/') + "/download/FreeLock.apk").openConnection() as HttpURLConnection
        u.connectTimeout = 15000; u.readTimeout = 30000
        if (u.responseCode !in 200..299) throw Exception("The server has no update file (error ${u.responseCode})")
        val total = if (u.contentLengthLong > 0) u.contentLengthLong else info.size
        val md = MessageDigest.getInstance("SHA-256")
        var got = 0L; var shown = -1
        u.inputStream.use { inp -> f.outputStream().use { out ->
            val buf = ByteArray(32 * 1024)
            while (true) {
                val n = inp.read(buf); if (n < 0) break
                out.write(buf, 0, n); md.update(buf, 0, n); got += n
                val pct = if (total > 0) (got * 100 / total).toInt().coerceIn(0, 99) else 0
                if (pct != shown) { shown = pct; onProgress(pct) }
            }
        } }
        if (got <= 0) throw Exception("Empty download. Try again.")
        val sha = md.digest().joinToString("") { "%02x".format(it) }
        if (info.sha.isNotEmpty() && !sha.equals(info.sha, true)) { f.delete(); throw Exception("The downloaded file is damaged. Try again.") }
        onProgress(100)
        return f
    }

    /** Opens Android's installer. Returns false when the person first has to allow "install unknown apps" for FreeLock. */
    fun install(c: Context, f: File): Boolean {
        if (Build.VERSION.SDK_INT >= 26 && !c.packageManager.canRequestPackageInstalls()) {
            c.startActivity(Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:${c.packageName}")).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
            return false
        }
        val uri = FileProvider.getUriForFile(c, c.packageName + ".fileprovider", f)
        c.startActivity(Intent(Intent.ACTION_VIEW).setDataAndType(uri, "application/vnd.android.package-archive")
            .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_ACTIVITY_NEW_TASK))
        return true
    }
}
