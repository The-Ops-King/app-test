package com.theopsking.toolbox.alarms

import android.app.NotificationManager
import android.content.Intent
import androidx.test.core.app.ApplicationProvider
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [36])
class RingServiceTest {

    @Test fun `swiping the ringing notification away stops the alarm`() {
        val app = ApplicationProvider.getApplicationContext<android.app.Application>()
        val request = RingRequest(
            alarmId = "a", label = "Cal (Onya): CS Managment", soundId = null, volume = 80, rampSeconds = 0,
            vibrate = false, snoozeMinutes = 9, overrideDnd = false, maxMinutes = 10,
        )
        val ring = Intent(app, RingService::class.java).setAction("ring")
            .putExtra(AlarmScheduler.EXTRA_REQUEST, request.toJson())
        val controller = Robolectric.buildService(RingService::class.java, ring).create().startCommand(0, 1)
        val service = controller.get()

        val posted = shadowOf(app.getSystemService(NotificationManager::class.java)).allNotifications.single()
        assertNotNull("swipe-away must do something", posted.deleteIntent)
        val sent = shadowOf(posted.deleteIntent).savedIntent
        assertEquals("dismiss", sent.action)

        // What Android does when the notification is swiped away: deliver that intent.
        service.onStartCommand(sent, 0, 2)
        assertTrue(shadowOf(service).isStoppedBySelf)
    }
}
