import { randomBytes, randomUUID } from 'node:crypto';
import { HttpError, sameSecret, sha256 } from './http.js';
import { SNOOZE_MINUTES, WINDOW_DAYS, alarmIdFor, desiredAlarms, planChanges } from './calendar.js';
import { calendarAccounts, execute, visibleToolkits } from './composio.js';
import { pokePhone, rest } from './supabase.js';

export const PUBLIC_URL = process.env.TOOLBOX_PUBLIC_URL || 'https://toolbox-api-jtylerray.vercel.app';
const LEASE_SECONDS = 120;
const MAX_PASSES = 3;
const CHANNEL_TTL_SECONDS = 30 * 86_400; // Google may cap this lower; we renew from the real expiry
const RENEW_BEFORE_MS = 3 * 86_400_000;
const EVENT_FIELDS =
  'items(id,iCalUID,status,summary,start,originalStartTime,eventType,attendees(email,self,resource,responseStatus)),nextPageToken';

const nowIso = () => new Date().toISOString();
const inList = (values) => encodeURIComponent(`in.(${values.map((v) => `"${String(v).replace(/["\\]/g, '\\$&')}"`).join(',')})`);
const q = encodeURIComponent;

// ---------- calendars and Composio accounts ----------

async function enabledCalendars() {
  return rest('toolbox_calendars?enabled=eq.true&select=*&order=priority');
}

/** Matches each calendar row to its Composio connection by the account's email. */
async function resolveAccounts(calendars) {
  if (calendars.every((c) => c.composio_account_id)) return;
  const accounts = await calendarAccounts();
  const byEmail = new Map();
  const seen = [];
  for (const account of accounts) {
    try {
      const data = await execute('GOOGLECALENDAR_GET_CALENDAR', account, { calendar_id: 'primary' });
      const email = String(data?.calendar_data?.id || '').toLowerCase();
      if (email) byEmail.set(email, account);
      seen.push(`${account.id}: ${email || 'no calendar id returned'}`);
    } catch (e) {
      seen.push(`${account.id}: ${String(e.message).slice(0, 200)}`); // a broken connection just can't be matched
    }
  }
  for (const c of calendars) {
    if (c.composio_account_id) continue;
    const account = byEmail.get(c.email.toLowerCase());
    if (!account) {
      let found = `Found: ${seen.join('; ')}`;
      if (!seen.length) {
        const toolkits = await visibleToolkits().catch((e) => [`(could not list: ${e.message})`]);
        found = `This Composio API key sees no active Google Calendar connections. Active connections it can see: ${toolkits.join(', ') || 'none'}. The key is probably from a different Composio project than the connections.`;
      }
      throw new HttpError(502, `no active Composio Google Calendar connection for "${c.label}". ${found}`);
    }
    c.composio_account_id = account.id;
    c.composio_user_id = account.user_id;
    await rest(`toolbox_calendars?id=eq.${q(c.id)}`, {
      method: 'PATCH',
      body: { composio_account_id: account.id, composio_user_id: account.user_id },
    });
  }
}

const accountOf = (c) => ({ id: c.composio_account_id, user_id: c.composio_user_id });

/** Every event on the calendar's primary calendar from now through the window, recurring ones expanded. */
async function fetchEvents(c, now) {
  const events = [];
  let pageToken;
  for (let page = 0; page < 20; page++) {
    const args = {
      calendarId: 'primary',
      timeMin: new Date(now).toISOString(),
      timeMax: new Date(now + (WINDOW_DAYS + 1) * 86_400_000).toISOString(),
      singleEvents: true,
      showDeleted: false,
      eventTypes: ['default'],
      maxResults: 250,
      fields: EVENT_FIELDS,
    };
    if (pageToken) args.pageToken = pageToken;
    const data = await execute('GOOGLECALENDAR_EVENTS_LIST', accountOf(c), args);
    if (!Array.isArray(data?.items)) throw new HttpError(502, `unexpected event list from Composio for "${c.label}"`);
    events.push(...data.items);
    pageToken = data.nextPageToken;
    if (!pageToken) return events;
  }
  throw new HttpError(502, `too many events on "${c.label}"`);
}

/** If a stored connection stopped working (e.g. reconnected), find it again once. */
async function eventsFor(c, now) {
  try {
    return await fetchEvents(c, now);
  } catch (e) {
    if (!c.composio_account_id) throw e;
    c.composio_account_id = null;
    c.composio_user_id = null;
    await resolveAccounts([c]);
    return fetchEvents(c, now);
  }
}

// ---------- the sync itself ----------

