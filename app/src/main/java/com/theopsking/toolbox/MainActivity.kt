package com.theopsking.toolbox

import android.content.Intent
import android.graphics.Color
import android.os.Bundle
import android.widget.Toast
import androidx.activity.ComponentActivity
import androidx.activity.SystemBarStyle
import androidx.activity.compose.BackHandler
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.MutableState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.lifecycle.lifecycleScope
import com.theopsking.toolbox.alarms.AlarmStore
import com.theopsking.toolbox.alarms.ApiClient
import com.theopsking.toolbox.alarms.SyncService
import com.theopsking.toolbox.ui.HomeScreen
import com.theopsking.toolbox.ui.theme.ToolboxTheme
import com.theopsking.toolbox.update.UpdateController
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

class MainActivity : ComponentActivity() {

    companion object {
        /** Intent extra naming a mini app to open, e.g. "alarms" from an alarm notification. */
        const val EXTRA_OPEN_APP = "open_app"
    }

    /** Set by intents (notifications, pairing link); consumed by the UI. */
    private val requestedApp: MutableState<String?> = mutableStateOf(null)

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        // Dark system bars to match the always-dark theme.
        enableEdgeToEdge(
            statusBarStyle = SystemBarStyle.dark(Color.TRANSPARENT),
            navigationBarStyle = SystemBarStyle.dark(Color.TRANSPARENT),
        )
        UpdateController.init(applicationContext)
        AlarmStore.init(applicationContext)
        if (savedInstanceState == null) {
            UpdateController.checkForUpdate()
            handleIntent(intent)
        }
        SyncService.start(applicationContext)
        setContent {
            ToolboxTheme { ToolboxApp(requestedApp) }
        }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        handleIntent(intent)
    }

    private fun handleIntent(intent: Intent?) {
        intent ?: return
        intent.getStringExtra(EXTRA_OPEN_APP)?.let { requestedApp.value = it }
        val data = intent.data ?: return
        if (data.scheme == "toolbox" && data.host == "pair") {
            val code = data.getQueryParameter("code")
            val api = data.getQueryParameter("api")
            if (code.isNullOrBlank() || api.isNullOrBlank() || !api.startsWith("https://")) {
                Toast.makeText(this, "That pairing link is incomplete. Ask for a new one.", Toast.LENGTH_LONG).show()
                return
            }
            lifecycleScope.launch {
                val result = withContext(Dispatchers.IO) { runCatching { ApiClient.pair(api, code) } }
                result.onSuccess { pairing ->
                    AlarmStore.setPairing(pairing)
                    SyncService.start(applicationContext)
                    requestedApp.value = "alarms"
                    Toast.makeText(this@MainActivity, "Paired. Your assistant can now manage alarms.", Toast.LENGTH_LONG).show()
                }.onFailure { e ->
                    Toast.makeText(this@MainActivity, "Pairing failed: ${e.message}", Toast.LENGTH_LONG).show()
                }
            }
        }
    }
}

@Composable
private fun ToolboxApp(requestedApp: MutableState<String?>) {
    var openAppId by rememberSaveable { mutableStateOf<String?>(null) }
    val requested by requestedApp
    LaunchedEffect(requested) {
        requested?.let { id ->
            if (miniApps.any { it.id == id }) openAppId = id
            requestedApp.value = null
        }
    }
    val openApp = miniApps.firstOrNull { it.id == openAppId }

    if (openApp == null) {
        HomeScreen(apps = miniApps, onOpen = { openAppId = it.id })
    } else {
        BackHandler { openAppId = null }
        openApp.content { openAppId = null }
    }
}
