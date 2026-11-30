package com.theopsking.toolbox.alarms

import android.annotation.SuppressLint
import android.content.Context
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import org.json.JSONArray
import org.json.JSONObject
import java.io.File

data class AlarmState(
    val alarms: List<Alarm> = emptyList(),
    val sounds: List<Sound> = emptyList(),
    val pending: List<PendingOp> = emptyList(),
    val commandCursor: Long = 0,
    val lastSyncAt: Long? = null,
    val lastError: String? = null,
)

data class Pairing(val api: String, val token: String)

/**
 * The phone's copy of the alarm list, persisted to a file so alarms keep ringing
 * with no network. The server is the source of truth; local edits are applied here
 * immediately and queued in [AlarmState.pending] until the next sync sends them.
 */
@SuppressLint("StaticFieldLeak") // application context only
object AlarmStore {
    // Alarms and sounds live in device-protected storage so they still ring after a
    // reboot before the phone is unlocked. The pairing token stays in normal
    // (credential-encrypted) storage.
    private lateinit var ctx: Context
    private lateinit var credentialCtx: Context
    private val lock = Any()
    private val _state = MutableStateFlow(AlarmState())
    val state: StateFlow<AlarmState> = _state.asStateFlow()

    private val file get() = File(ctx.filesDir, "alarms/state.json")
    private val prefs get() = credentialCtx.getSharedPreferences("alarms", Context.MODE_PRIVATE)

    fun init(context: Context) {
        synchronized(lock) {
            if (::ctx.isInitialized) return
            credentialCtx = context.applicationContext
            ctx = credentialCtx.createDeviceProtectedStorageContext()
            _state.value = load()
        }
    }

    // ---------- pairing ----------

    fun pairing(): Pairing? {
        val unlocked = credentialCtx.getSystemService(android.os.UserManager::class.java).isUserUnlocked
        if (!unlocked) return null
        val api = prefs.getString("api", null) ?: return null
        val token = prefs.getString("token", null) ?: return null
        return Pairing(api, token)
    }

    fun setPairing(p: Pairing) {
        prefs.edit().putString("api", p.api).putString("token", p.token).apply()
    }

    // ---------- state ----------

    fun update(transform: (AlarmState) -> AlarmState): AlarmState = synchronized(lock) {
        val next = transform(_state.value)
        save(next)
        _state.value = next
        next
    }

    /** Local create or edit: visible and scheduled at once, synced later. */
    fun saveLocal(alarm: Alarm) = update { s ->
        val exists = s.alarms.any { it.id == alarm.id }
        val alarms = if (exists) s.alarms.map { if (it.id == alarm.id) alarm else it } else s.alarms + alarm
        val pendingCreate = s.pending.any { it.alarm.id == alarm.id && it.op == PendingOp.CREATE }
        val op = if (!exists || pendingCreate) PendingOp.CREATE else PendingOp.UPDATE
        s.copy(alarms = alarms, pending = s.pending.filterNot { it.alarm.id == alarm.id } + PendingOp(op, alarm))
    }

    fun deleteLocal(id: String) = update { s ->
        val alarm = s.alarms.firstOrNull { it.id == id } ?: return@update s
        val wasOnlyLocal = s.pending.any { it.alarm.id == id && it.op == PendingOp.CREATE }
        val pending = s.pending.filterNot { it.alarm.id == id } +
            if (wasOnlyLocal) emptyList() else listOf(PendingOp(PendingOp.DELETE, alarm))
        s.copy(alarms = s.alarms.filterNot { it.id == id }, pending = pending)
    }

    fun alarm(id: String): Alarm? = _state.value.alarms.firstOrNull { it.id == id }

    fun soundsDir(): File = File(ctx.filesDir, "sounds")

    fun soundFile(sound: Sound): File = File(soundsDir(), "${sound.id}.${sound.extension}")

    fun soundFileFor(soundId: String?): File? {
        val sound = _state.value.sounds.firstOrNull { it.id == soundId } ?: return null
        return soundFile(sound).takeIf { it.isFile && it.length() > 0 }
    }

    private fun load(): AlarmState = try {
        val o = JSONObject(file.readText())
        AlarmState(
            alarms = o.getJSONArray("alarms").objects().map(Alarm::fromJson),
            sounds = o.getJSONArray("sounds").objects().map(Sound::fromJson),
            pending = o.getJSONArray("pending").objects().map(PendingOp::fromJson),
            commandCursor = o.optLong("command_cursor", 0),
            lastSyncAt = o.optLong("last_sync_at", 0).takeIf { it > 0 },
        )
    } catch (_: Exception) {
        AlarmState()
    }

    private fun save(s: AlarmState) {
        val o = JSONObject()
            .put("alarms", JSONArray(s.alarms.map { it.toJson() }))
            .put("sounds", JSONArray(s.sounds.map { it.toJson() }))
            .put("pending", JSONArray(s.pending.map { it.toJson() }))
            .put("command_cursor", s.commandCursor)
            .put("last_sync_at", s.lastSyncAt ?: 0)
        file.parentFile?.mkdirs()
        val tmp = File(file.parentFile, "state.json.tmp")
        tmp.writeText(o.toString())
        tmp.renameTo(file) // atomic on the same filesystem
    }
}

internal fun JSONArray.objects(): List<JSONObject> = List(length()) { getJSONObject(it) }
