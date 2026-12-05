package com.freelock.app

import android.content.Context
import android.content.Intent
import android.os.Environment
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
}
