package com.theopsking.toolbox.alarms

import android.app.AlarmManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import com.theopsking.toolbox.MainActivity
import java.time.Instant
import java.time.ZoneId

/**
 * Hands alarms to Android's AlarmManager with setAlarmClock: exact, allowed in
 * Doze, shown in the status bar, and it lets the receiver start the ringing service.
 */
object AlarmScheduler {
    const val ACTION_FIRE = "com.theopsking.toolbox.alarms.FIRE"
    const val EXTRA_KEY = "key"
    const val EXTRA_REQUEST = "request"
    private const val PREFS = "alarm_schedule"

    fun rescheduleAll(context: Context) {
        val now = Instant.now()
        val zone = ZoneId.systemDefault()
        val scheduled = mutableSetOf<String>()
        for (alarm in AlarmStore.state.value.alarms) {
            val at = NextFire.after(alarm, now, zone) ?: continue
            set(context, alarm.id, at, RingRequest.forAlarm(alarm))
            scheduled += alarm.id
        }
        val prefs = prefs(context)
        val previous = prefs.getStringSet("ids", emptySet()).orEmpty()
        (previous - scheduled).forEach { cancel(context, it) }
        prefs.edit().putStringSet("ids", scheduled).apply()
    }

    fun snooze(context: Context, request: RingRequest, minutes: Int) {
        val at = System.currentTimeMillis() + minutes * 60_000L
        set(context, "snooze:${request.alarmId ?: "now"}", at, request.copy(isSnooze = true))
    }

    fun cancelSnooze(context: Context, alarmId: String?) = cancel(context, "snooze:${alarmId ?: "now"}")

    /** Ring right away (find me, or the agent's ring_phone), via the same exempt path as alarms. */
    fun ringNow(context: Context, request: RingRequest) {
        set(context, "now", System.currentTimeMillis() + 250, request)
    }

    private fun set(context: Context, key: String, at: Long, request: RingRequest) {
        val am = context.getSystemService(AlarmManager::class.java)
        val show = PendingIntent.getActivity(
            context, 0,
            Intent(context, MainActivity::class.java).putExtra(MainActivity.EXTRA_OPEN_APP, "alarms"),
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
        am.setAlarmClock(AlarmManager.AlarmClockInfo(at, show), firePending(context, key, request))
    }

    private fun cancel(context: Context, key: String) {
        val pi = PendingIntent.getBroadcast(
            context, key.hashCode(), fireIntent(context, key, null),
            PendingIntent.FLAG_NO_CREATE or PendingIntent.FLAG_IMMUTABLE,
        ) ?: return
        context.getSystemService(AlarmManager::class.java).cancel(pi)
        pi.cancel()
    }

    private fun firePending(context: Context, key: String, request: RingRequest) = PendingIntent.getBroadcast(
        context, key.hashCode(), fireIntent(context, key, request),
        PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
    )

    private fun fireIntent(context: Context, key: String, request: RingRequest?) =
        Intent(context, AlarmReceiver::class.java).setAction(ACTION_FIRE).putExtra(EXTRA_KEY, key).apply {
            if (request != null) putExtra(EXTRA_REQUEST, request.toJson())
        }

    // Device-protected so alarms can be rescheduled after a reboot, before unlock.
    private fun prefs(context: Context) =
        context.createDeviceProtectedStorageContext().getSharedPreferences(PREFS, Context.MODE_PRIVATE)
}
