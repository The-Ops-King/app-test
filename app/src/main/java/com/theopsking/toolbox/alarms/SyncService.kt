package com.theopsking.toolbox.alarms

import android.app.ForegroundServiceStartNotAllowedException
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.net.ConnectivityManager
import android.net.Network
import android.os.IBinder
import android.util.Log
import com.theopsking.toolbox.MainActivity
import com.theopsking.toolbox.R
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import org.json.JSONObject
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger

/**
 * Keeps one WebSocket open to Supabase Realtime so a change from the agent
 * reaches the phone in seconds. Messages on the channel carry no data: any
 * message just triggers [AlarmSync], which asks the server (with the device
 * token) what actually changed. Also syncs every 15 minutes as a safety net.
 */
class SyncService : Service() {

    companion object {
        private const val TAG = "SyncService"
        private const val CHANNEL = "sync"
        private const val NOTIFICATION_ID = 7
        private const val ACTION_SYNC = "sync"

        private val _connected = MutableStateFlow(false)
        val connected: StateFlow<Boolean> = _connected.asStateFlow()

        fun start(context: Context) {
            AlarmStore.init(context)
            if (AlarmStore.pairing() == null) return
            try {
                context.startForegroundService(Intent(context, SyncService::class.java))
            } catch (e: ForegroundServiceStartNotAllowedException) {
                Log.w(TAG, "not allowed to start from here; will start next time the app opens", e)
            } catch (e: IllegalStateException) {
                Log.w(TAG, "could not start sync service", e)
            }
        }

        /** Ask for a sync soon (e.g. after a local edit). Starts the service if needed. */
        fun requestSync(context: Context) {
            AlarmStore.init(context)
            if (AlarmStore.pairing() == null) return
            try {
                context.startForegroundService(Intent(context, SyncService::class.java).setAction(ACTION_SYNC))
            } catch (e: Exception) {
                Log.w(TAG, "could not request sync", e)
            }
        }
    }

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private val syncRequests = Channel<Unit>(Channel.CONFLATED)
    private val client = OkHttpClient.Builder()
        .pingInterval(30, TimeUnit.SECONDS) // detects dead connections (e.g. after switching networks)
        .readTimeout(0, TimeUnit.MILLISECONDS)
        .build()
    private var socket: WebSocket? = null
    private var heartbeat: Job? = null
    private var reconnectJob: Job? = null
    private var backoffMs = 2_000L
    private val ref = AtomicInteger(0)
    private var networkCallback: ConnectivityManager.NetworkCallback? = null

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onCreate() {
        super.onCreate()
        AlarmStore.init(this)
        startForeground(NOTIFICATION_ID, notification(), ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE)

        scope.launch {
            for (unused in syncRequests) {
                AlarmSync.sync(this@SyncService)
                if (socket == null && reconnectJob?.isActive != true) connect()
            }
        }
        scope.launch {
            while (isActive) {
                syncRequests.trySend(Unit)
                delay(15 * 60_000L)
            }
        }
        networkCallback = object : ConnectivityManager.NetworkCallback() {
            override fun onAvailable(network: Network) {
                backoffMs = 2_000L
                if (!_connected.value) reconnectNow()
                syncRequests.trySend(Unit)
            }
        }.also { getSystemService(ConnectivityManager::class.java).registerDefaultNetworkCallback(it) }
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (AlarmStore.pairing() == null) {
            stopSelf()
            return START_NOT_STICKY
        }
        syncRequests.trySend(Unit)
        return START_STICKY
    }

    private fun connect() {
        val cfg = RealtimeConfig.load(this) ?: return // first sync stores it, then connects
        socket?.cancel()
        socket = client.newWebSocket(Request.Builder().url(cfg.url).build(), object : WebSocketListener() {
            override fun onOpen(webSocket: WebSocket, response: Response) {
                webSocket.send(message(cfg.topic, "phx_join", JSONObject().put("config", JSONObject()
                    .put("broadcast", JSONObject().put("self", false).put("ack", false))
                    .put("presence", JSONObject().put("key", ""))
                    .put("private", false))))
                heartbeat?.cancel()
                heartbeat = scope.launch {
                    while (isActive) {
                        delay(25_000)
                        webSocket.send(message("phoenix", "heartbeat", JSONObject()))
                    }
                }
            }

            override fun onMessage(webSocket: WebSocket, text: String) {
                val msg = runCatching { JSONObject(text) }.getOrNull() ?: return
                when (msg.optString("event")) {
                    "phx_reply" -> if (msg.optString("topic") == cfg.topic) {
                        val ok = msg.optJSONObject("payload")?.optString("status") == "ok"
                        _connected.value = ok
                        if (ok) {
                            backoffMs = 2_000L
                            syncRequests.trySend(Unit) // catch up on anything missed while offline
                        }
                    }
                    "broadcast" -> syncRequests.trySend(Unit)
                    "phx_error", "phx_close" -> if (webSocket === socket) scheduleReconnect()
                }
            }

            override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
                Log.w(TAG, "realtime connection failed", t)
                if (webSocket === socket) scheduleReconnect()
            }

            override fun onClosed(webSocket: WebSocket, code: Int, reason: String) {
                if (webSocket === socket) scheduleReconnect()
            }
        })
    }

    private fun message(topic: String, event: String, payload: JSONObject) = JSONObject()
        .put("topic", topic).put("event", event).put("payload", payload)
        .put("ref", ref.incrementAndGet().toString()).toString()

    private fun scheduleReconnect() {
        _connected.value = false
        heartbeat?.cancel()
        socket = null
        if (reconnectJob?.isActive == true) return
        reconnectJob = scope.launch {
            delay(backoffMs)
            backoffMs = (backoffMs * 2).coerceAtMost(60_000L)
            connect()
        }
    }

    private fun reconnectNow() {
        reconnectJob?.cancel()
        scope.launch { connect() }
    }

    override fun onDestroy() {
        networkCallback?.let { getSystemService(ConnectivityManager::class.java).unregisterNetworkCallback(it) }
        socket?.close(1000, null)
        _connected.value = false
        scope.cancel()
        super.onDestroy()
    }

    private fun notification(): Notification {
        val nm = getSystemService(NotificationManager::class.java)
        nm.createNotificationChannel(
            NotificationChannel(CHANNEL, "Assistant connection", NotificationManager.IMPORTANCE_MIN).apply {
                description = "Keeps alarms in sync with your assistant. You can hide this notification."
                setShowBadge(false)
            },
        )
        val open = PendingIntent.getActivity(
            this, 1, Intent(this, MainActivity::class.java).putExtra(MainActivity.EXTRA_OPEN_APP, "alarms"),
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
        return Notification.Builder(this, CHANNEL)
            .setSmallIcon(R.drawable.ic_alarm)
            .setContentTitle("Alarms connected")
            .setContentText("Your assistant can update alarms instantly")
            .setContentIntent(open)
            .setOngoing(true)
            .build()
    }
}
