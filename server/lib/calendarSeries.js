import { LEAD_MINUTES, WINDOW_DAYS, alarmLabel, eventKey, qualifies, volumeFor } from './calendar.js';

// Pure rules for turning a recurring meeting into one repeating alarm. No I/O.
//
// The app's repeating alarms are "these weekdays at this phone-local time", plus dates
// to skip. So a series qualifies only if its rule is plain weekly or daily (every week,
// not every other week), it starts within the window, and it doesn't end inside it.
// Days before a series starts are skip dates, so a meeting booked today for next week
// gets its repeating alarm today. Everything else stays as one-time alarms.

const MIN = 60_000;
const DAY = 86_400_000;
const WEEKDAYS = { MO: 1, TU: 2, WE: 3, TH: 4, FR: 5, SA: 6, SU: 7 };
const SHORT_DAYS = { Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6, Sun: 7 };

// ---------- time zones (Intl only, no libraries) ----------

const formatters = new Map();
function formatter(tz) {
  let f = formatters.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', {
      timeZone: tz, hourCycle: 'h23', weekday: 'short',
      year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
    });
    formatters.set(tz, f);
  }
  return f;
}

/** Wall-clock parts of an instant in a time zone. */
export function partsIn(tz, ms) {
  const p = Object.fromEntries(formatter(tz).formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
  return {
    date: `${p.year}-${p.month}-${p.day}`,
    time: `${p.hour}:${p.minute}`,
    seconds: p.second,
    weekday: SHORT_DAYS[p.weekday],
  };
}

function offsetAt(tz, ms) {
  const p = partsIn(tz, ms);
  const [y, m, d] = p.date.split('-').map(Number);
  const [h, mi] = p.time.split(':').map(Number);
  return Date.UTC(y, m - 1, d, h, mi, Number(p.seconds)) - Math.floor(ms / 1000) * 1000;
}

/** The instant a wall-clock date and time happen in a time zone. */
export function zonedToUtc(date, time, tz) {
  const [y, m, d] = date.split('-').map(Number);
  const [h, mi, s = 0] = time.split(':').map(Number);
  const wall = Date.UTC(y, m - 1, d, h, mi, s);
  let t = wall;
  for (let i = 0; i < 3; i++) t = wall - offsetAt(tz, t);
  return t;
}

/** The value seen most often; ties go to the one that sorts first. */
export function mostCommon(values) {
  const counts = new Map();
  for (const v of values) counts.set(v, (counts.get(v) ?? 0) + 1);
  return [...counts].sort((a, b) => b[1] - a[1] || String(a[0]).localeCompare(String(b[0])))[0]?.[0];
}

const usualLead = () => LEAD_MINUTES;

export function addDays(date, n) {
  const [y, m, d] = date.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
}

export function weekdayOf(date) {
  const [y, m, d] = date.split('-').map(Number);
  return ((new Date(Date.UTC(y, m - 1, d)).getUTCDay() + 6) % 7) + 1;
}

// ---------- recurrence rules ----------

/**
 * A rule the app can repeat, or null. Returns { days: Set|null, until: ms|null }, where
 * days are weekdays in the event's own time zone (null = the start date's weekday).
 */
export function weeklyRule(recurrence) {
  if (!Array.isArray(recurrence)) return null;
  if (recurrence.some((l) => /^RDATE/i.test(l))) return null; // extra one-off dates
  const rules = recurrence.filter((l) => /^RRULE:/i.test(l));
  if (rules.length !== 1) return null;
  const p = {};
  for (const kv of rules[0].slice(6).split(';')) {
    const [k, v] = kv.split('=');
    p[k.toUpperCase()] = (v || '').toUpperCase();
  }
  const allowed = new Set(['FREQ', 'INTERVAL', 'BYDAY', 'UNTIL', 'WKST']);
  if (Object.keys(p).some((k) => !allowed.has(k))) return null; // COUNT, BYMONTHDAY, BYSETPOS, ...
  if (p.INTERVAL && p.INTERVAL !== '1') return null; // every other week etc.
  if (p.FREQ !== 'WEEKLY' && p.FREQ !== 'DAILY') return null;

  let days = null;
  if (p.BYDAY) {
    const tokens = p.BYDAY.split(',');
    if (!tokens.every((t) => t in WEEKDAYS)) return null; // "1MO", "-1FR": monthly-style
    days = new Set(tokens.map((t) => WEEKDAYS[t]));
  } else if (p.FREQ === 'DAILY') {
    days = new Set([1, 2, 3, 4, 5, 6, 7]);
  }

  let until = null;
  if (p.UNTIL) {
    const m = /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})Z?)?$/.exec(p.UNTIL);
    if (!m) return null;
    until = Date.UTC(+m[1], +m[2] - 1, +m[3], +(m[4] ?? 23), +(m[5] ?? 59), +(m[6] ?? 59));
  }
  return { days, until };
}

