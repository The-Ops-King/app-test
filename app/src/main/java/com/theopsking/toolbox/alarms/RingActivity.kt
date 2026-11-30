package com.theopsking.toolbox.alarms

import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.systemBarsPadding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.theopsking.toolbox.ui.theme.Brand
import com.theopsking.toolbox.ui.theme.Eyebrow
import com.theopsking.toolbox.ui.theme.Mono
import com.theopsking.toolbox.ui.theme.ToolboxTheme
import java.time.LocalTime
import java.time.format.DateTimeFormatter
import java.time.format.FormatStyle

/** Full-screen ringing view, shown over the lock screen. */
class RingActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setShowWhenLocked(true)
        setTurnScreenOn(true)
        setContent { ToolboxTheme { RingScreen(onDone = ::finish) } }
    }
}

@Composable
private fun RingScreen(onDone: () -> Unit) {
    val ringing by RingService.ringing.collectAsState()
    val context = androidx.compose.ui.platform.LocalContext.current
    LaunchedEffect(ringing) { if (ringing == null) onDone() }
    val request = ringing?.request ?: return
    Column(
        Modifier.fillMaxSize().systemBarsPadding().padding(24.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.Center,
    ) {
        Text(if (request.isFindMe) "FIND MY PHONE" else "ALARM", style = Eyebrow, color = Brand.AccentText)
        Spacer(Modifier.height(16.dp))
        Text(
            LocalTime.now().format(DateTimeFormatter.ofLocalizedTime(FormatStyle.SHORT)),
            fontFamily = Mono, fontSize = 72.sp, color = Brand.Bone,
        )
        Spacer(Modifier.height(8.dp))
        Text(request.label, style = MaterialTheme.typography.headlineSmall, color = Brand.Bone, textAlign = TextAlign.Center)
        Spacer(Modifier.height(48.dp))
        if (request.snoozeMinutes != null) {
            OutlinedButton(
                onClick = { RingService.snooze(context) },
                shape = RoundedCornerShape(6.dp),
                modifier = Modifier.fillMaxWidth().height(64.dp),
            ) { Text("Snooze ${request.snoozeMinutes} min", style = MaterialTheme.typography.titleMedium, color = Brand.Bone) }
            Spacer(Modifier.height(12.dp))
        }
        Button(
            onClick = { RingService.dismiss(context) },
            shape = RoundedCornerShape(6.dp),
            colors = ButtonDefaults.buttonColors(containerColor = Brand.Accent, contentColor = Brand.Bone),
            modifier = Modifier.fillMaxWidth().height(64.dp),
        ) { Text("Dismiss", style = MaterialTheme.typography.titleMedium) }
    }
}
