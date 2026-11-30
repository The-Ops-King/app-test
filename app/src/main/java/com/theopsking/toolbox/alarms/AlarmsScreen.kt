package com.theopsking.toolbox.alarms

import android.Manifest
import android.content.Intent
import android.os.Build
import android.text.format.DateFormat
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Surface
import androidx.compose.material3.Switch
import androidx.compose.material3.SwitchDefaults
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.compose.LifecycleResumeEffect
import com.theopsking.toolbox.R
import com.theopsking.toolbox.ui.theme.Brand
import com.theopsking.toolbox.ui.theme.Eyebrow
import com.theopsking.toolbox.ui.theme.Mono
import java.time.Instant
import java.time.LocalTime
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.time.format.FormatStyle
import java.util.UUID

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun AlarmsScreen(onBack: () -> Unit) {
    val context = LocalContext.current
    val state by AlarmStore.state.collectAsState()
    val connected by SyncService.connected.collectAsState()
    var editingId by rememberSaveable { mutableStateOf<String?>(null) }
    var creating by rememberSaveable { mutableStateOf(false) }
    var resumeTick by remember { mutableIntStateOf(0) }
    LifecycleResumeEffect(Unit) {
        resumeTick++
        SyncService.start(context)
        onPauseOrDispose { }
    }

    val editing = editingId?.let { id -> state.alarms.firstOrNull { it.id == id } }
    if (creating || editing != null) {
        AlarmEditor(
            initial = editing,
            sounds = state.sounds,
            onSave = { AlarmActions.save(context, it); editingId = null; creating = false },
            onDelete = editing?.let { a -> { AlarmActions.delete(context, a.id); editingId = null } },
            onClose = { editingId = null; creating = false },
        )
        return
    }

    val paired = remember(resumeTick) { AlarmStore.pairing() != null }
    val permissions = remember(resumeTick) { Permissions.check(context) }

    Scaffold(
        containerColor = Brand.Ink,
        topBar = {
            TopAppBar(
                title = { Text("ALARMS", style = Eyebrow.copy(fontSize = 14.sp), color = Brand.Bone) },
                navigationIcon = {
                    IconButton(onClick = onBack) {
                        Icon(painterResource(R.drawable.ic_arrow_back), contentDescription = "Back", tint = Brand.Bone)
                    }
                },
                colors = TopAppBarDefaults.topAppBarColors(containerColor = Brand.Ink),
            )
        },
        bottomBar = {
            Box(Modifier.fillMaxWidth().navigationBarsPadding().padding(16.dp)) {
                Button(
                    onClick = { creating = true },
                    shape = RoundedCornerShape(6.dp),
                    colors = ButtonDefaults.buttonColors(containerColor = Brand.Accent, contentColor = Brand.Bone),
                    modifier = Modifier.fillMaxWidth().height(56.dp),
                ) { Text("Add alarm", style = MaterialTheme.typography.titleMedium) }
            }
        },
    ) { padding ->
        LazyColumn(
            Modifier.fillMaxSize().padding(padding),
            contentPadding = PaddingValues(horizontal = 16.dp, vertical = 8.dp),
            verticalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            item { StatusLine(paired, connected, state) }
            val missing = permissions.filterNot { it.granted }
            if (missing.isNotEmpty()) item { SetupCard(missing) }
            if (state.alarms.isEmpty()) {
                item {
                    Text(
                        "No alarms yet. Add one here, or ask your assistant.",
                        color = Brand.GreyMid,
                        modifier = Modifier.padding(vertical = 24.dp),
                    )
                }
            }
            items(state.alarms.sortedWith(alarmOrder()), key = { it.id }) { alarm ->
                AlarmRow(alarm, onToggle = { AlarmActions.setEnabled(context, alarm, it) }, onClick = { editingId = alarm.id })
            }
            item {
                TextButton(onClick = { AlarmScheduler.ringNow(context, RingRequest.findMe()) }) {
                    Text("Test find me", color = Brand.AccentText)
                }
            }
        }
    }
}

@Composable
private fun StatusLine(paired: Boolean, connected: Boolean, state: AlarmState) {
    val text = when {
        !paired -> "NOT CONNECTED TO YOUR ASSISTANT · OPEN YOUR PAIRING LINK"
        connected -> "CONNECTED · INSTANT UPDATES"
        state.lastError != null -> "OFFLINE · ${state.lastError}".uppercase()
        else -> "CONNECTING…"
    }
    Text(text, style = Eyebrow, color = if (paired && connected) Brand.AccentText else Brand.GreyMid)
}

