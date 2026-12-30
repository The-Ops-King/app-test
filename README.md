# Toolbox

A native Android app (Kotlin + Jetpack Compose) for one person's phone. It holds small mini apps, installs straight from this repo, and updates itself. It never goes through the Play Store.

## How updates work

`scripts/release.sh` builds a signed APK and force-pushes it to the `releases` branch with an `update.json` next to it. When the app opens, it reads `releases/toolbox/update.json` from raw.githubusercontent.com. If that version is newer, it shows an "Update now" banner, downloads the APK, checks its SHA-256 and installs it with `PackageInstaller`.

The `releases` branch is rebuilt on every release and only holds the newest and previous APK. Don't commit to it by hand.

Fresh install link: https://raw.githubusercontent.com/The-Ops-King/app-test/releases/toolbox/toolbox.apk

## Signing key

Every release must be signed with the same key, or installed copies refuse the update. The key is never committed. It lives in the owner's Google Drive (`Toolbox/signing`), which is also the backup. `scripts/release.sh` checks the certificate fingerprint and refuses to publish an APK signed with anything else.

## Adding a mini app

1. Write its screen under `app/src/main/java/com/theopsking/toolbox/`.
2. Add an entry to `miniApps` in `MiniApps.kt`.

## Off the Scale cards

Cards live in `app/src/main/assets/off_the_scale/prompts.json`. Each scale is either `{"label": "useful"}`, which shows as "Least useful" / "Most useful", or `{"low": "Cutest", "high": "Scariest"}`. The unit tests check that every card is a question with exactly three scales.

## Building locally

```
scripts/install-android-sdk.sh
./gradlew testDebugUnitTest assembleDebug
```

## Alarms

The Alarms mini app is a full alarm clock that an agent can also control.

- **Phone:** alarms are scheduled with `AlarmManager.setAlarmClock` and ring through `RingService` on the alarm stream, so they work offline and in Doze. A foreground `SyncService` keeps a WebSocket to Supabase Realtime open. Messages on it carry no data; they only tell the phone to call `/api/device/sync`. `FindMeListener` rings the phone at full volume when an incoming message is exactly "find me".
- **Server:** `server/` is a Vercel project (`toolbox-api`, root directory `server`) that deploys on push to `main`. Data is in the `toolbox_` tables and the `toolbox-sounds` bucket of the "logic" Supabase project (`server/supabase/*.sql`). The agent token and device token are stored only as SHA-256 hashes in `toolbox_device`.

### Agent API

Base URL: `https://toolbox-api-jtylerray.vercel.app`. Every call needs `Authorization: Bearer <agent token>`.

- MCP (for Claude Code): `POST /api/mcp`. Tools: `phone_status`, `list_alarms`, `create_alarm`, `update_alarm`, `delete_alarm`, `list_sounds`, `add_sound_from_url`, `delete_sound`, `ring_phone`, `stop_ringing`, `create_pairing_link`.
- REST:
  - `GET|POST /api/alarms`, `GET|PATCH|DELETE /api/alarms/{id}`
  - `GET /api/sounds`, `POST /api/sounds` (JSON `{name, url}` or raw audio bytes with `?name=`), `DELETE /api/sounds/{id}`
  - `POST /api/ring`, `POST /api/stop`, `GET /api/phone`, `POST /api/pairing-link`

### Calendar meeting alarms

The server puts an alarm 10 minutes before every event with other people or a meeting link such as Zoom, Google Meet or Teams (not declined, not all-day) on the calendars listed in `toolbox_calendars`, up to 30 days ahead, recurring meetings included. If the 10-minute alarm would ring during another such meeting, it rings 1 minute before instead, at 25% volume (`leadPicker` and `volumeFor` in `server/lib/calendar.js`; the sync only changes an alarm's volume when that rule's choice changes, so a volume set on the phone stays). The link can be the attached video call or be in the location or notes (`hasMeetingLink`). An event organized by someone else counts as a meeting even if no other guest is listed; a recurring meeting whose warning differs by day repeats at its usual time and gets one-time alarms on the other days. Calendars are read through Composio (`COMPOSIO_API_KEY`); each row is matched to its Composio connection by email.

- Google push channels call `POST /api/calendar/notify` on every change; the per-channel token is checked against `channel_token_hash`.
- Vercel Cron calls `GET /api/cron/calendar` daily at 12:00 UTC (5:00 Arizona) with `CRON_SECRET`. It renews the push channels and runs a full sync.
- `toolbox_calendar_alarms` maps each meeting (`iCalUID|original start`) to its alarm. A meeting on several calendars gets one alarm, named for the calendar with the lowest `priority`. An alarm deleted on the phone stays deleted unless the meeting moves.
- Agent endpoints: `GET /api/calendar` (status), `POST /api/calendar/sync` (force). MCP: `calendar_status`, `sync_calendar`.
- Weekly and daily series become one repeating alarm each (`toolbox_calendar_series`, logic in `server/lib/calendarSeries.js`). Cancelled, declined or moved occurrences go into the alarm's `calendar_skip_dates`; the owner's own skips are `skip_dates`. This only turns on once the phone reports app version 1.0.4 or later, since older apps ignore skip dates.
- Wake-up (`server/lib/calendarWake.js`): if a day's first meeting starts before 7:00 phone time, an alarm rings 30 minutes before it. The most common time is one repeating alarm (series key `wake`) with skip dates; other days get one-time alarms (`wake|<date>` in `toolbox_calendar_alarms`).
- When the phone reports a new app version or time zone, the API runs a calendar sync in the background (`waitUntil`), so alarms are re-planned without waiting for 5 AM.
- To add a calendar: connect it in Composio, then insert a row into `toolbox_calendars` (id, label, email, priority).

One-time alarms take `fire_at` with an explicit UTC offset. Repeating alarms take `time` ("HH:MM") and `days` (1-7 with 1 = Monday, `mon`..`sun`, or `weekdays`, `weekends`, `daily`) in the phone's local time.

Upload a local audio file, e.g. from ElevenLabs:

```
curl -X POST "$BASE/api/sounds?name=Wake%20up" -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: audio/mpeg" --data-binary @wake-up.mp3
```
