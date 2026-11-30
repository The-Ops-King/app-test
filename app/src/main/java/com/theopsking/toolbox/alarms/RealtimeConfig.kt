package com.theopsking.toolbox.alarms

import android.content.Context
import org.json.JSONObject

/** Where to listen for "something changed" pokes. Handed out by the server on sync. */
data class RealtimeConfig(val url: String, val topic: String) {
    companion object {
        private const val PREFS = "alarm_realtime"

        fun save(context: Context, json: JSONObject) {
            context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit()
                .putString("url", json.getString("url"))
                .putString("topic", json.getString("topic"))
                .apply()
        }

        fun load(context: Context): RealtimeConfig? {
            val p = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
            return RealtimeConfig(p.getString("url", null) ?: return null, p.getString("topic", null) ?: return null)
        }
    }
}
