import { WINDOW_DAYS, eventKey, qualifies } from './calendar.js';
import { addDays, partsIn, weekdayOf, zonedToUtc } from './calendarSeries.js';

// Pure rules for the wake-up alarm. No I/O.
//
// On a day whose first meeting starts before 7:00 phone time, a wake-up alarm rings
// 30 minutes before that meeting. "Meeting" means one that would get a meeting alarm
// (same attendee rules), going by the calendar alone: skipping or switching off a
// meeting alarm on the phone doesn't move the wake-up.
//
// With an app that understands skip dates, the most common wake-up time becomes one
// repeating alarm (weekdays it falls on at least twice in the window), with skip dates
// for the days that don't need it. Every other wake-up is a one-time alarm.

export const WAKE_CUTOFF = '07:00';
export const WAKE_LEAD_MINUTES = 30;
export const WAKE_SERIES_KEY = 'wake';
const MIN = 60_000;
const DAY = 86_400_000;
const iso = (ms) => new Date(ms).toISOString();

function clock(time) {
  const [h, m] = time.split(':').map(Number);
  return `${h % 12 || 12}:${String(m).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`;
}
export const wakeLabel = (meetingTime) => `Wake up: first meeting at ${clock(meetingTime)}`;

/**
 * Every meeting that gets a meeting alarm, once each (a meeting on several calendars is
 * counted from the calendar with the lowest priority number). Includes meetings earlier
 * today that already started, so a day's "first meeting" really is the first.
 */
export function meetingStarts(sources, now = Date.now()) {
  const ownEmails = new Set(sources.map((s) => String(s.calendar.email).toLowerCase()));
  const ordered = [...sources].sort((a, b) => a.calendar.priority - b.calendar.priority);
  const seen = new Set();
  const out = [];
  for (const { calendar, events } of ordered) {
    for (const ev of events) {
      if (!qualifies(ev, ownEmails)) continue;
      const start = Date.parse(ev.start.dateTime);
      if (Number.isNaN(start) || start < now - DAY || start > now + WINDOW_DAYS * DAY) continue;
      const key = eventKey(ev);
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({ calendar_id: calendar.id, start });
    }
  }
  return out;
}

/** The wake-ups still ahead: one per day whose first meeting starts before 7:00. */
export function wakeTimes(meetings, phoneTz, now = Date.now()) {
  const first = new Map(); // meeting's local date -> earliest meeting
  for (const m of meetings) {
    const date = partsIn(phoneTz, m.start).date;
    const had = first.get(date);
    if (!had || m.start < had.start) first.set(date, m);
  }
  const out = [];
  for (const [meetingDate, m] of first) {
    const meetingTime = partsIn(phoneTz, m.start).time;
    if (meetingTime >= WAKE_CUTOFF) continue;
    const fire = m.start - WAKE_LEAD_MINUTES * MIN;
    if (fire <= now) continue;
    const local = partsIn(phoneTz, fire);
    out.push({
      meetingDate,
      meetingTime,
      calendar_id: m.calendar_id,
      starts_at: iso(m.start),
      fire_at: iso(fire),
      date: local.date,
      time: local.time,
      weekday: local.weekday,
    });
  }
  return out.sort((a, b) => a.fire_at.localeCompare(b.fire_at));
}

const mostCommon = (values) => {
  const counts = new Map();
  for (const v of values) counts.set(v, (counts.get(v) ?? 0) + 1);
  // Ties go to the earliest (times and ids sort as text).
  return [...counts].sort((a, b) => b[1] - a[1] || String(a[0]).localeCompare(String(b[0])))[0]?.[0];
};

/**
 * Splits wake-ups into at most one repeating alarm and one-time alarms.
 * Returns { series: wanted series (same shape as planSeries) or null,
 *           once: Map(event_key -> wanted one-time alarm, same shape as desiredAlarms) }.
 */
export function planWake(entries, phoneTz, now = Date.now(), { repeating = true } = {}) {
  let series = null;
  let rest = entries;
  if (repeating && entries.length) {
    const time = mostCommon(entries.map((e) => e.time));
    const perDay = new Map();
    for (const e of entries) if (e.time === time) perDay.set(e.weekday, (perDay.get(e.weekday) ?? 0) + 1);
    const days = [...perDay].filter(([, n]) => n >= 2).map(([d]) => d).sort((a, b) => a - b);
    if (days.length) {
      const inSeries = (e) => e.time === time && days.includes(e.weekday);
      const hits = entries.filter(inSeries);
      const hitDates = new Set(hits.map((e) => e.date));
      // Skip every day the alarm would ring in the window without a wake-up to do.
      const end = now + WINDOW_DAYS * DAY - WAKE_LEAD_MINUTES * MIN;
      const skips = [];
      for (let d = partsIn(phoneTz, now).date; ; d = addDays(d, 1)) {
        const t = zonedToUtc(d, time, phoneTz);
        if (t > end) break;
        if (t <= now || !days.includes(weekdayOf(d))) continue;
        if (!hitDates.has(d)) skips.push(d);
      }
      series = {
        series_key: WAKE_SERIES_KEY,
        calendar_id: mostCommon(hits.map((e) => e.calendar_id)),
        label: wakeLabel(hits[0].meetingTime),
        time_of_day: time,
        days,
        calendar_skip_dates: skips,
        covered: [],
      };
      rest = entries.filter((e) => !inSeries(e));
    }
  }
  const once = new Map();
  for (const e of rest) {
    const key = `wake|${e.meetingDate}`;
    once.set(key, {
      event_key: key,
      calendar_id: e.calendar_id,
      label: wakeLabel(e.meetingTime),
      starts_at: e.starts_at,
      fire_at: e.fire_at,
    });
  }
  return { series, once };
}
