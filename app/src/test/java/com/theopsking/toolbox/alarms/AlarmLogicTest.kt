package com.theopsking.toolbox.alarms

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.time.Instant
import java.time.ZoneId
import java.time.ZonedDateTime

class AlarmLogicTest {
    private val chicago = ZoneId.of("America/Chicago")
    private fun at(s: String) = ZonedDateTime.parse(s).toInstant()
    private fun repeat(time: String, vararg days: Int) = Alarm(id = "a", kind = "repeat", time = time, days = days.toList())

    @Test fun `repeating alarm rings later today when the time hasn't passed`() {
        val now = at("2026-12-01T06:00:00-06:00[America/Chicago]") // Tuesday
        val next = NextFire.after(repeat("06:30", 1, 2, 3, 4, 5), now, chicago)
        assertEquals(at("2026-12-01T06:30:00-06:00[America/Chicago]").toEpochMilli(), next)
    }

    @Test fun `repeating alarm skips to the next listed day`() {
        val now = at("2026-12-04T07:00:00-06:00[America/Chicago]") // Friday, after 06:30
        val next = NextFire.after(repeat("06:30", 1, 2, 3, 4, 5), now, chicago)
        assertEquals(at("2026-12-07T06:30:00-06:00[America/Chicago]").toEpochMilli(), next) // Monday
    }

    @Test fun `alarm at exactly now moves to the next occurrence`() {
        val now = at("2026-12-01T06:30:00-06:00[America/Chicago]")
        val next = NextFire.after(repeat("06:30", 2), now, chicago)
        assertEquals(at("2026-12-08T06:30:00-06:00[America/Chicago]").toEpochMilli(), next)
    }

    @Test fun `time inside the spring-forward gap still rings`() {
        val now = at("2027-03-13T12:00:00-06:00[America/Chicago]") // Saturday before DST starts
        val next = NextFire.after(repeat("02:30", 7), now, chicago)!!
        // 02:30 doesn't exist on 2027-03-14 in Chicago; it rings at 03:30 CDT instead.
        assertEquals(at("2027-03-14T03:30:00-05:00[America/Chicago]").toEpochMilli(), next)
    }

    @Test fun `one-time alarms ring once and disabled alarms never`() {
        val now = Instant.parse("2026-12-01T12:00:00Z")
        val future = Alarm(id = "b", kind = "once", fireAt = now.toEpochMilli() + 60_000)
        assertEquals(future.fireAt, NextFire.after(future, now, chicago))
        assertNull(NextFire.after(future.copy(fireAt = now.toEpochMilli() - 1), now, chicago))
        assertNull(NextFire.after(future.copy(enabled = false), now, chicago))
    }

    @Test fun `server json round trip`() {
        val json = JSONObject("""{"id":"x","label":"Call","kind":"once","fire_at":"2026-12-01T14:50:00+00:00",
            "time":null,"days":null,"enabled":true,"sound_id":null,"volume":70,"ramp_seconds":0,"vibrate":true,"snooze_minutes":9}""")
        val alarm = Alarm.fromJson(json)
        assertEquals(Instant.parse("2026-12-01T14:50:00Z").toEpochMilli(), alarm.fireAt)
        assertEquals(alarm, Alarm.fromJson(alarm.toJson()))
        val body = alarm.toApiBody()
        assertFalse(body.has("id"))
        assertEquals("2026-12-01T14:50:00Z", body.getString("fire_at"))
    }

    @Test fun `find me only matches the whole message`() {
        listOf("find me", "Find me", "FIND ME!!", "  find   me  ", "find me 🙏", "Find me.").forEach {
            assertTrue(it, FindMeListener.isFindMe(it))
        }
        listOf("can you find me a table", "find", "findme", "find me later", "").forEach {
            assertFalse(it, FindMeListener.isFindMe(it))
        }
    }

    @Test fun `ring request survives serialization`() {
        val r = RingRequest.findMe()
        assertEquals(r, RingRequest.fromJson(r.toJson()))
        val a = RingRequest.forAlarm(Alarm(id = "a", kind = "repeat", time = "06:00", days = listOf(1), snoozeMinutes = 12))
        assertEquals(a, RingRequest.fromJson(a.toJson()))
    }
}
