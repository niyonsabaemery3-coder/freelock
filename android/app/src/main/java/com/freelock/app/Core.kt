package com.freelock.app

import android.content.Context
import android.os.Handler
import android.os.Looper
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL
import javax.crypto.Mac
import javax.crypto.spec.SecretKeySpec

/** Everything this phone remembers: server, account email, device ID, device key, lock policy (works offline). */
object Prefs {
    private fun sp(c: Context) = c.getSharedPreferences("fl", Context.MODE_PRIVATE)
    fun server(c: Context): String = sp(c).getString("server", "") ?: ""
    fun devId(c: Context): String = sp(c).getString("devId", "") ?: ""
    fun key(c: Context): String = sp(c).getString("key", "") ?: ""
    fun email(c: Context): String = sp(c).getString("email", "") ?: ""
    fun approve(c: Context): Boolean = sp(c).getBoolean("approve", false)
    fun policy(c: Context): String = sp(c).getString("policy", "{}") ?: "{}"
    fun saveCreds(c: Context, server: String, id: String, key: String, email: String) =
        sp(c).edit().putString("server", server).putString("devId", id).putString("key", key).putString("email", email).apply()
    /** Keep the connection alive while the phone sleeps (so the manager can still reach it). Uses a little more battery. */
    fun keepAlive(c: Context): Boolean = sp(c).getBoolean("keepAlive", true)
    fun setKeepAlive(c: Context, on: Boolean) = sp(c).edit().putBoolean("keepAlive", on).apply()
    fun setApprove(c: Context, on: Boolean) = sp(c).edit().putBoolean("approve", on).apply()
    fun setPolicy(c: Context, json: String) = sp(c).edit().putString("policy", json).apply()
    fun draftServer(c: Context, s: String) = sp(c).edit().putString("draftServer", s).apply()
    fun draftServer(c: Context): String = sp(c).getString("draftServer", "") ?: ""
    fun clear(c: Context) = sp(c).edit().clear().apply()
}

/** The lock code (PIN or password) the account owner chose. Only a salted hash is stored, so the code itself is never on the phone. */
object LockCode {
    fun cfg(c: Context): JSONObject? = runCatching { JSONObject(Prefs.policy(c)).optJSONObject("lock") }.getOrNull()

    private fun pbkdf2(pw: ByteArray, salt: ByteArray, iter: Int): ByteArray {   // PBKDF2-HMAC-SHA256, one 32-byte block (works on every Android version)
        val mac = Mac.getInstance("HmacSHA256"); mac.init(SecretKeySpec(pw, "HmacSHA256"))
        mac.update(salt); mac.update(byteArrayOf(0, 0, 0, 1))
        var u = mac.doFinal(); val t = u.copyOf()
        for (i in 1 until iter) { u = mac.doFinal(u); for (j in t.indices) t[j] = (t[j].toInt() xor u[j].toInt()).toByte() }
        return t
    }

    /** Protection is enforced (set on the website: "Always-on protection"). */
    fun always(c: Context): Boolean = cfg(c)?.optBoolean("always") == true
    /** Seconds an app stays open after you leave it (0 = lock again at once). */
    fun relock(c: Context): Long = (cfg(c)?.optLong("relock", 15L) ?: 15L).coerceIn(0L, 3600L)

    // too many wrong codes = wait 30 seconds (stops someone trying every code)
    @Volatile private var fails = 0
    @Volatile private var until = 0L
    fun waitSecs(): Int = ((until - System.currentTimeMillis()) / 1000).toInt().coerceAtLeast(0) + (if (until > System.currentTimeMillis()) 1 else 0)
    /** A full attempt (OK button, password, finished pattern): counts wrong tries. */
    fun attempt(c: Context, code: String): Boolean {
        if (waitSecs() > 0) return false
        if (check(c, code)) { fails = 0; return true }
        if (++fails >= 5) { fails = 0; until = System.currentTimeMillis() + 30_000L }
        return false
    }
    fun failOnce() { if (++fails >= 5) { fails = 0; until = System.currentTimeMillis() + 30_000L } }

    fun check(c: Context, code: String): Boolean {
        if (until > System.currentTimeMillis()) return false
        val l = cfg(c) ?: return false
        val h = pbkdf2(code.toByteArray(), l.optString("salt").toByteArray(), l.optInt("iter", 20000)).joinToString("") { "%02x".format(it) }
        return java.security.MessageDigest.isEqual(h.toByteArray(), l.optString("hash").toByteArray())
    }
}

/** Live status shared between the service and the screen. */
object State {
    @Volatile var status: String = "Starting..."
    @Volatile var viewers: Int = 0
    @Volatile var onChange: (() -> Unit)? = null
    private val main = Handler(Looper.getMainLooper())
    fun update(text: String, n: Int) {
        status = text; viewers = n
        main.post { onChange?.invoke() }
    }
}

object Api {
    private fun post(server: String, path: String, body: JSONObject, token: String? = null): JSONObject {
        val c = URL(server + path).openConnection() as HttpURLConnection
        c.requestMethod = "POST"; c.doOutput = true
        c.connectTimeout = 15000; c.readTimeout = 20000
        c.setRequestProperty("Content-Type", "application/json")
        if (token != null) c.setRequestProperty("Authorization", "Bearer $token")
        c.outputStream.use { it.write(body.toString().toByteArray()) }
        val ok = c.responseCode in 200..299
        val text = (if (ok) c.inputStream else c.errorStream).bufferedReader().use { it.readText() }
        if (!ok) throw Exception(runCatching { JSONObject(text).getString("error") }.getOrDefault("Server error ${c.responseCode}"))
        return JSONObject(text)
    }

    /** Email + password. Returns the login token. */
    fun login(server: String, email: String, pw: String, signup: Boolean): String =
        post(server, if (signup) "/api/auth/signup" else "/api/auth/login", JSONObject().put("email", email).put("password", pw)).getString("token")

    /** Creates this phone inside the logged-in account and returns (deviceId, deviceKey). */
    fun register(server: String, name: String, token: String): Pair<String, String> {
        val j = post(server, "/api/register", JSONObject().put("name", name.take(20)).put("type", "phone"), token)
        return j.getString("devId") to j.getString("key")
    }
}