// ---------- one series ----------

/**
 * Plans one repeating alarm for a recurring meeting, or returns null if the series
 * can't be one (it stays as one-time alarms).
 *
 * instances: this series' occurrences in the window as Google lists them (cancelled
 * ones are simply absent). Each expected occurrence is then:
 *  - there, unchanged, and a meeting that qualifies: covered by the repeating alarm
 *  - missing (cancelled, or before the series starts), declined, or no longer a
 *    meeting (no other people and no meeting link): a calendar skip date
 *  - moved: a calendar skip date (the moved occurrence gets its own one-time alarm)
 *  - ringing at a different time than usual (see leadOf): a calendar skip date, and
 *    a one-time alarm at its own time
 * leadOf: (key, startMs) -> minutes of warning; 10 if not given.
 */
export function planSeries({ calendar, master, instances, ownEmails, phoneTz, now, leadOf = usualLead }) {
  if (!master?.start?.dateTime || master.status === 'cancelled') return null;
  const rule = weeklyRule(master.recurrence);
  if (!rule) return null;
  const windowEnd = now + WINDOW_DAYS * DAY;
  const dtstart = Date.parse(master.start.dateTime);
  if (Number.isNaN(dtstart) || dtstart > windowEnd) return null; // starts later: picked up once it's in the window
  if (rule.until != null && rule.until < windowEnd) return null; // ends soon: per occurrence

  const eventTz = master.start.timeZone || phoneTz;
  const start = partsIn(eventTz, dtstart);
  const startTime = `${start.time}:${start.seconds}`;
  const days = rule.days ?? new Set([start.weekday]);

  // Every day the repeating alarm would ring in the window, from the series' own clock.
  // Days before the series starts have no instance, so they become skip dates below.
  const uid = master.iCalUID || master.id;
  const expected = [];
  const first = partsIn(eventTz, now).date;
  for (let date = addDays(first, -1); ; date = addDays(date, 1)) {
    const occ = zonedToUtc(date, startTime, eventTz);
    if (occ > windowEnd + DAY) break;
    if (!days.has(weekdayOf(date)) || occ > windowEnd) continue;
    const key = `${uid}|${new Date(occ).toISOString()}`;
    const lead = leadOf(key, occ);
    const fire = occ - lead * MIN;
    if (fire <= now) continue;
    expected.push({ key, occ, lead, local: partsIn(phoneTz, fire), meetingTime: partsIn(phoneTz, occ).time });
  }
  if (!expected.length) return null;

  // The meeting must sit at one phone-local time. If a DST change makes it differ across
  // the window (event zone vs phone zone), ring per occurrence until it settles.
  if (new Set(expected.map((e) => e.meetingTime)).size !== 1) return null;

  const byKey = new Map(instances.map((ev) => [eventKey(ev), ev]));
  const ringing = [];
  const skips = new Set();
  let titleFrom = null;
  for (const e of expected) {
    const inst = byKey.get(e.key);
    const moved = inst && Date.parse(inst.start?.dateTime) !== e.occ;
    if (!inst || moved || !qualifies(inst, ownEmails)) {
      skips.add(e.local.date);
      continue;
    }
    ringing.push(e);
    titleFrom ??= inst;
  }
  if (!ringing.length) return null; // nothing would ring; moved ones still get one-time alarms

  // The warning can differ by day (1 minute when it runs straight on from another
  // meeting). The most common alarm time repeats; other days are skipped on it and
  // get one-time alarms at their own time.
  const time = mostCommon(ringing.map((e) => e.local.time));
  const covered = [];
  for (const e of ringing) {
    if (e.local.time === time) covered.push(e.key);
    else skips.add(e.local.date);
  }

  return {
    series_key: uid,
    calendar_id: calendar.id,
    label: alarmLabel(calendar.label, titleFrom.summary),
    time_of_day: time,
    days: [...new Set(expected.map((e) => e.local.weekday))].sort((a, b) => a - b),
    calendar_skip_dates: [...skips].sort(),
    volume: volumeFor(ringing.find((e) => e.local.time === time).lead),
    covered,
  };
}

