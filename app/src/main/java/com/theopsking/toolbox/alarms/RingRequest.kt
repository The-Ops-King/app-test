package com.theopsking.toolbox.alarms

import org.json.JSONObject

/**
 * What to play when something rings: a scheduled alarm, a snooze, or a "ring now"
 * request (find me). [alarmId] is null for ring-now; [snoozeMinutes] null = no snooze button.
 */
data class RingRequest(
    val alarmId: String?,
    val label: String,
    val soundId: String?,
    val volume: Int,
    val rampSeconds: Int,
    val vibrate: Boolean,
    val snoozeMinutes: Int?,
    val overrideDnd: Boolean,
    val maxMinutes: Int,
    val isSnooze: Boolean = false,
    val isFindMe: Boolean = false,
) {
    fun toJson(): String = JSONObject().apply {
        put("alarm_id", alarmId ?: JSONObject.NULL)
        put("label", label)
        put("sound_id", soundId ?: JSONObject.NULL)
        put("volume", volume)
        put("ramp_seconds", rampSeconds)
        put("vibrate", vibrate)
        put("snooze_minutes", snoozeMinutes ?: JSONObject.NULL)
        put("override_dnd", overrideDnd)
        put("max_minutes", maxMinutes)
        put("is_snooze", isSnooze)
        put("is_find_me", isFindMe)
    }.toString()

    companion object {
        /** Alarms ring for 10 minutes, then stop on their own like the stock Clock app. */
        fun forAlarm(a: Alarm) = RingRequest(
            alarmId = a.id, label = a.label.ifBlank { "Alarm" }, soundId = a.soundId, volume = a.volume,
            rampSeconds = a.rampSeconds, vibrate = a.vibrate, snoozeMinutes = a.snoozeMinutes,
            overrideDnd = false, maxMinutes = 10,
        )

        /** Someone texted "find me": loudest possible, through Do Not Disturb, until dismissed. */
        fun findMe() = RingRequest(
            alarmId = null, label = "Find my phone", soundId = null, volume = 100, rampSeconds = 0,
            vibrate = true, snoozeMinutes = null, overrideDnd = true, maxMinutes = 30, isFindMe = true,
        )

        fun fromCommand(p: JSONObject) = RingRequest(
            alarmId = null,
            label = if (p.optString("reason") == "agent") "Your assistant is ringing your phone" else "Ringing",
            soundId = p.optNullableString("sound_id"),
            volume = p.optInt("volume", 100).coerceIn(0, 100),
            rampSeconds = 0,
            vibrate = true,
            snoozeMinutes = null,
            overrideDnd = p.optBoolean("override_dnd", true),
            maxMinutes = p.optInt("max_minutes", 10).coerceIn(1, 30),
        )

        fun fromJson(s: String): RingRequest {
            val o = JSONObject(s)
            return RingRequest(
                alarmId = o.optNullableString("alarm_id"),
                label = o.optString("label", "Alarm"),
                soundId = o.optNullableString("sound_id"),
                volume = o.optInt("volume", 80),
                rampSeconds = o.optInt("ramp_seconds", 0),
                vibrate = o.optBoolean("vibrate", true),
                snoozeMinutes = if (o.isNull("snooze_minutes")) null else o.optInt("snooze_minutes", 9),
                overrideDnd = o.optBoolean("override_dnd", false),
                maxMinutes = o.optInt("max_minutes", 10),
                isSnooze = o.optBoolean("is_snooze", false),
                isFindMe = o.optBoolean("is_find_me", false),
            )
        }
    }
}
