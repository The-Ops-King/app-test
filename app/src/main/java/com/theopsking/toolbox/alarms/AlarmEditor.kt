package com.theopsking.toolbox.alarms

import android.text.format.DateFormat
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.DatePicker
import androidx.compose.material3.DatePickerDialog
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.OutlinedTextFieldDefaults
import androidx.compose.material3.Scaffold
import androidx.compose.material3.SelectableDates
import androidx.compose.material3.Slider
import androidx.compose.material3.SliderDefaults
import androidx.compose.material3.Surface
import androidx.compose.material3.Switch
import androidx.compose.material3.SwitchDefaults
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TimePicker
import androidx.compose.material3.TimePickerDefaults
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.material3.rememberDatePickerState
import androidx.compose.material3.rememberTimePickerState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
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
import com.theopsking.toolbox.R
import com.theopsking.toolbox.ui.theme.Brand
import com.theopsking.toolbox.ui.theme.Eyebrow
import java.time.DayOfWeek
import java.time.Instant
import java.time.LocalDate
import java.time.LocalTime
import java.time.ZoneId
import java.time.ZoneOffset
import java.time.format.DateTimeFormatter
import java.time.format.FormatStyle
import java.time.format.TextStyle
import java.util.Locale

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun AlarmEditor(
    initial: Alarm?,
    sounds: List<Sound>,
    onSave: (Alarm) -> Unit,
    onDelete: (() -> Unit)?,
    onClose: () -> Unit,
) {
    val context = LocalContext.current
    val zone = ZoneId.systemDefault()
    BackHandler(onBack = onClose)

    val startTime: LocalTime = when {
        initial == null -> LocalTime.of(7, 0)
        initial.isRepeating -> LocalTime.parse(initial.time)
        else -> Instant.ofEpochMilli(initial.fireAt ?: 0).atZone(zone).toLocalTime()
    }
    val timeState = rememberTimePickerState(startTime.hour, startTime.minute, DateFormat.is24HourFormat(context))
    var days by rememberSaveable { mutableStateOf(initial?.days?.toSet() ?: emptySet()) }
    var dateEpochDay by rememberSaveable {
        mutableStateOf(if (initial != null && !initial.isRepeating) Instant.ofEpochMilli(initial.fireAt ?: 0).atZone(zone).toLocalDate().toEpochDay() else null)
    }
    var label by rememberSaveable { mutableStateOf(initial?.label ?: "") }
    var soundId by rememberSaveable { mutableStateOf(initial?.soundId) }
    var volume by rememberSaveable { mutableFloatStateOf((initial?.volume ?: 80).toFloat()) }
    var ramp by rememberSaveable { mutableStateOf((initial?.rampSeconds ?: 0) > 0) }
    var vibrate by rememberSaveable { mutableStateOf(initial?.vibrate ?: true) }
    var snooze by rememberSaveable { mutableIntStateOf(initial?.snoozeMinutes ?: 9) }
    var pickDate by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    val preview = remember { SoundPreview(context) }
    DisposableEffect(Unit) { onDispose { preview.stop() } }

    fun build(): Alarm? {
        val time = LocalTime.of(timeState.hour, timeState.minute)
        val base = Alarm(
            id = initial?.id ?: newAlarmId(),
            label = label.trim(),
            kind = if (days.isEmpty()) "once" else "repeat",
            enabled = true,
            soundId = soundId,
            volume = volume.toInt(),
            rampSeconds = if (ramp) 60 else 0,
            vibrate = vibrate,
            snoozeMinutes = snooze,
            // Keep what the editor doesn't show: skips and where the alarm came from.
            skipDates = initial?.skipDates.orEmpty(),
            calendarSkipDates = initial?.calendarSkipDates.orEmpty(),
            source = initial?.source,
        )
        return if (days.isEmpty()) {
            val at = AlarmActions.nextOccurrence(time, dateEpochDay?.let(LocalDate::ofEpochDay), zone)
            if (at <= System.currentTimeMillis()) {
                error = "That time has already passed."
                null
            } else {
                base.copy(fireAt = at)
            }
        } else {
            base.copy(time = "%02d:%02d".format(time.hour, time.minute), days = days.sorted())
        }
    }

    Scaffold(
        containerColor = Brand.Ink,
        topBar = {
            TopAppBar(
                title = { Text(if (initial == null) "NEW ALARM" else "EDIT ALARM", style = Eyebrow.copy(fontSize = 14.sp), color = Brand.Bone) },
                navigationIcon = {
                    IconButton(onClick = onClose) {
                        Icon(painterResource(R.drawable.ic_arrow_back), contentDescription = "Cancel", tint = Brand.Bone)
                    }
                },
                colors = TopAppBarDefaults.topAppBarColors(containerColor = Brand.Ink),
            )
        },
        bottomBar = {
            Box(Modifier.fillMaxWidth().navigationBarsPadding().padding(16.dp)) {
                Button(
                    onClick = { build()?.let(onSave) },
                    shape = RoundedCornerShape(6.dp),
                    colors = ButtonDefaults.buttonColors(containerColor = Brand.Accent, contentColor = Brand.Bone),
                    modifier = Modifier.fillMaxWidth().height(56.dp),
                ) { Text("Save", style = MaterialTheme.typography.titleMedium) }
            }
        },
    ) { padding ->
        Column(
            Modifier.fillMaxSize().padding(padding).verticalScroll(rememberScrollState()).padding(horizontal = 16.dp),
            verticalArrangement = Arrangement.spacedBy(18.dp),
        ) {
            Box(Modifier.fillMaxWidth(), contentAlignment = Alignment.Center) {
                TimePicker(
                    state = timeState,
                    colors = TimePickerDefaults.colors(
                        clockDialColor = Brand.Raised2,
                        selectorColor = Brand.Accent,
                        timeSelectorSelectedContainerColor = Brand.AccentSoft,
                        timeSelectorSelectedContentColor = Brand.Bone,
                        periodSelectorSelectedContainerColor = Brand.AccentSoft,
                        periodSelectorBorderColor = Brand.HairStrong,
                    ),
                )
            }

            Section("REPEAT") {
                Row(horizontalArrangement = Arrangement.spacedBy(6.dp), modifier = Modifier.fillMaxWidth()) {
                    for (d in 1..7) {
                        val on = d in days
                        Surface(
                            onClick = { days = if (on) days - d else days + d },
                            shape = CircleShape,
                            color = if (on) Brand.Accent else Brand.Raised,
                            border = BorderStroke(1.dp, if (on) Brand.Accent else Brand.Hair),
                            modifier = Modifier.size(42.dp),
                        ) {
                            Box(contentAlignment = Alignment.Center) {
                                Text(DayOfWeek.of(d).getDisplayName(TextStyle.NARROW, Locale.getDefault()), color = Brand.Bone)
                            }
                        }
                    }
                }
                if (days.isEmpty()) {
                    val dateText = dateEpochDay?.let { LocalDate.ofEpochDay(it).format(DateTimeFormatter.ofLocalizedDate(FormatStyle.MEDIUM)) }
                        ?: "Next time it comes up"
                    TextButton(onClick = { pickDate = true }) { Text("One time · $dateText", color = Brand.AccentText) }
                }
            }

            Section("LABEL") {
                OutlinedTextField(
                    value = label,
                    onValueChange = { label = it.take(120) },
                    placeholder = { Text("Alarm", color = Brand.GreyMid) },
                    singleLine = true,
                    colors = OutlinedTextFieldDefaults.colors(
                        focusedBorderColor = Brand.Accent, unfocusedBorderColor = Brand.HairStrong,
                        focusedTextColor = Brand.Bone, unfocusedTextColor = Brand.Bone, cursorColor = Brand.Accent,
                    ),
                    modifier = Modifier.fillMaxWidth(),
                )
            }

            Section("SOUND") {
                var open by remember { mutableStateOf(false) }
                val current = sounds.firstOrNull { it.id == soundId }?.name ?: "Default alarm"
                Box {
                    OutlinedButton(onClick = { open = true }, shape = RoundedCornerShape(6.dp), modifier = Modifier.fillMaxWidth()) {
                        Text(current, color = Brand.Bone, modifier = Modifier.weight(1f))
                        Text("Change", color = Brand.AccentText)
                    }
                    DropdownMenu(expanded = open, onDismissRequest = { open = false }) {
                        DropdownMenuItem(text = { Text("Default alarm") }, onClick = { soundId = null; open = false })
                        sounds.forEach { s -> DropdownMenuItem(text = { Text(s.name) }, onClick = { soundId = s.id; open = false }) }
                    }
                }
                if (sounds.isEmpty()) {
                    Text("Custom sounds you add through your assistant show up here.", style = MaterialTheme.typography.bodySmall, color = Brand.GreyMid)
                }
            }

            Section("VOLUME · ${volume.toInt()}%") {
                Slider(
                    value = volume, onValueChange = { volume = it }, valueRange = 0f..100f,
                    colors = SliderDefaults.colors(thumbColor = Brand.Bone, activeTrackColor = Brand.Accent, inactiveTrackColor = Brand.Raised2),
                )
                TextButton(onClick = { preview.play(soundId, volume.toInt()) }) { Text("Preview", color = Brand.AccentText) }
                ToggleRow("Fade in over a minute", ramp) { ramp = it }
                ToggleRow("Vibrate", vibrate) { vibrate = it }
            }

            Section("SNOOZE") {
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                    OutlinedButton(onClick = { snooze = (snooze - 1).coerceAtLeast(1) }, shape = RoundedCornerShape(6.dp)) { Text("−", color = Brand.Bone) }
                    Text("$snooze min", style = MaterialTheme.typography.titleMedium, color = Brand.Bone)
                    OutlinedButton(onClick = { snooze = (snooze + 1).coerceAtMost(60) }, shape = RoundedCornerShape(6.dp)) { Text("+", color = Brand.Bone) }
                }
            }

            error?.let { Text(it, color = MaterialTheme.colorScheme.error) }
            if (onDelete != null) {
                TextButton(onClick = onDelete) { Text("Delete alarm", color = MaterialTheme.colorScheme.error) }
            }
        }
    }

    if (pickDate) {
        val today = LocalDate.now(zone)
        val dateState = rememberDatePickerState(
            initialSelectedDateMillis = (dateEpochDay?.let(LocalDate::ofEpochDay) ?: today).atStartOfDay(ZoneOffset.UTC).toInstant().toEpochMilli(),
            selectableDates = object : SelectableDates {
                override fun isSelectableDate(utcTimeMillis: Long) =
                    !Instant.ofEpochMilli(utcTimeMillis).atZone(ZoneOffset.UTC).toLocalDate().isBefore(today)
            },
        )
        DatePickerDialog(
            onDismissRequest = { pickDate = false },
            confirmButton = {
                TextButton(onClick = {
                    dateEpochDay = dateState.selectedDateMillis?.let { Instant.ofEpochMilli(it).atZone(ZoneOffset.UTC).toLocalDate().toEpochDay() }
                    pickDate = false
                }) { Text("OK") }
            },
            dismissButton = { TextButton(onClick = { pickDate = false }) { Text("Cancel") } },
        ) { DatePicker(state = dateState) }
    }
}

@Composable
private fun Section(title: String, content: @Composable () -> Unit) {
    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Text(title, style = Eyebrow, color = Brand.GreyMid)
        content()
    }
}

@Composable
private fun ToggleRow(text: String, checked: Boolean, onChange: (Boolean) -> Unit) {
    Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
        Text(text, color = Brand.Bone, modifier = Modifier.weight(1f))
        Switch(checked = checked, onCheckedChange = onChange, colors = SwitchDefaults.colors(checkedTrackColor = Brand.Accent, checkedThumbColor = Brand.Bone))
    }
}
