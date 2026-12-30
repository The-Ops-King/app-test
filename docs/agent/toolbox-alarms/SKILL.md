---
name: toolbox-alarms
description: Set, change, list and delete alarms on Tyler's Android phone, change alarm sounds and volume, ring the phone (find my phone), and check or force the server's calendar meeting alarms. Use whenever Tyler asks for an alarm or reminder that should ring on his phone, asks to find his phone, or asks about his meeting alarms.
---

# Toolbox alarms

Tyler's Pixel runs the Toolbox app, which has an alarm clock you can control. Changes reach the phone within a few seconds. Alarms ring even if the phone is offline, silent or in Do Not Disturb.

The phone is in Arizona (`America/Phoenix`, UTC-7 all year, no daylight saving time). Confirm with `phone_status` before working with times, because it reports the phone's current timezone.

## Connection

The tools come from an MCP server called `toolbox-alarms`. If those tools aren't available, Tyler needs to run the `claude mcp add` command from his setup file (Google Drive, `Toolbox/signing/toolbox-alarms-setup.md`). Don't ask him to paste the token into chat.

Without MCP, the same actions are available over REST (see the end of this file).

## Tools

`phone_status`
Shows the phone's timezone, app version and when it last checked in. If `last_seen_at` is more than about 20 minutes old, the phone may be off or offline. Alarms you set will still arrive when it reconnects, but tell Tyler.

`list_alarms`
Lists every alarm, including ones Tyler set on the phone himself. Each alarm has:
- `id`
- `label`
- `kind`: `once` or `repeat`
- `fire_at`: one-time alarms, UTC
- `fire_at_phone_local`: the same time, readable, in the phone's timezone
- `time` and `days`: repeating alarms
- `skip_dates`: repeating alarms, phone-local dates Tyler skipped; `calendar_skip_dates`: dates the calendar sync skipped (read-only)
- `enabled`, `sound_id`, `volume`, `ramp_seconds`, `vibrate`, `snooze_minutes`
- `source`: `agent` or `phone`

`create_alarm`
- One-time alarm: pass `fire_at` as an ISO 8601 date-time with an explicit offset, e.g. `2026-12-04T09:50:00-07:00`. The server rejects times without an offset and times in the past.
- Repeating alarm: pass `time` (`"06:30"` or `"6:30 am"`) and `days`. Days can be a list of 1-7 (1 = Monday), names like `["mon","wed"]`, or `"weekdays"`, `"weekends"`, `"daily"`. Repeating times follow the phone's local clock.
- Never send `fire_at` together with `time`/`days`.

Optional fields:
- `label`: shown on screen when it rings
- `enabled`: default true
- `sound_id`: from `list_sounds`; null means the default alarm tone
- `volume`: 0-100, default 80
- `ramp_seconds`: fade in over this many seconds, 0-600, default 0
- `vibrate`: default true
- `snooze_minutes`: 1-60, default 9
- `skip_dates`: repeating alarms only, a list of dates like `"2026-12-09"` it should not ring on. It replaces the whole list.

`update_alarm`
Pass `id` plus only the fields to change. Turn an alarm off with `enabled: false` and back on with `enabled: true`.

`delete_alarm`
Deletes by `id`.

`list_sounds`
Lists the custom sounds with their `id` and `name`.

`add_sound_from_url`
Pass `name` and `url`. Accepts mp3, m4a, ogg, wav, flac or webm up to 20 MB. Google Drive share links work only if the file is shared as "Anyone with the link". The server keeps its own copy, so the link can change later without breaking the alarm.

`delete_sound`
Deletes by `id`. Alarms that used it fall back to the default tone.

`ring_phone`
Rings the phone right now at full volume and turns off Do Not Disturb, until Tyler dismisses it or `max_minutes` runs out (default 10). Optional: `volume`, `sound_id`, `override_dnd`, `max_minutes` (1-30). Use it only when Tyler asks you to find or ring his phone.

`stop_ringing`
Stops the phone if it's ringing.

`create_pairing_link`
Makes a one-time link to pair a phone, needed after a reinstall or on a new phone. Optional `expires_in_minutes` (5-1440, default 30). Give Tyler the link itself, and tell him to open it in Chrome on the phone.

## How to handle common requests

"Set an alarm for 3:25 today"
Build `fire_at` for today in the phone's timezone, e.g. `2026-12-03T15:25:00-07:00`. If that time has already passed, say so and ask whether he means tomorrow. Don't silently move it to tomorrow.

"Wake me up at 6 on weekdays"
`create_alarm` with `time: "06:00"`, `days: "weekdays"`.