async function syncOnce() {
  const calendars = await enabledCalendars();
  if (!calendars.length) return { calendars: 0, created: 0, moved: 0, relabeled: 0, removed: 0, forgotten: 0 };
  await resolveAccounts(calendars);
  const now = Date.now();

  // Any calendar failing stops the whole run before anything is removed, so a
  // Composio hiccup can never look like "all meetings were cancelled".
  const sources = [];
  for (const c of calendars) {
    try {
      sources.push({ calendar: c, events: await eventsFor(c, now) });
    } catch (e) {
      await rest(`toolbox_calendars?id=eq.${q(c.id)}`, { method: 'PATCH', body: { last_error: String(e.message).slice(0, 500) } });
      throw e;
    }
  }

  const desired = desiredAlarms(sources, now);
  const mappings = await rest('toolbox_calendar_alarms?select=*');
  const plan = planChanges(desired, mappings, now);

  if (plan.create.length) {
    // Upsert on a per-meeting id, so a create retried after a crash can't duplicate.
    await rest('toolbox_alarms?on_conflict=id', {
      method: 'POST',
      prefer: 'resolution=merge-duplicates',
      body: plan.create.map((w) => ({
        id: alarmIdFor(w.event_key),
        label: w.label,
        kind: 'once',
        fire_at: w.fire_at,
        time_of_day: null,
        days: [],
        enabled: true,
        snooze_minutes: SNOOZE_MINUTES,
        source: 'calendar',
      })),
    });
  }

  for (const u of plan.update) {
    const body = { label: u.label };
    if (u.moved) Object.assign(body, { fire_at: u.fire_at, enabled: true });
    await rest(`toolbox_alarms?id=eq.${u.alarm_id}`, { method: 'PATCH', body });
  }

  const upserts = [
    ...plan.create.map((w) => ({ ...w, alarm_id: alarmIdFor(w.event_key) })),
    ...plan.update.map(({ moved, ...u }) => u),
  ];
  if (upserts.length) {
    await rest('toolbox_calendar_alarms?on_conflict=event_key', {
      method: 'POST',
      prefer: 'resolution=merge-duplicates',
      body: upserts.map((m) => ({
        event_key: m.event_key,
        calendar_id: m.calendar_id,
        alarm_id: m.alarm_id,
        label: m.label,
        starts_at: m.starts_at,
        fire_at: m.fire_at,
      })),
    });
  }

  const gone = [...plan.remove, ...plan.forget];
  const alarmIds = gone.map((m) => m.alarm_id).filter(Boolean);
  if (alarmIds.length) await rest(`toolbox_alarms?id=${inList(alarmIds)}`, { method: 'DELETE' });
  if (gone.length) {
    for (let i = 0; i < gone.length; i += 50) {
      const keys = gone.slice(i, i + 50).map((m) => m.event_key);
      await rest(`toolbox_calendar_alarms?event_key=${inList(keys)}`, { method: 'DELETE' });
    }
  }

  const changed = plan.create.length + plan.update.length + alarmIds.length;
  if (changed) await pokePhone();

  await rest(`toolbox_calendars?id=${inList(calendars.map((c) => c.id))}`, {
    method: 'PATCH',
    body: { last_synced_at: nowIso(), last_error: null },
  });

  return {
    calendars: calendars.length,
    created: plan.create.length,
    moved: plan.update.filter((u) => u.moved).length,
    relabeled: plan.update.filter((u) => !u.moved).length,
    removed: plan.remove.length,
    forgotten: plan.forget.length,
  };
}

// ---------- lease, so overlapping triggers never run two syncs at once ----------

async function tryLease() {
  const until = new Date(Date.now() + LEASE_SECONDS * 1000).toISOString();
  const rows = await rest(`toolbox_calendar_state?id=eq.1&or=${q(`(lease_until.is.null,lease_until.lt."${nowIso()}")`)}`, {
    method: 'PATCH',
    body: { lease_until: until, dirty: false },
    prefer: 'return=representation',
  });
  return rows.length > 0;
}

/** Releases only if nothing asked for another pass meanwhile. */
async function tryRelease() {
  const rows = await rest('toolbox_calendar_state?id=eq.1&dirty=eq.false', {
    method: 'PATCH',
    body: { lease_until: null },
    prefer: 'return=representation',
  });
  return rows.length > 0;
}

/**
 * Runs a sync now, or, if one is already running, marks it to run again when it
 * finishes. Either way the latest calendar state ends up on the phone.
 */