@Composable
private fun SetupCard(missing: List<PermissionItem>) {
    val context = LocalContext.current
    val askNotifications = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { }
    var expanded by rememberSaveable { mutableStateOf<String?>(null) }
    Surface(
        shape = RoundedCornerShape(8.dp),
        color = Brand.Raised,
        border = BorderStroke(1.dp, Brand.Accent),
        modifier = Modifier.fillMaxWidth(),
    ) {
        Column(Modifier.padding(horizontal = 16.dp, vertical = 12.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
            Text("FINISH SETUP · ${missing.size} LEFT", style = Eyebrow, color = Brand.AccentText)
            missing.forEach { item ->
                Row(verticalAlignment = Alignment.CenterVertically) {
                    TextButton(
                        onClick = { expanded = if (expanded == item.id) null else item.id },
                        modifier = Modifier.weight(1f),
                        contentPadding = PaddingValues(0.dp),
                    ) {
                        Text(item.title, style = MaterialTheme.typography.bodyLarge, color = Brand.Bone, modifier = Modifier.fillMaxWidth())
                    }
                    TextButton(onClick = {
                        if (item.id == "notifications" && Build.VERSION.SDK_INT >= 33) {
                            askNotifications.launch(Manifest.permission.POST_NOTIFICATIONS)
                        } else {
                            item.settingsIntent?.let { runCatching { context.startActivity(it.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) } }
                        }
                    }) { Text("Allow", color = Brand.AccentText) }
                }
                if (expanded == item.id) {
                    Text(item.why, style = MaterialTheme.typography.bodySmall, color = Brand.GreyMid)
                    item.note?.let { note ->
                        Text(note, style = MaterialTheme.typography.bodySmall, color = Brand.GreyMid)
                        TextButton(onClick = { context.startActivity(Permissions.appInfoIntent(context)) }, contentPadding = PaddingValues(0.dp)) {
                            Text("Open App info", color = Brand.AccentText)
                        }
                    }
                }
            }
            Text("Tap an item to see why it's needed.", style = MaterialTheme.typography.bodySmall, color = Brand.GreyMid)
        }
    }
}

@Composable
private fun AlarmRow(alarm: Alarm, onToggle: (Boolean) -> Unit, onClick: () -> Unit) {
    val context = LocalContext.current
    val zone = ZoneId.systemDefault()
    val is24 = DateFormat.is24HourFormat(context)
    val timeFmt = DateTimeFormatter.ofPattern(if (is24) "H:mm" else "h:mm a")
    val (time, detail) = if (alarm.isRepeating) {
        LocalTime.parse(alarm.time).format(timeFmt) to NextFire.describeDays(alarm.days)
    } else {
        val at = Instant.ofEpochMilli(alarm.fireAt ?: 0).atZone(zone)
        at.toLocalTime().format(timeFmt) to at.toLocalDate().format(DateTimeFormatter.ofLocalizedDate(FormatStyle.MEDIUM))
    }
    val dim = if (alarm.enabled) 1f else 0.45f
    Surface(
        onClick = onClick,
        shape = RoundedCornerShape(8.dp),
        color = Brand.Raised,
        border = BorderStroke(1.dp, Brand.Hair),
        modifier = Modifier.fillMaxWidth(),
    ) {
        Row(Modifier.padding(16.dp), verticalAlignment = Alignment.CenterVertically) {
            Column(Modifier.weight(1f)) {
                Text(time, fontFamily = Mono, fontSize = 34.sp, color = Brand.Bone.copy(alpha = dim))
                Text(
                    listOf(alarm.label.ifBlank { null }, detail).filterNotNull().joinToString(" · "),
                    style = MaterialTheme.typography.bodyMedium,
                    color = Brand.GreyMid.copy(alpha = dim),
                )
            }
            Spacer(Modifier.padding(4.dp))
            Switch(
                checked = alarm.enabled,
                onCheckedChange = onToggle,
                colors = SwitchDefaults.colors(checkedTrackColor = Brand.Accent, checkedThumbColor = Brand.Bone),
            )
        }
    }
}

/** Repeating alarms by time of day first, then one-time alarms by date. */
private fun alarmOrder(): Comparator<Alarm> = compareBy<Alarm>({ !it.isRepeating }, { it.time ?: "" }, { it.fireAt ?: 0 })

internal fun newAlarmId(): String = UUID.randomUUID().toString()