"Make it quieter" / "change the sound to birds"
`update_alarm` with a lower `volume` (25 is quiet) or a new `sound_id`. For a sound that doesn't exist yet, find an openly licensed audio file, add it with `add_sound_from_url`, then point the alarm at it. A `Birdsong` sound already exists.

Custom voice or ElevenLabs sounds
Generate the audio file, then upload it with curl (raw bytes, up to about 4 MB through this route):

```
curl -X POST "https://toolbox-api-jtylerray.vercel.app/api/sounds?name=Morning%20message" \
  -H "Authorization: Bearer $TOOLBOX_TOKEN" \
  -H "Content-Type: audio/mpeg" \
  --data-binary @morning.mp3
```

The response contains the new sound's `id`.

"Where's my phone?" / "find my phone"
Call `ring_phone`. If he says he found it, call `stop_ringing`. Separately, the phone rings by itself when it receives a text that says exactly "find me". That works without you.

## Calendar meeting alarms (the server does this, not you)

The Toolbox API server puts an alarm on the phone 10 minutes before every meeting on Tyler's calendars (Onya and personal) that has at least one other person or a meeting link (Zoom, Google Meet, Teams and similar, in the location, notes or attached call) and that Tyler hasn't declined. If that 10-minute alarm would ring while another such meeting is still going (back to back, a short gap, or double-booked), it rings 1 minute before instead, at 25% volume. Events someone else organized count as meetings too (for example Calendly bookings, or invites with a hidden guest list). Snooze is 9 minutes. It runs:
- within seconds of any change on either calendar (Google notifies the server)
- every day at 5:00 AM Arizona time, as a full check

It looks 30 days ahead. A meeting on both calendars gets one alarm, labeled for Onya. Labels look like `Cal (Onya): <title>` or `Cal (Tyler): <title>`, and these alarms have `source: "calendar"`.

Recurring meetings that repeat every week (or every day) get one repeating alarm per series. A cancelled, declined or moved occurrence becomes a date in the alarm's `calendar_skip_dates`, and a moved one also gets its own one-time alarm at the new time. Every-other-week, monthly, soon-ending and DST-straddling series get one-time alarms per occurrence instead. A series that starts later in the window gets its repeating alarm right away, with the days before it skipped.

Wake-up: on a day whose first meeting (one that gets a meeting alarm) starts before 7:00 phone time, the sync adds a "Wake up: first meeting at 6:45 AM" alarm 30 minutes before it. The usual wake-up time is one repeating alarm with skip dates; odd days get one-time alarms. It follows the calendar only, so skipping a meeting alarm doesn't move it. Turning the repeating wake-up off for good stops all wake-ups. Don't create wake-up alarms by hand.

When Tyler switches off a repeating alarm on the phone, the app asks: skip just the next one (added to `skip_dates`), or turn it off for good (`enabled: false`, and the sync leaves it off and makes no alarms for that meeting).

Rules for you:
- Don't create, move or delete `Cal (` alarms yourself. The server owns them.
- If Tyler deletes one on the phone, it stays deleted unless the meeting moves to a new time.
- `calendar_status` shows when each calendar last synced and any error. `sync_calendar` forces a sync now. Use them only to check or troubleshoot.

## Errors

Errors come back as plain sentences that explain what was wrong. Common ones:
- A time without an offset
- A time in the past
- A repeating alarm missing `time` or `days`
- An unknown `sound_id`
- An unknown field

Fix the input and retry once. Don't loop.

## REST equivalent

Base URL: `https://toolbox-api-jtylerray.vercel.app`. Every request needs `Authorization: Bearer <token>` (the same token as the MCP setup). Request and response bodies are JSON with the same fields as above.

| Action | Request |
| --- | --- |
| Phone status | `GET /api/phone` |
| List alarms | `GET /api/alarms` |
| Create alarm | `POST /api/alarms` |
| Get alarm | `GET /api/alarms/{id}` |
| Update alarm | `PATCH /api/alarms/{id}` |
| Delete alarm | `DELETE /api/alarms/{id}` |
| List sounds | `GET /api/sounds` |
| Add sound from URL | `POST /api/sounds` with `{"name": "...", "url": "..."}` |
| Upload sound | `POST /api/sounds?name=...` with raw audio bytes |
| Delete sound | `DELETE /api/sounds/{id}` |
| Ring now | `POST /api/ring` |
| Stop ringing | `POST /api/stop` |
| Pairing link | `POST /api/pairing-link` with optional `{"expires_in_minutes": 60}` |
| Calendar status | `GET /api/calendar` |
| Sync calendar now | `POST /api/calendar/sync` |
