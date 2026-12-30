import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';

process.env.SUPABASE_URL = 'https://db.test';
process.env.SUPABASE_SECRET_KEY = 'k';
process.env.COMPOSIO_API_KEY = 'c';
process.env.PERSONAL_OS_URL = 'https://os.test';
process.env.PERSONAL_OS_CALENDAR_SECRET = 's';

const { runSync, handleNotification } = await import('../lib/calendarSync.js');
const { sha256 } = await import('../lib/http.js');

// ---- a tiny in-memory PostgREST + Composio ----

let db;
let calendarEvents;
let calendarMasters;
let composioCalls;
const osCalls = [];

const H = 3_600_000;
const iso = (ms) => new Date(ms).toISOString();

function matches(row, key, cond) {
  const v = row[key];
  if (cond.startsWith('eq.')) return String(v) === cond.slice(3);
  if (cond === 'is.null') return v == null;
  if (cond.startsWith('lt.')) return v != null && Date.parse(v) < Date.parse(cond.slice(3).replace(/"/g, ''));
  if (cond.startsWith('in.(')) {
    const list = cond.slice(4, -1).match(/"(?:[^"\\]|\\.)*"|[^,]+/g).map((s) => s.replace(/^"|"$/g, ''));
    return list.includes(String(v));
  }
  throw new Error(`unsupported filter ${key}=${cond}`);
}

function filterRows(rows, params) {
  return rows.filter((row) => {
    for (const [k, v] of params) {
      if (['select', 'order', 'on_conflict', 'limit'].includes(k)) continue;
      if (k === 'or') {
        const parts = v.slice(1, -1).split(/,(?=[a-z_]+\.)/);
        if (!parts.some((p) => { const i = p.indexOf('.'); return matches(row, p.slice(0, i), p.slice(i + 1)); })) return false;
      } else if (!matches(row, k, v)) return false;
    }
    return true;
  });
}

const json = (body, status = 200) => new Response(body === undefined ? null : JSON.stringify(body), { status });

async function fakeFetch(url, init = {}) {
  const u = new URL(url);
  const method = init.method || 'GET';
  const body = init.body ? JSON.parse(init.body) : undefined;
  if (u.host === 'os.test') {
    osCalls.push({ body, lease: db.toolbox_calendar_state?.[0]?.lease_until ?? null });
    return json({ ok: true });
  }
  if (u.host === 'backend.composio.dev') {
    composioCalls.push(u.pathname);
    if (u.pathname.endsWith('/connected_accounts')) return json({ items: [{ id: 'ca_onya', user_id: 'u' }, { id: 'ca_tyler', user_id: 'u' }] });
    const slug = u.pathname.split('/').pop();
    const account = body.connected_account_id;
    if (slug === 'GOOGLECALENDAR_GET_CALENDAR') {
      return json({ successful: true, data: { calendar_data: { id: account === 'ca_onya' ? 'me@onya.test' : 'me@tyler.test' } } });
    }
    if (slug === 'GOOGLECALENDAR_EVENTS_LIST') {
      const items = body.arguments.singleEvents ? calendarEvents[account] : calendarMasters[account];
      return json({ successful: true, data: { items: items ?? [] } });
    }
    throw new Error(`unexpected tool ${slug}`);
  }
  if (u.pathname.startsWith('/realtime/')) return json({});
  const table = u.pathname.split('/').pop();
  const rows = (db[table] ??= []);
  const params = [...u.searchParams.entries()];
  const hit = filterRows(rows, params);
  const prefer = init.headers?.Prefer || '';
  if (method === 'GET') return json(hit);
  if (method === 'PATCH') {
    hit.forEach((r) => Object.assign(r, body));
    return prefer.includes('return=representation') ? json(hit) : json(undefined, 204);
  }
  if (method === 'DELETE') {
    db[table] = rows.filter((r) => !hit.includes(r));
    return json(undefined, 204);
  }
  if (method === 'POST') {
    const key = u.searchParams.get('on_conflict') || 'id';
    for (const item of [].concat(body)) {
      const existing = rows.find((r) => r[key] === item[key]);
      if (existing) Object.assign(existing, item);
      else rows.push({ ...item });
    }
    return json(undefined, 201);
  }
  throw new Error(`unexpected ${method} ${url}`);
}

globalThis.fetch = fakeFetch;

const meeting = (id, startMs, over = {}) => ({
  id,
  iCalUID: `${id}@google.com`,
  status: 'confirmed',
  eventType: 'default',
  summary: `Meeting ${id}`,
  start: { dateTime: iso(startMs) },
  attendees: [{ email: 'me', self: true, responseStatus: 'accepted' }, { email: 'client@example.com' }],
  ...over,
});

beforeEach(() => {
  composioCalls = [];
  calendarEvents = {};
  calendarMasters = {};
  db = {
    toolbox_calendars: [
      { id: 'onya', label: 'Onya', email: 'me@onya.test', priority: 10, enabled: true },
      { id: 'tyler', label: 'Tyler', email: 'me@tyler.test', priority: 20, enabled: true },
    ],
    toolbox_calendar_alarms: [],
    toolbox_calendar_series: [],
    toolbox_alarms: [],
    toolbox_calendar_state: [{ id: 1, lease_until: null, dirty: false }],
    toolbox_device: [{ id: 1, realtime_channel: 'ch', agent_token_hash: 'x' }],
  };
});

test('creates one alarm per meeting, dedupes across calendars, and is idempotent', async () => {
  const t = Date.now() + 3 * H;
  calendarEvents.ca_onya = [meeting('a', t)];
  calendarEvents.ca_tyler = [meeting('a', t), meeting('b', t + H)];

  const first = await runSync('test');
  assert.equal(first.created, 2);
  assert.equal(db.toolbox_alarms.length, 2);
  const a = db.toolbox_alarms.find((r) => r.label === 'Cal (Onya): Meeting a');
  assert.ok(a, 'shared meeting is named for Onya');
  assert.equal(a.snooze_minutes, 9);
  assert.equal(a.source, 'calendar');
  assert.equal(Date.parse(a.fire_at), t - 10 * 60_000);
  assert.equal(db.toolbox_calendars[0].composio_account_id, 'ca_onya');
  assert.equal(db.toolbox_calendar_state[0].lease_until, null, 'lease released');

  const second = await runSync('test');
  assert.deepEqual([second.created, second.moved, second.relabeled, second.removed], [0, 0, 0, 0]);
  assert.equal(db.toolbox_alarms.length, 2);
});

test('moves, removes cancelled, and leaves a phone-deleted alarm deleted', async () => {
  const t = Date.now() + 3 * H;
  calendarEvents.ca_onya = [meeting('a', t), meeting('b', t + H), meeting('c', t + 2 * H)];
  await runSync('test');

  // Owner deletes c on the phone (FK sets the mapping's alarm_id to null).
  const c = db.toolbox_calendar_alarms.find((m) => m.event_key.startsWith('c@'));
  db.toolbox_alarms = db.toolbox_alarms.filter((r) => r.id !== c.alarm_id);
  c.alarm_id = null;

  // a moves an hour later, b is cancelled.
  calendarEvents.ca_onya = [meeting('a', t + H, { originalStartTime: { dateTime: iso(t) } }), meeting('c', t + 2 * H)];
  const r = await runSync('test');
  assert.deepEqual([r.created, r.moved, r.removed], [0, 1, 1]);
  assert.equal(db.toolbox_alarms.length, 1);
  assert.equal(Date.parse(db.toolbox_alarms[0].fire_at), t + H - 10 * 60_000);
});

test('a failing calendar stops the run before anything is removed', async () => {
  const t = Date.now() + 3 * H;
  calendarEvents.ca_onya = [meeting('a', t)];
  await runSync('test');
  calendarEvents.ca_tyler = 'broken';
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    if (String(url).includes('EVENTS_LIST') && JSON.parse(init.body).connected_account_id === 'ca_tyler') return json({ error: 'boom' }, 500);
    return realFetch(url, init);
  };
  try {
    await assert.rejects(runSync('test'));
  } finally {
    globalThis.fetch = realFetch;
  }
  assert.equal(db.toolbox_alarms.length, 1, 'existing alarm kept');
  assert.equal(db.toolbox_calendar_state[0].lease_until, null, 'lease released after failure');
});

