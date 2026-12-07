package com.theopsking.toolbox.alarms

import java.time.DayOfWeek
import java.time.Instant
import java.time.LocalTime
import java.time.ZoneId
import java.time.ZonedDateTime

object NextFire {
    private const val MAX_LOOKAHEAD_DAYS = 400

    /**
     * Epoch millis of the next time [alarm] should ring after [now], or null if it
     * won't ring (disabled, or a one-time alarm already in the past). Repeating
     * alarms use wall-clock time in [zone], so they follow the phone across
     * timezones and DST like the stock Clock app. Skipped dates are passed over.
     */
    fun after(alarm: Alarm, now: Instant, zone: ZoneId): Long? {
        if (!alarm.enabled) return null
        if (!alarm.isRepeating) return alarm.fireAt?.takeIf { it > now.toEpochMilli() }
        val time = LocalTime.parse(alarm.time ?: return null)
        val days = alarm.days.toSet().ifEmpty { return null }
        val start = now.atZone(zone)
        // Far enough to get past any run of skipped dates (the sync looks 30 days ahead).
        for (offset in 0..MAX_LOOKAHEAD_DAYS) {
            val date = start.toLocalDate().plusDays(offset.toLong())
            if (date.dayOfWeek.value !in days || alarm.skips(date.toString())) continue
            // ZonedDateTime.of shifts a time inside a DST gap forward, so it still rings.
            val candidate = ZonedDateTime.of(date, time, zone)
            if (candidate.toInstant().isAfter(now)) return candidate.toInstant().toEpochMilli()
        }
        return null
    }

    /** "Weekdays", "Every day", "Mon, Wed, Fri" for repeating alarms. */
    fun describeDays(days: List<Int>): String {
        val set = days.toSortedSet()
        return when (set) {
            setOf(1, 2, 3, 4, 5, 6, 7) -> "Every day"
            setOf(1, 2, 3, 4, 5) -> "Weekdays"
            setOf(6, 7) -> "Weekends"
            else -> set.joinToString(", ") {
                DayOfWeek.of(it).getDisplayName(java.time.format.TextStyle.SHORT, java.util.Locale.getDefault())
            }
        }
    }
}
