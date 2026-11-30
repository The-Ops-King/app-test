package com.theopsking.toolbox.alarms

import android.app.Notification
import android.os.Bundle
import android.service.notification.NotificationListenerService
import android.service.notification.StatusBarNotification
import android.util.Log

/**
 * Watches incoming message notifications (SMS, RCS and other chat apps) for a
 * message that is exactly "find me", and rings the phone at full volume.
 * Works offline: nothing leaves the phone.
 */
class FindMeListener : NotificationListenerService() {

    private val handled = LinkedHashMap<String, Long>()

    override fun onNotificationPosted(sbn: StatusBarNotification) {
        if (sbn.packageName == packageName) return
        val n = sbn.notification ?: return
        if (n.flags and Notification.FLAG_GROUP_SUMMARY != 0) return
        val (text, sentAt) = latestMessage(n.extras, n.`when`) ?: return
        if (!isFindMe(text)) return

        // The same message can be re-posted (e.g. when the conversation updates); ring once per message.
        val id = "${sbn.packageName}|${sbn.key}|$sentAt"
        val now = System.currentTimeMillis()
        synchronized(handled) {
            handled.entries.removeAll { now - it.value > 3_600_000 }
            if (handled.containsKey(id)) return
            handled[id] = now
        }
        Log.i(TAG, "find me from ${sbn.packageName}")
        AlarmStore.init(this)
        AlarmScheduler.ringNow(this, RingRequest.findMe())
    }

    /** Newest message in a messaging-style notification, or the plain text. */
    private fun latestMessage(extras: Bundle, postedAt: Long): Pair<String, Long>? {
        val messages = if (android.os.Build.VERSION.SDK_INT >= android.os.Build.VERSION_CODES.TIRAMISU) {
            extras.getParcelableArray(Notification.EXTRA_MESSAGES, android.os.Parcelable::class.java)
        } else {
            @Suppress("DEPRECATION")
            extras.getParcelableArray(Notification.EXTRA_MESSAGES)
        }
        if (!messages.isNullOrEmpty()) {
            val last = messages.last() as? Bundle ?: return null
            val text = last.getCharSequence("text")?.toString() ?: return null
            return text to last.getLong("time")
        }
        val text = extras.getCharSequence(Notification.EXTRA_TEXT)?.toString() ?: return null
        return text to postedAt
    }

    companion object {
        private const val TAG = "FindMe"

        /** "Find me", "find me!!", "FIND ME 🙏" match; "can you find me a table" doesn't. */
        fun isFindMe(text: String): Boolean =
            text.lowercase()
                .replace(Regex("[^\\p{L}\\p{N}\\s]"), " ")
                .trim()
                .replace(Regex("\\s+"), " ") == "find me"
    }
}