test('a second trigger during a sync queues another pass instead of running in parallel', async () => {
  db.toolbox_calendar_state[0].lease_until = iso(Date.now() + 60_000);
  const r = await runSync('test');
  assert.equal(r.queued, true);
  assert.equal(db.toolbox_calendar_state[0].dirty, true);
});

test('notifications need the channel token', async () => {
  db.toolbox_calendars[0].channel_id = 'chan';
  db.toolbox_calendars[0].channel_token_hash = sha256('secret');
  assert.deepEqual(await handleNotification({ 'x-goog-channel-id': 'chan', 'x-goog-channel-token': 'wrong' }), { ignored: true });
  assert.deepEqual(await handleNotification({ 'x-goog-channel-id': 'chan', 'x-goog-channel-token': 'secret', 'x-goog-resource-state': 'sync' }), { ok: true });
  const r = await handleNotification({ 'x-goog-channel-id': 'chan', 'x-goog-channel-token': 'secret', 'x-goog-resource-state': 'exists' });
  assert.equal(r.reason, 'change on onya');
});

test('series mode: a weekly meeting becomes one repeating alarm, and stays off if switched off', async () => {
  // Monday-to-Friday 9:00 Phoenix, started last month.
  const series = { id: 's', iCalUID: 's@google.com', status: 'confirmed', summary: 'Daily', recurrence: ['RRULE:FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR'],
    start: { dateTime: '2026-11-02T09:00:00-07:00', timeZone: 'America/Phoenix' } };
  const instances = [];
  for (let d = 0; d < 33; d++) {
    const day = new Date(Date.now() + d * 86_400_000);
    const date = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Phoenix' }).format(day);
    const wd = new Date(`${date}T12:00:00Z`).getUTCDay();
    if (wd === 0 || wd === 6) continue;
    const start = new Date(`${date}T16:00:00Z`).toISOString();
    if (Date.parse(start) - 10 * 60_000 <= Date.now()) continue;
    instances.push(meeting(`s_${date}`, Date.parse(start), { iCalUID: 's@google.com', recurringEventId: 's', summary: 'Daily', originalStartTime: { dateTime: start } }));
  }
  calendarEvents.ca_onya = instances;
  calendarMasters.ca_onya = [series];

  // Old app: one alarm per occurrence.
  db.toolbox_device[0].app_version = '1.0.3';
  const before = await runSync('test');
  assert.equal(before.series_mode, false);
  const inWindow = instances.filter((e) => Date.parse(e.start.dateTime) <= Date.now() + 30 * 86_400_000);
  assert.equal(db.toolbox_alarms.length, inWindow.length);

  // New app: they collapse into one repeating alarm.
  db.toolbox_device[0].app_version = '1.0.4';
  const after = await runSync('test');
  assert.equal(after.series_created, 1);
  assert.equal(db.toolbox_alarms.length, 1);
  const alarm = db.toolbox_alarms[0];
  assert.deepEqual([alarm.kind, alarm.time_of_day, alarm.days, alarm.source], ['repeat', '08:50', [1, 2, 3, 4, 5], 'calendar']);
  assert.equal(db.toolbox_calendar_alarms.length, 0);
  assert.deepEqual(alarm.calendar_skip_dates, []);

  // Owner turns it off for good; then one occurrence is cancelled.
  alarm.enabled = false;
  calendarEvents.ca_onya = instances.slice(1);
  const third = await runSync('test');
  assert.equal(third.series_updated, 1);
  assert.equal(db.toolbox_alarms[0].enabled, false, 'still off');
  assert.equal(db.toolbox_alarms[0].calendar_skip_dates.length, 1);
  assert.equal(db.toolbox_alarms.length, 1, 'no one-time alarms for a muted series');
});

