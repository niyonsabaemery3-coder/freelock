package com.freelock.app

import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.Canvas
import android.os.Environment
import android.util.Base64
import java.io.ByteArrayOutputStream
import org.json.JSONArray
import org.json.JSONObject

/** What is on this phone (apps + top folders). Sent to the server so the manager can PICK apps/folders from a list instead of typing names. */
object Inventory {
    fun build(c: Context): JSONObject {
        val pm = c.packageManager
        val apps = JSONArray()
        runCatching {
            pm.queryIntentActivities(Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LAUNCHER), 0)
                .map { it.activityInfo.packageName to it.loadLabel(pm).toString() }
                .filter { it.first != c.packageName }.distinctBy { it.first }.sortedBy { it.second.lowercase() }.take(500)
                .forEach { apps.put(JSONObject().put("n", it.second).put("p", it.first)) }
        }
        val folders = JSONArray()
        runCatching {
            Environment.getExternalStorageDirectory().listFiles()?.filter { it.isDirectory && !it.name.startsWith(".") }
                ?.map { it.name }?.sortedBy { it.lowercase() }?.take(150)?.forEach { folders.put(it) }
        }
        return JSONObject().put("t", "inventory").put("apps", apps).put("folders", folders)
    }

    /** The icons, in small pieces of `size` apps (one message each) so a slow upload never chokes the connection. */
    fun iconBatches(c: Context, size: Int = 20): List<JSONObject> {
        val pm = c.packageManager
        val list = runCatching {
            pm.queryIntentActivities(Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LAUNCHER), 0)
                .map { it.activityInfo.packageName to it.loadLabel(pm).toString() }
                .filter { it.first != c.packageName }.distinctBy { it.first }.sortedBy { it.second.lowercase() }.take(500)
        }.getOrDefault(emptyList())
        return list.chunked(size).map { chunk ->
            val arr = JSONArray()
            chunk.forEach { val ic = icon(pm, it.first); if (ic.isNotEmpty()) arr.put(JSONObject().put("n", it.second).put("i", ic)) }
            JSONObject().put("t", "icons").put("items", arr)
        }
    }

    /** The app's real icon, exactly as the phone shows it (40 px PNG, base64). Empty if the phone cannot give it. */
    private fun icon(pm: android.content.pm.PackageManager, pkg: String): String = try {
        val d = pm.getApplicationIcon(pkg)
        val bmp = Bitmap.createBitmap(40, 40, Bitmap.Config.ARGB_8888)
        val c = Canvas(bmp); d.setBounds(0, 0, 40, 40); d.draw(c)
        val out = ByteArrayOutputStream(); bmp.compress(Bitmap.CompressFormat.PNG, 100, out); bmp.recycle()
        Base64.encodeToString(out.toByteArray(), Base64.NO_WRAP)
    } catch (e: Throwable) { "" }
}
