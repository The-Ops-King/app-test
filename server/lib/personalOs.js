import { addDays, partsIn, zonedToUtc } from './calendarSeries.js';
import { qualifies } from './calendar.js';

/**
 * Sends each day's meeting and deep-work hours to the Personal OS app after a calendar
 * sync. Optional: does nothing unless PERSONAL_OS_URL and PERSONAL_OS_CALENDAR_SECRET
 * are set, and a failure here never fails the alarm sync.
 */

// Only today onward: the event list starts 24 hours back, so an earlier day would be undercounted and overwrite good totals.
const DAY_BEFORE = 0;
const DAYS_AHEAD = 7;
// It writes each day to the notes app one call at a time, so eight days can take several seconds. The function has 60.
const TIMEOUT_MS = 25_000;
const DEEP_WORK = /\b(deep work|focus(ed)? (time|block|work))\b/i;

/** Merges overlapping [start, end) spans, so double-booked time counts once. */
function union(spans) {
  const sorted = spans.filter((s) => s.end > s.start).sort((a, b) => a.start - b.start);
  const out = [];
  for (const s of sorted) {
    const last = out[out.length - 1];
    if (last && s.start <= last.end) last.end = Math.max(last.end, s.end);
    else out.push({ start: s.start, end: s.end });
  }
  return out;
}

function hoursWithin(spans, from, to) {
  let ms = 0;
  for (const s of spans) ms += Math.max(0, Math.min(s.end, to) - Math.max(s.start, from));
  return Math.round((ms / 3_600_000) * 100) / 100;
}

/**
 * Deep work: Google Calendar "Focus time" events, or timed blocks named like
 * "Deep work" or "Focus block", that the owner hasn't declined. One copy per event
 * even if it is on several calendars. An event that counts as a meeting (other people
 * or a call link) stays a meeting, even if its name says deep work.
 */
export function deepWorkSpans(sources) {
  const ownEmails = new Set(sources.map((s) => String(s.calendar?.email || '').toLowerCase()).filter(Boolean));
  const seen = new Set();
  const out = [];
  for (const { events } of sources) {
    for (const ev of events) {
      if (!ev || ev.status === 'cancelled' || !ev.start?.dateTime || !ev.end?.dateTime) continue;
      if (ev.attendees?.some((a) => a.self && a.responseStatus === 'declined')) continue;
      if (ev.eventType !== 'focusTime' && !DEEP_WORK.test(String(ev.summary || ''))) continue;
      if (qualifies(ev, ownEmails)) continue;
      const key = ev.iCalUID ? `${ev.iCalUID}|${ev.originalStartTime?.dateTime ?? ev.start.dateTime}` : ev.id;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({ start: Date.parse(ev.start.dateTime), end: Date.parse(ev.end.dateTime) });
    }
  }
  return out;
}

/**
 * Whole-day totals in the phone's time zone, from today through a week ahead.
 * `meetings` are the spans the alarms ring for (calendar.js meetingSpans).
 */
export function dayTotals(meetings, deep, tz, now = Date.now()) {
  const m = union(meetings);
  const d = union(deep);
  const today = partsIn(tz, now).date;
  const days = [];
  for (let i = -DAY_BEFORE; i <= DAYS_AHEAD; i++) {
    const date = addDays(today, i);
    const from = zonedToUtc(date, '00:00', tz);
    const to = zonedToUtc(addDays(date, 1), '00:00', tz);
    days.push({ date, meetingHours: hoursWithin(m, from, to), deepWorkHours: hoursWithin(d, from, to) });
  }
  return days;
}

/**
 * Posts the totals. Returns a short status for the sync result; never throws.
 * `days` is the list, or a function that makes it (so an error while counting is caught here too).
 */
export async function sendDayTotals(days, { url = process.env.PERSONAL_OS_URL, secret = process.env.PERSONAL_OS_CALENDAR_SECRET, fetchImpl = fetch } = {}) {
  if (!url || !secret) return 'off';
  try {
    if (typeof days === 'function') days = days();
    const res = await fetchImpl(`${url.replace(/\/+$/, '')}/api/ingest/calendar`, {
      method: 'POST',
      headers: { authorization: `Bearer ${secret}`, 'content-type': 'application/json' },
      body: JSON.stringify({ days }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!res.ok) return `failed: HTTP ${res.status}`;
    return `sent ${days.length} day${days.length === 1 ? '' : 's'}`;
  } catch (e) {
    return `failed: ${String(e?.message || e).slice(0, 120)}`;
  }
}