test('wake-up: an early first meeting adds a wake-up 30 minutes before it', async () => {
  // Weekdays 6:45 Phoenix, plus one Saturday at 6:20 as a one-off.
  const series = { id: 'w', iCalUID: 'w@google.com', status: 'confirmed', summary: 'Pre Sync', recurrence: ['RRULE:FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR'],
    start: { dateTime: '2026-11-02T06:45:00-07:00', timeZone: 'America/Phoenix' } };
  const events = [];
  let saturday = null;
  for (let d = 1; d < 33; d++) {
    const date = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Phoenix' }).format(new Date(Date.now() + d * 86_400_000));
    const wd = new Date(`${date}T12:00:00Z`).getUTCDay();
    if (wd === 6 && !saturday && d < 25) {
      saturday = date;
      events.push(meeting(`sat_${date}`, Date.parse(`${date}T13:20:00Z`)));
    }
    if (wd === 0 || wd === 6) continue;
    const start = `${date}T13:45:00.000Z`;
    events.push(meeting(`w_${date}`, Date.parse(start), { iCalUID: 'w@google.com', recurringEventId: 'w', summary: 'Pre Sync', originalStartTime: { dateTime: start } }));
  }
  calendarEvents.ca_onya = events;
  calendarMasters.ca_onya = [series];
  db.toolbox_device[0].app_version = '1.0.4';

  const first = await runSync('test');
  const wake = db.toolbox_alarms.find((a) => a.label === 'Wake up: first meeting at 6:45 AM');
  assert.ok(wake, first.wake_repeating);
  assert.deepEqual([wake.kind, wake.time_of_day, wake.days], ['repeat', '06:15', [1, 2, 3, 4, 5]]);
  const once = db.toolbox_alarms.filter((a) => a.label === 'Wake up: first meeting at 6:20 AM');
  assert.equal(once.length, 1);
  assert.equal(once[0].fire_at, `${saturday}T12:50:00.000Z`);
  assert.equal(db.toolbox_alarms.filter((a) => a.kind === 'repeat').length, 2, 'meeting series and wake-up');

  // Owner turns the wake-up off for good: it stays off, and no one-time wake-ups either.
  wake.enabled = false;
  await runSync('test');
  assert.equal(db.toolbox_alarms.find((a) => a.id === wake.id).enabled, false);
  assert.equal(db.toolbox_alarms.filter((a) => a.label.startsWith('Wake up') && a.kind === 'once').length, 0);
});

