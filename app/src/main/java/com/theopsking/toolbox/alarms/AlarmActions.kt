package com.theopsking.toolbox.alarms

import android.content.Context
import android.media.AudioAttributes
import android.media.AudioManager
import android.media.MediaPlayer
import android.media.RingtoneManager
import android.net.Uri
import android.provider.Settings
import java.time.LocalDate
import java.time.LocalTime
import java.time.ZoneId
import java.time.ZonedDateTime

/** Phone-side edits: apply locally, reschedule, and queue for the server. */
object AlarmActions {
    fun save(context: Context, alarm: Alarm) {
        AlarmStore.saveLocal(alarm)
        AlarmScheduler.rescheduleAll(context)
        SyncService.requestSync(context)
    }

    fun delete(context: Context, id: String) {
        AlarmStore.deleteLocal(id)
        AlarmScheduler.rescheduleAll(context)
        SyncService.requestSync(context)
    }

    /** Turning a past one-time alarm back on moves it to the next time that clock time comes up. */
    fun setEnabled(context: Context, alarm: Alarm, enabled: Boolean) {
        var next = alarm.copy(enabled = enabled)
        if (enabled && !alarm.isRepeating && (alarm.fireAt ?: 0) <= System.currentTimeMillis()) {
            val zone = ZoneId.systemDefault()
            val time = java.time.Instant.ofEpochMilli(alarm.fireAt ?: 0).atZone(zone).toLocalTime()
            next = next.copy(fireAt = nextOccurrence(time, null, zone))
        }
        save(context, next)
    }

    /**
     * "Just this once" for a repeating alarm: skips its next ring and keeps it on.
     * Returns the skipped date, or null if the alarm has no upcoming ring.
     */
    fun skipNext(context: Context, alarm: Alarm): LocalDate? {
        val zone = ZoneId.systemDefault()
        val next = NextFire.after(alarm.copy(enabled = true), java.time.Instant.now(), zone) ?: return null
        val date = java.time.Instant.ofEpochMilli(next).atZone(zone).toLocalDate()
        val today = LocalDate.now(zone).toString()
        val kept = alarm.skipDates.filter { it >= today } // past skips are no longer needed
        save(context, alarm.copy(enabled = true, skipDates = (kept + date.toString()).distinct().sorted()))
        return date
    }

    /** Undoes the owner's upcoming skips (the calendar's own skips stay). */
    fun clearSkips(context: Context, alarm: Alarm) {
        val today = LocalDate.now(ZoneId.systemDefault()).toString()
        save(context, alarm.copy(skipDates = alarm.skipDates.filter { it < today }))
    }

    /** The given time on [date], or the next time it comes up from now when [date] is null. */
    fun nextOccurrence(time: LocalTime, date: LocalDate?, zone: ZoneId = ZoneId.systemDefault()): Long {
        val now = ZonedDateTime.now(zone)
        var at = ZonedDateTime.of(date ?: now.toLocalDate(), time.withSecond(0).withNano(0), zone)
        if (date == null && !at.isAfter(now)) at = at.plusDays(1)
        return at.toInstant().toEpochMilli()
    }
}

/** Plays a few seconds of a sound at a given alarm volume, then restores the volume. */
class SoundPreview(private val context: Context) {
    private var player: MediaPlayer? = null
    private var restore: Int? = null
    private val audio = context.getSystemService(AudioManager::class.java)
    private val handler = android.os.Handler(android.os.Looper.getMainLooper())

    fun play(soundId: String?, volume: Int) {
        stop()
        val uri: Uri = AlarmStore.soundFileFor(soundId)?.let(Uri::fromFile)
            ?: RingtoneManager.getActualDefaultRingtoneUri(context, RingtoneManager.TYPE_ALARM)
            ?: Settings.System.DEFAULT_ALARM_ALERT_URI
        val max = audio.getStreamMaxVolume(AudioManager.STREAM_ALARM)
        restore = audio.getStreamVolume(AudioManager.STREAM_ALARM)
        runCatching { audio.setStreamVolume(AudioManager.STREAM_ALARM, Math.round(max * volume / 100f), 0) }
        player = runCatching {
            MediaPlayer().apply {
                setAudioAttributes(AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_ALARM).build())
                setDataSource(context, uri)
                prepare()
                start()
            }
        }.getOrNull()
        handler.postDelayed({ stop() }, 4_000)
    }

    fun stop() {
        handler.removeCallbacksAndMessages(null)
        player?.runCatching { stop(); release() }
        player = null
        restore?.let { runCatching { audio.setStreamVolume(AudioManager.STREAM_ALARM, it, 0) } }
        restore = null
    }
}
