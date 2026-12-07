package com.theopsking.toolbox.screenshots

import android.graphics.Bitmap
import androidx.compose.ui.graphics.asAndroidBitmap
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.test.captureToImage
import androidx.compose.ui.test.performClick
import androidx.test.core.app.ApplicationProvider
import com.theopsking.toolbox.alarms.Alarm
import com.theopsking.toolbox.alarms.AlarmEditor
import com.theopsking.toolbox.alarms.AlarmStore
import com.theopsking.toolbox.alarms.AlarmsScreen
import com.theopsking.toolbox.alarms.RingRequest
import com.theopsking.toolbox.alarms.TurnOffDialog
import com.theopsking.toolbox.games.offthescale.OffTheScaleScreen
import com.theopsking.toolbox.miniApps
import com.theopsking.toolbox.ui.HomeScreen
import com.theopsking.toolbox.ui.theme.ToolboxTheme
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import java.io.File

/** Renders screens to app/build/screenshots so they can be checked without a phone. */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [36], qualifiers = "w412dp-h915dp-xxhdpi")
class ScreenshotTest {
    @get:Rule val compose = createComposeRule()

    private fun save(name: String) {
        val bitmap = compose.onRoot().captureToImage().asAndroidBitmap()
        val dir = File("build/screenshots").apply { mkdirs() }
        File(dir, "$name.png").outputStream().use { bitmap.compress(Bitmap.CompressFormat.PNG, 100, it) }
    }

    @Test fun home() {
        compose.setContent { ToolboxTheme { HomeScreen(apps = miniApps, onOpen = {}) } }
        save("home")
    }

    @Test fun offTheScale() {
        compose.setContent { ToolboxTheme { OffTheScaleScreen(onBack = {}) } }
        save("off_the_scale")
        compose.onNodeWithText("PICK A SCALE").assertExists()
    }

    private fun seedAlarms() {
        AlarmStore.init(ApplicationProvider.getApplicationContext())
        val tomorrow = System.currentTimeMillis() + 86_400_000L
        AlarmStore.update {
            it.copy(alarms = listOf(
                Alarm(id = "1", label = "Gym", kind = "repeat", time = "06:15", days = listOf(1, 2, 3, 4, 5)),
                Alarm(id = "2", label = "Call with Dana", kind = "once", fireAt = tomorrow),
                Alarm(id = "3", label = "", kind = "repeat", time = "08:30", days = listOf(6, 7), enabled = false),
                Alarm(
                    id = "4", label = "Cal (Onya): Onyaroof Daily Sync", kind = "repeat", time = "06:50", days = listOf(1, 2, 3, 4, 5),
                    source = "calendar",
                    skipDates = listOf(java.time.LocalDate.now().plusDays(2).toString()),
                    calendarSkipDates = listOf(java.time.LocalDate.now().plusDays(4).toString()),
                ),
            ))
        }
    }

    @Test fun alarms() {
        seedAlarms()
        compose.setContent { ToolboxTheme { AlarmsScreen(onBack = {}) } }
        save("alarms")
    }

    @Test fun turnOffDialog() {
        seedAlarms()
        compose.setContent {
            ToolboxTheme { TurnOffDialog(alarm = AlarmStore.alarm("4")!!, onJustNext = {}, onForGood = {}, onDismiss = {}) }
        }
        save("alarm_turn_off")
        compose.onNodeWithText("Turn off for good").assertExists()
    }

    @Test fun alarmEditor() {
        seedAlarms()
        compose.setContent {
            ToolboxTheme { AlarmEditor(initial = AlarmStore.alarm("1"), sounds = emptyList(), onSave = {}, onDelete = {}, onClose = {}) }
        }
        save("alarm_editor")
    }
}