/**
 * All series across calendars. A meeting on several calendars is planned once, from
 * the calendar with the lowest priority number.
 * sources: [{ calendar, events, masters: Map(id -> master) }]
 */
export function planAllSeries(sources, phoneTz, now = Date.now(), leadOf = usualLead) {
  const ownEmails = new Set(sources.map((s) => String(s.calendar.email).toLowerCase()));
  const ordered = [...sources].sort((a, b) => a.calendar.priority - b.calendar.priority);
  const series = new Map();
  const covered = new Set();
  for (const { calendar, events, masters } of ordered) {
    const groups = new Map();
    for (const ev of events) {
      if (!ev.recurringEventId) continue;
      if (!groups.has(ev.recurringEventId)) groups.set(ev.recurringEventId, []);
      groups.get(ev.recurringEventId).push(ev);
    }
    for (const [masterId, instances] of groups) {
      const master = masters.get(masterId);
      const uid = master?.iCalUID || masterId;
      if (series.has(uid)) continue;
      const plan = planSeries({ calendar, master, instances, ownEmails, phoneTz, now, leadOf });
      if (!plan) continue;
      series.set(uid, plan);
      plan.covered.forEach((k) => covered.add(k));
    }
  }
  return { series, covered };
}

const sameList = (a = [], b = []) => a.length === b.length && a.every((x, i) => String(x) === String(b[i]));

/**
 * Compares wanted series with what the sync made before.
 * mappings: toolbox_calendar_series rows; enabledById: Map(alarm id -> enabled).
 * - new series: create
 * - changed time, days, title or skips: update (never touches on/off)
 * - volume the rule wants changed: set it (revolumed); a hand-set volume otherwise stays
 * - owner deleted or switched off the alarm: muted; leave it, and remember it
 * - series gone (ended, cancelled, no longer weekly): remove; muted ones keep their memory
 */
export function planSeriesChanges(wanted, mappings, enabledById) {
  const plan = { create: [], update: [], remove: [], muted: new Set() };
  const known = new Map(mappings.map((m) => [m.series_key, m]));
  const isMuted = (m) => !m.alarm_id || enabledById.get(m.alarm_id) === false;
  for (const m of mappings) if (isMuted(m)) plan.muted.add(m.series_key);

  for (const want of wanted.values()) {
    const had = known.get(want.series_key);
    if (!had) {
      plan.create.push(want);
      continue;
    }
    if (!had.alarm_id) continue;
    const changed =
      had.label !== want.label ||
      had.time_of_day !== want.time_of_day ||
      !sameList(had.days, want.days) ||
      !sameList(had.calendar_skip_dates, want.calendar_skip_dates) ||
      had.calendar_id !== want.calendar_id;
    const revolumed = had.volume !== want.volume;
    if (changed || revolumed) plan.update.push({ ...want, alarm_id: had.alarm_id, revolumed });
  }
  for (const had of mappings) {
    if (wanted.has(had.series_key)) continue;
    plan.remove.push({ ...had, keepMemory: isMuted(had) });
  }
  return plan;
}

/** Phone versions "1.0.N" from this one on understand skip dates. */
export const SERIES_MIN_APP_BUILD = 4;
export function appSupportsSeries(appVersion) {
  const m = /^\d+\.\d+\.(\d+)$/.exec(String(appVersion || ''));
  return Boolean(m && Number(m[1]) >= SERIES_MIN_APP_BUILD);
}
