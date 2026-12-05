package com.freelock.app

import android.content.Context
import android.os.Handler
import android.os.Looper
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL

/** Everything this device remembers: server, ID, secret key, lock policy. */
object Prefs {
    private fun sp(c: Context) = c.getSharedPreferences("fl", Context.MODE_PRIVATE)
    fun server(c: Context): String = sp(c).getString("server", "") ?: ""
    fun devId(c: Context): String = sp(c).getString("devId", "") ?: ""
    fun key(c: Context): String = sp(c).getString("key", "") ?: ""
    fun approve(c: Context): Boolean = sp(c).getBoolean("approve", false)
    fun policy(c: Context): String = sp(c).getString("policy", "{}") ?: "{}"
    fun saveCreds(c: Context, server: String, id: String, key: String) =
        sp(c).edit().putString("server", server).putString("devId", id).putString("key", key).apply()
    fun setApprove(c: Context, on: Boolean) = sp(c).edit().putBoolean("approve", on).apply()
    fun setPolicy(c: Context, json: String) = sp(c).edit().putString("policy", json).apply()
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
    /** Creates a new device on the server and returns (deviceId, secretKey). */
    fun register(server: String, name: String): Pair<String, String> {
        val c = URL("$server/api/register").openConnection() as HttpURLConnection
        c.requestMethod = "POST"; c.doOutput = true
        c.connectTimeout = 15000; c.readTimeout = 15000
        c.setRequestProperty("Content-Type", "application/json")
        c.outputStream.use { it.write(JSONObject().put("name", name.take(20)).put("type", "phone").toString().toByteArray()) }
        val ok = c.responseCode in 200..299
        val body = (if (ok) c.inputStream else c.errorStream).bufferedReader().use { it.readText() }
        if (!ok) throw Exception(runCatching { JSONObject(body).getString("error") }.getOrDefault("Server error ${c.responseCode}"))
        val j = JSONObject(body)
        return j.getString("devId") to j.getString("key")
    }
}
