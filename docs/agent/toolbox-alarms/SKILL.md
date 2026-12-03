---
name: toolbox-alarms
description: Set, change, list and delete alarms on Tyler's Android phone, change alarm sounds and volume, and ring the phone (find my phone). Use whenever Tyler asks for an alarm or reminder that should ring on his phone, asks to find his phone, or when a routine needs to put calendar meetings on the phone as alarms.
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

## Morning calendar routine

Each morning, and whenever a new meeting is added, put an alarm on the phone 10 minutes before every calendar event that has at least one other attendee.

1. Call `phone_status` to get the timezone.
2. Read today's events from Tyler's calendar. Skip all-day events, events he declined, and events where he is the only attendee.
3. For each event, the alarm time is the event start minus 10 minutes. Skip it if that time has already passed.
4. Label each alarm `Cal: <event title>` (shorten long titles to about 60 characters). The prefix marks alarms the routine owns.
5. Call `list_alarms` and compare with the existing `Cal:` alarms for today:
   - An alarm already exists with the same label and `fire_at`: leave it.
   - The event moved: `update_alarm` the existing one to the new `fire_at`.
   - The event was cancelled or no longer has other attendees: `delete_alarm`.
   - The event is new: `create_alarm`.
6. Never touch alarms whose label doesn't start with `Cal:`. Those are Tyler's own.
7. Report briefly what changed, e.g. "Added 2, moved 1, removed 0".

One-time alarms switch themselves off after they ring. Old `Cal:` alarms from previous days can be deleted during the routine to keep the list short.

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
