package com.theopsking.toolbox.alarms

import org.json.JSONArray
import org.json.JSONObject
import java.time.Instant

/**
 * One alarm, mirroring the server's toolbox_alarms row.
 * kind "once": rings at [fireAt] (epoch millis). kind "repeat": rings at [time]
 * ("HH:mm", phone-local) on [days] (ISO weekdays, 1 = Monday), except on the
 * phone-local dates ("yyyy-MM-dd") in [skipDates] (the owner's "just this once") and
 * [calendarSkipDates] (set by the server's calendar sync for cancelled or moved meetings).
 */
data class Alarm(
    val id: String,
    val label: String = "",
    val kind: String,
    val fireAt: Long? = null,
    val time: String? = null,
    val days: List<Int> = emptyList(),
    val enabled: Boolean = true,
    val soundId: String? = null,
    val volume: Int = 80,
    val rampSeconds: Int = 0,
    val vibrate: Boolean = true,
    val snoozeMinutes: Int = 9,
    val skipDates: List<String> = emptyList(),
    val calendarSkipDates: List<String> = emptyList(),
    val source: String? = null,
) {
    val isRepeating get() = kind == "repeat"
    val isFromCalendar get() = source == "calendar"
    fun skips(date: String) = date in skipDates || date in calendarSkipDates

    fun toJson(): JSONObject = JSONObject().apply {
        put("id", id)
        put("label", label)
        put("kind", kind)
        put("fire_at", fireAt?.let { Instant.ofEpochMilli(it).toString() } ?: JSONObject.NULL)
        put("time", time ?: JSONObject.NULL)
        put("days", JSONArray(days))
        put("enabled", enabled)
        put("sound_id", soundId ?: JSONObject.NULL)
        put("volume", volume)
        put("ramp_seconds", rampSeconds)
        put("vibrate", vibrate)
        put("snooze_minutes", snoozeMinutes)
        put("skip_dates", JSONArray(skipDates))
        put("calendar_skip_dates", JSONArray(calendarSkipDates))
        put("source", source ?: JSONObject.NULL)
    }

    /** Body for the server's create/update endpoints (they reject unknown fields). */
    fun toApiBody(): JSONObject = JSONObject().apply {
        put("label", label)
        if (isRepeating) {
            put("time", time)
            put("days", JSONArray(days))
            put("skip_dates", JSONArray(skipDates))
        } else {
            put("fire_at", Instant.ofEpochMilli(fireAt!!).toString())
        }
        put("enabled", enabled)
        put("sound_id", soundId ?: JSONObject.NULL)
        put("volume", volume)
        put("ramp_seconds", rampSeconds)
        put("vibrate", vibrate)
        put("snooze_minutes", snoozeMinutes)
    }

    companion object {
        fun fromJson(o: JSONObject): Alarm {
            val daysJson = o.optJSONArray("days")
            return Alarm(
                id = o.getString("id"),
                label = o.optString("label", ""),
                kind = o.getString("kind"),
                fireAt = o.optNullableString("fire_at")?.let { Instant.parse(normalizeInstant(it)).toEpochMilli() },
                time = o.optNullableString("time"),
                days = if (daysJson == null) emptyList() else List(daysJson.length()) { daysJson.getInt(it) },
                enabled = o.optBoolean("enabled", true),
                soundId = o.optNullableString("sound_id"),
                volume = o.optInt("volume", 80),
                rampSeconds = o.optInt("ramp_seconds", 0),
                vibrate = o.optBoolean("vibrate", true),
                snoozeMinutes = o.optInt("snooze_minutes", 9),
                skipDates = o.optStringList("skip_dates"),
                calendarSkipDates = o.optStringList("calendar_skip_dates"),
                source = o.optNullableString("source"),
            )
        }

        /** Postgres returns "+00:00"; java.time.Instant only parses "Z". */
        internal fun normalizeInstant(s: String): String =
            java.time.OffsetDateTime.parse(s).toInstant().toString()
    }
}

/** A custom sound. [url] is a short-lived signed download link from the last sync. */
data class Sound(val id: String, val name: String, val contentType: String, val url: String?) {
    fun toJson(): JSONObject = JSONObject().apply {
        put("id", id); put("name", name); put("content_type", contentType); put("url", url ?: JSONObject.NULL)
    }

    val extension: String
        get() = when (contentType) {
            "audio/mpeg" -> "mp3"
            "audio/ogg" -> "ogg"
            "audio/wav" -> "wav"
            "audio/flac" -> "flac"
            "audio/webm" -> "webm"
            else -> "m4a"
        }

    companion object {
        fun fromJson(o: JSONObject) = Sound(
            id = o.getString("id"),
            name = o.optString("name", "Sound"),
            contentType = o.optString("content_type", "audio/mpeg"),
            url = o.optNullableString("url"),
        )
    }
}

/** A change made on the phone while offline, replayed on the next sync. */
data class PendingOp(val op: String, val alarm: Alarm) {
    fun toJson(): JSONObject = JSONObject().put("op", op).put("alarm", alarm.toJson())

    companion object {
        const val CREATE = "create"
        const val UPDATE = "update"
        const val DELETE = "delete"
        fun fromJson(o: JSONObject) = PendingOp(o.getString("op"), Alarm.fromJson(o.getJSONObject("alarm")))
    }
}

internal fun JSONObject.optNullableString(key: String): String? =
    if (!has(key) || isNull(key)) null else getString(key)

internal fun JSONObject.optStringList(key: String): List<String> {
    val a = optJSONArray(key) ?: return emptyList()
    return List(a.length()) { a.getString(it) }
}
