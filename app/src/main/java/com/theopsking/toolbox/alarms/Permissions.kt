package com.theopsking.toolbox.alarms

import android.Manifest
import android.app.AlarmManager
import android.app.NotificationManager
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.PowerManager
import android.provider.Settings

/** One thing Android must allow before alarms (or find me) work reliably. */
data class PermissionItem(
    val id: String,
    val title: String,
    val why: String,
    val granted: Boolean,
    val settingsIntent: Intent?,
    val note: String? = null,
)

object Permissions {
    fun check(context: Context): List<PermissionItem> {
        val pkg = Uri.parse("package:${context.packageName}")
        val nm = context.getSystemService(NotificationManager::class.java)
        val am = context.getSystemService(AlarmManager::class.java)
        val pm = context.getSystemService(PowerManager::class.java)
        val listener = ComponentName(context, FindMeListener::class.java)
        return listOf(
            PermissionItem(
                id = "notifications",
                title = "Notifications",
                why = "Alarms show over the lock screen through a notification. Without this they ring with no screen.",
                granted = Build.VERSION.SDK_INT < 33 ||
                    context.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED,
                settingsIntent = null, // asked with the system dialog instead
            ),
            PermissionItem(
                id = "full_screen",
                title = "Full-screen alarms",
                why = "Lets a ringing alarm take over the screen when the phone is locked.",
                granted = Build.VERSION.SDK_INT < 34 || nm.canUseFullScreenIntent(),
                settingsIntent = if (Build.VERSION.SDK_INT >= 34) Intent(Settings.ACTION_MANAGE_APP_USE_FULL_SCREEN_INTENT, pkg) else null,
            ),
            PermissionItem(
                id = "exact",
                title = "Exact alarms",
                why = "Lets alarms ring at the exact minute.",
                granted = Build.VERSION.SDK_INT < 31 || am.canScheduleExactAlarms(),
                settingsIntent = if (Build.VERSION.SDK_INT >= 31) Intent(Settings.ACTION_REQUEST_SCHEDULE_EXACT_ALARM, pkg) else null,
            ),
            PermissionItem(
                id = "battery",
                title = "Unrestricted battery",
                why = "Keeps the connection to your assistant open so changes arrive instantly.",
                granted = pm.isIgnoringBatteryOptimizations(context.packageName),
                settingsIntent = Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, pkg),
            ),
            PermissionItem(
                id = "find_me",
                title = "Find me: read texts",
                why = "Watches incoming texts for a message that says exactly \"find me\". Nothing leaves the phone.",
                granted = if (Build.VERSION.SDK_INT >= 27) nm.isNotificationListenerAccessGranted(listener) else false,
                settingsIntent = if (Build.VERSION.SDK_INT >= 30) {
                    Intent(Settings.ACTION_NOTIFICATION_LISTENER_DETAIL_SETTINGS)
                        .putExtra(Settings.EXTRA_NOTIFICATION_LISTENER_COMPONENT_NAME, listener.flattenToString())
                } else {
                    Intent(Settings.ACTION_NOTIFICATION_LISTENER_SETTINGS)
                },
                note = "If Android says \"Restricted setting\": tap App info below, then the ⋮ menu, then \"Allow restricted settings\", and try again.",
            ),
            PermissionItem(
                id = "dnd",
                title = "Find me: beat Do Not Disturb",
                why = "Lets a find-me ring turn Do Not Disturb off so you can hear it.",
                granted = nm.isNotificationPolicyAccessGranted,
                settingsIntent = Intent(Settings.ACTION_NOTIFICATION_POLICY_ACCESS_SETTINGS),
            ),
        )
    }

    fun appInfoIntent(context: Context) =
        Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:${context.packageName}"))
}
