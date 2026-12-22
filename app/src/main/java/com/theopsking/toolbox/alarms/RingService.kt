package com.theopsking.toolbox.alarms

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.media.AudioAttributes
import android.media.AudioManager
import android.media.MediaPlayer
import android.media.RingtoneManager
import android.net.Uri
import android.os.Build
import android.os.IBinder
import android.os.PowerManager
import android.os.VibrationAttributes
import android.os.VibrationEffect
import android.os.Vibrator
import android.os.VibratorManager
import android.provider.Settings
import android.util.Log
import com.theopsking.toolbox.R
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch

/**
 * Plays an alarm on the alarm audio stream as a foreground service, with a
 * full-screen notification that opens [RingActivity] over the lock screen.
 * Volume and Do Not Disturb changes are undone when it stops.
 */
class RingService : Service() {

    data class Ringing(val request: RingRequest, val startedAt: Long)

    companion object {
        private const val TAG = "RingService"
        private const val ACTION_RING = "ring"
        private const val ACTION_DISMISS = "dismiss"
        private const val ACTION_SNOOZE = "snooze"
        private const val CHANNEL = "ringing"
        private const val NOTIFICATION_ID = 42

        private val _ringing = MutableStateFlow<Ringing?>(null)
        val ringing: StateFlow<Ringing?> = _ringing.asStateFlow()

        fun start(context: Context, request: RingRequest) {
            val intent = Intent(context, RingService::class.java).setAction(ACTION_RING)
                .putExtra(AlarmScheduler.EXTRA_REQUEST, request.toJson())
            context.startForegroundService(intent)
        }

        fun dismiss(context: Context) {
            if (_ringing.value != null) context.startService(Intent(context, RingService::class.java).setAction(ACTION_DISMISS))
        }

        fun snooze(context: Context) {
            if (_ringing.value != null) context.startService(Intent(context, RingService::class.java).setAction(ACTION_SNOOZE))
        }

        /** Remote "stop ringing". */
        fun stop(context: Context) = dismiss(context)
    }

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main)
    private var player: MediaPlayer? = null
    private var rampJob: Job? = null
    private var timeoutJob: Job? = null
    private var wakeLock: PowerManager.WakeLock? = null
    private var restoreVolume: Int? = null
    private var restoreFilter: Int? = null

    private val audio get() = getSystemService(AudioManager::class.java)
    private val notifications get() = getSystemService(NotificationManager::class.java)

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        AlarmStore.init(this)
        when (intent?.action) {
            ACTION_RING -> {
                val request = intent.getStringExtra(AlarmScheduler.EXTRA_REQUEST)?.let(RingRequest::fromJson)
                if (request == null) {
                    stopSelf()
                } else {
                    ring(request)
                }
            }
            ACTION_SNOOZE -> {
                _ringing.value?.request?.let { r ->
                    r.snoozeMinutes?.let { AlarmScheduler.snooze(this, r, it) }
                }
                stopSelf()
            }
            ACTION_DISMISS -> stopSelf()
            else -> if (_ringing.value == null) stopSelf()
        }
        return START_NOT_STICKY
    }

    private fun ring(request: RingRequest) {
        // A new ring replaces whatever was playing.
        stopPlayback()
        if (request.alarmId != null) AlarmScheduler.cancelSnooze(this, request.alarmId)
        _ringing.value = Ringing(request, System.currentTimeMillis())

        startForeground(NOTIFICATION_ID, notification(request), ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK)
        wakeLock = getSystemService(PowerManager::class.java)
            .newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "toolbox:ring")
            .apply { acquire((request.maxMinutes + 1) * 60_000L) }

        if (request.overrideDnd && notifications.isNotificationPolicyAccessGranted) {
            val current = notifications.currentInterruptionFilter
            if (current != NotificationManager.INTERRUPTION_FILTER_ALL) {
                restoreFilter = current
                notifications.setInterruptionFilter(NotificationManager.INTERRUPTION_FILTER_ALL)
            }
        }

        val max = audio.getStreamMaxVolume(AudioManager.STREAM_ALARM)
        val target = if (request.volume <= 0) 0 else maxOf(1, Math.round(max * request.volume / 100f))
        restoreVolume = audio.getStreamVolume(AudioManager.STREAM_ALARM)
        runCatching { audio.setStreamVolume(AudioManager.STREAM_ALARM, target, 0) }

        player = startPlayer(request)
        if (request.vibrate) vibrate()
        timeoutJob = scope.launch {
            delay(request.maxMinutes * 60_000L)
            stopSelf()
        }
    }

    /** Custom sound, then the phone's default alarm, then its ringtone: something always plays. */
    private fun startPlayer(request: RingRequest): MediaPlayer? {
        val candidates = buildList {
            AlarmStore.soundFileFor(request.soundId)?.let { add(Uri.fromFile(it)) }
            RingtoneManager.getActualDefaultRingtoneUri(this@RingService, RingtoneManager.TYPE_ALARM)?.let(::add)
            add(Settings.System.DEFAULT_ALARM_ALERT_URI)
            RingtoneManager.getActualDefaultRingtoneUri(this@RingService, RingtoneManager.TYPE_RINGTONE)?.let(::add)
            add(Settings.System.DEFAULT_RINGTONE_URI)
        }
        for (uri in candidates) {
            try {
                val mp = MediaPlayer().apply {
                    setAudioAttributes(
                        AudioAttributes.Builder()
                            .setUsage(AudioAttributes.USAGE_ALARM)
                            .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                            .build(),
                    )
                    setDataSource(this@RingService, uri)
                    isLooping = true
                    prepare()
                }
                if (request.rampSeconds > 0) {
                    mp.setVolume(0.05f, 0.05f)
                    rampJob = scope.launch {
                        val steps = request.rampSeconds * 4
                        for (i in 1..steps) {
                            delay(250)
                            val v = 0.05f + 0.95f * i / steps
                            runCatching { mp.setVolume(v, v) }
                        }
                    }
                }
                mp.start()
                return mp
            } catch (e: Exception) {
                Log.w(TAG, "can't play $uri, trying the next sound", e)
            }
        }
        return null
    }

    private fun vibrate() {
        val vibrator = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            getSystemService(VibratorManager::class.java).defaultVibrator
        } else {
            @Suppress("DEPRECATION")
            getSystemService(Vibrator::class.java)
        }
        val effect = VibrationEffect.createWaveform(longArrayOf(0, 800, 600), 0)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            vibrator.vibrate(effect, VibrationAttributes.createForUsage(VibrationAttributes.USAGE_ALARM))
        } else {
            @Suppress("DEPRECATION")
            vibrator.vibrate(effect, AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_ALARM).build())
        }
    }

    private fun stopPlayback() {
        rampJob?.cancel()
        timeoutJob?.cancel()
        player?.runCatching { stop(); release() }
        player = null
        val vibrator = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            getSystemService(VibratorManager::class.java).defaultVibrator
        } else {
            @Suppress("DEPRECATION")
            getSystemService(Vibrator::class.java)
        }
        vibrator.cancel()
        restoreVolume?.let { runCatching { audio.setStreamVolume(AudioManager.STREAM_ALARM, it, 0) } }
        restoreVolume = null
        restoreFilter?.let { runCatching { notifications.setInterruptionFilter(it) } }
        restoreFilter = null
        wakeLock?.takeIf { it.isHeld }?.release()
        wakeLock = null
    }

    override fun onDestroy() {
        stopPlayback()
        _ringing.value = null
        scope.cancel()
        super.onDestroy()
    }

    private fun notification(request: RingRequest): Notification {
        val channel = NotificationChannel(CHANNEL, "Ringing alarms", NotificationManager.IMPORTANCE_HIGH).apply {
            setSound(null, null) // the service plays the sound itself
            enableVibration(false)
            setBypassDnd(true)
            lockscreenVisibility = Notification.VISIBILITY_PUBLIC
        }
        notifications.createNotificationChannel(channel)
        val fullScreen = PendingIntent.getActivity(
            this, 0, Intent(this, RingActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_NO_USER_ACTION),
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
        fun action(name: String, code: Int) = PendingIntent.getService(
            this, code, Intent(this, RingService::class.java).setAction(name),
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
        return Notification.Builder(this, CHANNEL)
            .setSmallIcon(R.drawable.ic_alarm)
            .setContentTitle(request.label)
            .setContentText(if (request.isFindMe) "Someone texted \"find me\"" else "Alarm")
            .setCategory(Notification.CATEGORY_ALARM)
            .setVisibility(Notification.VISIBILITY_PUBLIC)
            .setOngoing(true)
            .setFullScreenIntent(fullScreen, true)
            .setContentIntent(fullScreen)
            // Android 14+ lets the notification be swiped away while the service keeps
            // playing, which would leave no button to stop it. Swiping it away dismisses.
            .setDeleteIntent(action(ACTION_DISMISS, 3))
            .apply {
                if (request.snoozeMinutes != null) {
                    addAction(Notification.Action.Builder(null, "Snooze", action(ACTION_SNOOZE, 1)).build())
                }
                addAction(Notification.Action.Builder(null, "Dismiss", action(ACTION_DISMISS, 2)).build())
            }
            .build()
    }
}
