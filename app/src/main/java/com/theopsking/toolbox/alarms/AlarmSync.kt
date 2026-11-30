package com.theopsking.toolbox.alarms

import android.content.Context
import android.util.Log
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import java.io.File
import java.net.HttpURLConnection
import java.net.URL

/**
 * One sync pass: send queued phone edits, pull the server's list, fetch sounds,
 * reschedule, and act on ring/stop commands. Safe to call any time; calls are serialized.
 */
object AlarmSync {
    private const val TAG = "AlarmSync"
    private val mutex = Mutex()

    suspend fun sync(context: Context): Result<Unit> = withContext(Dispatchers.IO) {
        mutex.withLock {
            val pairing = AlarmStore.pairing() ?: return@withLock Result.failure(IllegalStateException("not paired"))
            val api = ApiClient(pairing)
            runCatching {
                pushPending(api)
                pull(context, api)
            }.onFailure { e ->
                Log.w(TAG, "sync failed", e)
                AlarmStore.update { it.copy(lastError = e.message ?: e.javaClass.simpleName) }
            }
        }
    }

    private fun pushPending(api: ApiClient) {
        for (op in AlarmStore.state.value.pending) {
            try {
                when (op.op) {
                    PendingOp.CREATE -> api.createAlarm(op.alarm)
                    PendingOp.UPDATE -> api.updateAlarm(op.alarm)
                    PendingOp.DELETE -> api.deleteAlarm(op.alarm.id)
                }
            } catch (e: ApiException) {
                // 404: already gone on the server. 400: the server refuses it (e.g. a
                // one-time alarm now in the past). Either way, retrying won't help.
                if (e.status != 404 && e.status != 400) throw e
                Log.w(TAG, "dropping ${op.op} for ${op.alarm.id}: ${e.message}")
            }
            AlarmStore.update { s -> s.copy(pending = s.pending.filterNot { it == op }) }
        }
    }

    private fun pull(context: Context, api: ApiClient) {
        val json = api.sync(AlarmStore.state.value.commandCursor)
        val alarms = json.getJSONArray("alarms").objects().map(Alarm::fromJson)
        val sounds = json.getJSONArray("sounds").objects().map(Sound::fromJson)
        val commands = json.getJSONArray("commands").objects()
        val cursor = json.optLong("command_cursor", 0)
        json.optJSONObject("realtime")?.let { RealtimeConfig.save(context, it) }

        downloadSounds(sounds)
        AlarmStore.update { s ->
            // Edits made while this sync ran stay on top of the server's list.
            var merged = alarms
            for (op in s.pending) {
                merged = when (op.op) {
                    PendingOp.DELETE -> merged.filterNot { it.id == op.alarm.id }
                    else -> merged.filterNot { it.id == op.alarm.id } + op.alarm
                }
            }
            s.copy(alarms = merged, sounds = sounds, commandCursor = maxOf(s.commandCursor, cursor),
                lastSyncAt = System.currentTimeMillis(), lastError = null)
        }
        AlarmScheduler.rescheduleAll(context)

        for (c in commands) {
            when (c.getString("type")) {
                "ring" -> AlarmScheduler.ringNow(context, RingRequest.fromCommand(c.getJSONObject("payload")))
                "stop" -> RingService.stop(context)
            }
        }
    }

    private fun downloadSounds(sounds: List<Sound>) {
        val keep = sounds.map { AlarmStore.soundFile(it).name }.toSet()
        for (sound in sounds) {
            val target = AlarmStore.soundFile(sound)
            if (target.isFile && target.length() > 0) continue
            val url = sound.url ?: continue
            try {
                target.parentFile?.mkdirs()
                val tmp = File(target.parentFile, "${target.name}.part")
                val conn = URL(url).openConnection() as HttpURLConnection
                conn.connectTimeout = 15_000
                conn.readTimeout = 60_000
                try {
                    if (conn.responseCode !in 200..299) error("HTTP ${conn.responseCode}")
                    conn.inputStream.use { input -> tmp.outputStream().use { input.copyTo(it) } }
                } finally {
                    conn.disconnect()
                }
                tmp.renameTo(target)
            } catch (e: Exception) {
                // The alarm falls back to the default tone until a later sync gets it.
                Log.w(TAG, "sound ${sound.id} download failed", e)
            }
        }
        AlarmStore.soundsDir().listFiles()?.forEach { if (it.name !in keep) it.delete() }
    }
}