export async function runSync(reason) {
  if (!(await tryLease())) {
    await rest('toolbox_calendar_state?id=eq.1', { method: 'PATCH', body: { dirty: true } });
    // The holder may have released between our two calls; if so, run it ourselves.
    if (!(await tryLease())) return { queued: true, note: 'a sync was already running; it will run again' };
  }
  let result;
  try {
    for (let pass = 1; ; pass++) {
      result = { reason, pass, ...(await syncOnce()) };
      if (await tryRelease()) break;
      await rest('toolbox_calendar_state?id=eq.1', {
        method: 'PATCH',
        body: { dirty: false, lease_until: new Date(Date.now() + LEASE_SECONDS * 1000).toISOString() },
      });
      if (pass >= MAX_PASSES) {
        await rest('toolbox_calendar_state?id=eq.1', { method: 'PATCH', body: { lease_until: null } });
        break;
      }
    }
  } catch (e) {
    await rest('toolbox_calendar_state?id=eq.1', {
      method: 'PATCH',
      body: { lease_until: null, last_run_at: nowIso(), last_result: { reason, error: String(e.message).slice(0, 500) } },
    }).catch(() => {});
    throw e;
  }
  await rest('toolbox_calendar_state?id=eq.1', { method: 'PATCH', body: { last_run_at: nowIso(), last_result: result } });
  return result;
}

// ---------- Google push channels ----------

/** Opens a push channel for any calendar without one or whose channel expires soon. */
export async function ensureWatches() {
  const calendars = await enabledCalendars();
  await resolveAccounts(calendars);
  const renewed = [];
  for (const c of calendars) {
    const expires = c.channel_expires_at ? Date.parse(c.channel_expires_at) : 0;
    if (c.channel_id && expires - Date.now() > RENEW_BEFORE_MS) continue;
    const id = randomUUID();
    const token = randomBytes(24).toString('base64url');
    const data = await execute('GOOGLECALENDAR_EVENTS_WATCH', accountOf(c), {
      calendarId: 'primary',
      id,
      type: 'web_hook',
      address: `${PUBLIC_URL}/api/calendar/notify`,
      token,
      params: { ttl: String(CHANNEL_TTL_SECONDS) },
    });
    const old = { id: c.channel_id, resourceId: c.channel_resource_id };
    const expiresAt = Number(data?.expiration) ? new Date(Number(data.expiration)).toISOString() : null;
    await rest(`toolbox_calendars?id=eq.${q(c.id)}`, {
      method: 'PATCH',
      body: {
        channel_id: id,
        channel_resource_id: data?.resourceId ?? null,
        channel_token_hash: sha256(token),
        channel_expires_at: expiresAt,
      },
    });
    if (old.id && old.resourceId) {
      await execute('GOOGLECALENDAR_CHANNELS_STOP', accountOf(c), old).catch(() => {});
    }
    renewed.push({ calendar: c.id, expires_at: expiresAt });
  }
  return renewed;
}

/**
 * Google's change notice. It carries no event data, only which channel fired, so
 * all it does (after checking the channel's secret token) is trigger a sync.
 */
export async function handleNotification(headers) {
  const channelId = String(headers['x-goog-channel-id'] || '');
  const token = String(headers['x-goog-channel-token'] || '');
  const state = String(headers['x-goog-resource-state'] || '');
  if (!channelId) throw new HttpError(400, 'not a calendar notification');
  const [c] = await rest(`toolbox_calendars?channel_id=eq.${q(channelId)}&select=id,channel_token_hash`);
  // An old or unknown channel: answer OK so Google doesn't retry, and do nothing.
  if (!c || !sameSecret(sha256(token), c.channel_token_hash)) return { ignored: true };
  if (state === 'sync') return { ok: true }; // sent once when a channel opens
  return runSync(`change on ${c.id}`);
}

export async function calendarStatus() {
  const [calendars, [state]] = await Promise.all([
    rest('toolbox_calendars?select=id,label,priority,enabled,channel_expires_at,last_synced_at,last_error&order=priority'),
    rest('toolbox_calendar_state?id=eq.1&select=last_run_at,last_result'),
  ]);
  return { calendars, last_run_at: state?.last_run_at ?? null, last_result: state?.last_result ?? null };
}

/** Everything the daily run and a manual sync do: keep the watches alive, then sync. */
export async function fullSync(reason) {
  let watchError = null;
  let renewed = [];
  try {
    renewed = await ensureWatches();
  } catch (e) {
    watchError = e.message; // a sync still helps even if a watch couldn't be renewed
  }
  const result = await runSync(reason);
  return { ...result, watches_renewed: renewed, ...(watchError ? { watch_error: watchError } : {}) };
}
