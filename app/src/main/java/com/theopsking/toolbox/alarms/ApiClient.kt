package com.theopsking.toolbox.alarms

import com.theopsking.toolbox.BuildConfig
import org.json.JSONObject
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL
import java.time.ZoneId

/** Thrown for HTTP errors from the alarm API, with the server's message. */
class ApiException(val status: Int, message: String) : IOException(message)

/** Blocking calls to the Toolbox alarm API. Call from a background thread. */
class ApiClient(private val pairing: Pairing) {

    fun sync(after: Long): JSONObject = call("GET", "/api/device/sync?after=$after")

    fun createAlarm(alarm: Alarm): JSONObject =
        call("POST", "/api/device/alarms", alarm.toApiBody().put("id", alarm.id))

    fun updateAlarm(alarm: Alarm): JSONObject = call("PATCH", "/api/device/alarms/${alarm.id}", alarm.toApiBody())

    fun setEnabled(id: String, enabled: Boolean): JSONObject =
        call("PATCH", "/api/device/alarms/$id", JSONObject().put("enabled", enabled))

    fun deleteAlarm(id: String): JSONObject = call("DELETE", "/api/device/alarms/$id")

    private fun call(method: String, path: String, body: JSONObject? = null): JSONObject {
        val conn = (URL(pairing.api + path).openConnection() as HttpURLConnection).apply {
            requestMethod = method
            connectTimeout = 15_000
            readTimeout = 30_000
            useCaches = false
            setRequestProperty("Authorization", "Bearer ${pairing.token}")
            setRequestProperty("X-Device-Timezone", ZoneId.systemDefault().id)
            setRequestProperty("X-App-Version", BuildConfig.VERSION_NAME)
            if (body != null) {
                doOutput = true
                setRequestProperty("Content-Type", "application/json")
            }
        }
        try {
            if (body != null) conn.outputStream.use { it.write(body.toString().toByteArray()) }
            val code = conn.responseCode
            val text = (if (code in 200..299) conn.inputStream else conn.errorStream)
                ?.bufferedReader()?.use { it.readText() }.orEmpty()
            if (code !in 200..299) {
                val msg = runCatching { JSONObject(text).getString("error") }.getOrDefault("HTTP $code")
                throw ApiException(code, msg)
            }
            return if (text.isBlank()) JSONObject() else JSONObject(text)
        } finally {
            conn.disconnect()
        }
    }

    companion object {
        /** Exchanges a one-time pairing code for this phone's device token. */
        fun pair(api: String, code: String): Pairing {
            val conn = (URL("$api/api/device/pair").openConnection() as HttpURLConnection).apply {
                requestMethod = "POST"
                connectTimeout = 15_000
                readTimeout = 30_000
                doOutput = true
                setRequestProperty("Content-Type", "application/json")
            }
            try {
                conn.outputStream.use { it.write(JSONObject().put("code", code).toString().toByteArray()) }
                val ok = conn.responseCode in 200..299
                val text = (if (ok) conn.inputStream else conn.errorStream)?.bufferedReader()?.use { it.readText() }.orEmpty()
                val json = runCatching { JSONObject(text) }.getOrDefault(JSONObject())
                if (!ok) throw ApiException(conn.responseCode, json.optString("error", "pairing failed"))
                return Pairing(api.trimEnd('/'), json.getString("token"))
            } finally {
                conn.disconnect()
            }
        }
    }
}
