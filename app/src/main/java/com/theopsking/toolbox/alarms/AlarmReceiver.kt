package com.theopsking.toolbox.alarms

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent

/** Fired by AlarmManager. Starts the ringing service and keeps the schedule current. */
class AlarmReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        if (intent.action != AlarmScheduler.ACTION_FIRE) return
        AlarmStore.init(context)
        val key = intent.getStringExtra(AlarmScheduler.EXTRA_KEY) ?: return
        var request = intent.getStringExtra(AlarmScheduler.EXTRA_REQUEST)?.let(RingRequest::fromJson) ?: return

        val isScheduledAlarm = key != "now" && !key.startsWith("snooze:")
        if (isScheduledAlarm) {
            // Use the alarm as it is now, in case it was edited after being scheduled.
            val alarm = AlarmStore.alarm(key)
            if (alarm == null || !alarm.enabled) {
                AlarmScheduler.rescheduleAll(context)
                return
            }
            request = RingRequest.forAlarm(alarm)
            if (!alarm.isRepeating) {
                // One-time alarms switch themselves off after ringing, like the stock Clock app.
                AlarmStore.saveLocal(alarm.copy(enabled = false))
                SyncService.requestSync(context)
            }
        }
        RingService.start(context, request)
        AlarmScheduler.rescheduleAll(context)
    }
}

/** Alarms are cleared on reboot and must follow time/timezone changes. */
class BootReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        AlarmStore.init(context)
        AlarmScheduler.rescheduleAll(context)
        if (intent.action != Intent.ACTION_LOCKED_BOOT_COMPLETED) SyncService.start(context)
    }
}