test('back to back: quiet 1-minute alarm; a volume set by hand stays; old rows get the rule once', async () => {
  const t = Date.now() + 5 * H;
  const end = (ms) => ({ end: { dateTime: iso(ms) } });
  calendarEvents.ca_onya = [meeting('first', t - H, end(t)), meeting('next', t, end(t + H))];

  await runSync('test');
  const next = db.toolbox_alarms.find((a) => a.label === 'Cal (Onya): Meeting next');
  assert.equal(Date.parse(next.fire_at), t - 60_000);
  assert.equal(next.volume, 25);
  assert.equal(db.toolbox_alarms.find((a) => a.label === 'Cal (Onya): Meeting first').volume, 80);

  // Owner turns it up on the phone: the next sync leaves it.
  next.volume = 60;
  await runSync('test');
  assert.equal(next.volume, 60);

  // A row from before volumes were tracked gets the rule's volume once.
  db.toolbox_calendar_alarms.find((m) => m.event_key.includes('next')).volume = null;
  const r = await runSync('test');
  assert.equal(r.volume_set, 1);
  assert.equal(next.volume, 25);

  // The first meeting is cancelled: back to the usual 10 minutes, full volume.
  calendarEvents.ca_onya = [meeting('next', t, end(t + H))];
  await runSync('test');
  assert.equal(Date.parse(next.fire_at), t - 10 * 60_000);
  assert.equal(next.volume, 80);
});

test('a weekly call the owner added alone, with a Zoom link, gets one repeating alarm', async () => {
  db.toolbox_device[0].app_version = '1.0.5';
  db.toolbox_device[0].timezone = 'America/Phoenix';
  const first = Math.ceil((Date.now() + 24 * H) / (24 * H)) * 24 * H + 19 * H; // noon in Phoenix
  const day = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'][new Date(first).getUTCDay()];
  const solo = { attendees: undefined, organizer: { email: 'me@tyler.test', self: true } };
  const weekly = (id, over) => [0, 1, 2, 3].map((n) =>
    meeting(`${id}_${n}`, first + n * 7 * 24 * H, { ...solo, iCalUID: `${id}@google.com`, recurringEventId: id, ...over }));
  calendarEvents = { ca_onya: [], ca_tyler: [...weekly('call', { location: 'https://us02web.zoom.us/j/1' }), ...weekly('gym', { summary: 'Gym' })] };
  const master = (id) => ({ id, iCalUID: `${id}@google.com`, status: 'confirmed', start: { dateTime: iso(first), timeZone: 'America/Phoenix' }, recurrence: [`RRULE:FREQ=WEEKLY;BYDAY=${day}`] });
  calendarMasters = { ca_tyler: [master('call'), master('gym')] };
  await runSync('test');
  assert.equal(db.toolbox_alarms.length, 1, 'the call only, not the gym');
  assert.equal(db.toolbox_alarms[0].kind, 'repeat');
  assert.equal(db.toolbox_alarms[0].time_of_day, '11:50');
});

test('Personal OS gets the hours once, after the sync has given its lease back', async () => {
  const t = Date.now() + 3 * H;
  calendarEvents.ca_onya = [meeting('a', t)];
  osCalls.length = 0;
  const r = await runSync('test');
  assert.equal(r.personal_os, 'sent 8 days');
  assert.equal(osCalls.length, 1);
  assert.equal(osCalls[0].lease, null, 'the lease is free while it sends');
  assert.equal(osCalls[0].body.days.length, 8);
});
