import { HttpError } from './http.js';

const DAY_NAMES = { mon: 1, tue: 2, wed: 3, thu: 4, fri: 5, sat: 6, sun: 7 };
const DAY_SETS = {
  daily: [1, 2, 3, 4, 5, 6, 7],
  'every day': [1, 2, 3, 4, 5, 6, 7],
  everyday: [1, 2, 3, 4, 5, 6, 7],
  weekdays: [1, 2, 3, 4, 5],
  weekends: [6, 7],
};
const EDITABLE = ['label', 'fire_at', 'time', 'days', 'enabled', 'sound_id', 'volume', 'ramp_seconds', 'vibrate', 'snooze_minutes', 'skip_dates'];

const bad = (msg) => new HttpError(400, msg);

/** "7:30", "07:30", "7:30 pm" -> "07:30" / "19:30". */
export function parseTime(value) {
  const m = /^\s*(\d{1,2}):(\d{2})\s*(am|pm)?\s*$/i.exec(String(value));
  if (!m) throw bad('time must look like "07:30" or "7:30 pm"');
  let h = Number(m[1]);
  const min = Number(m[2]);
  const ampm = m[3]?.toLowerCase();
  if (ampm) {
    if (h < 1 || h > 12) throw bad('with am/pm, the hour must be 1 to 12');
    h = (h % 12) + (ampm === 'pm' ? 12 : 0);
  }
  if (h > 23 || min > 59) throw bad('time is out of range');
  return `${String(h).padStart(2, '0')}:${String(min).padStart(2, '0')}`;
}

/** [1,3,5], ["mon","wed"], "weekdays", "daily" -> sorted ISO weekday numbers. */
export function parseDays(value) {
  if (typeof value === 'string') {
    const set = DAY_SETS[value.trim().toLowerCase()];
    if (set) return set;
    value = value.split(',');
  }
  if (!Array.isArray(value) || value.length === 0) throw bad('days must be a non-empty list, or "daily", "weekdays" or "weekends"');
  const out = new Set();
  for (const d of value) {
    if (typeof d === 'number' && Number.isInteger(d) && d >= 1 && d <= 7) out.add(d);
    else {
      const n = DAY_NAMES[String(d).trim().toLowerCase().slice(0, 3)];
      if (!n) throw bad(`unknown day "${d}". Use 1-7 (1 = Monday) or mon..sun`);
      out.add(n);
    }
  }
  return [...out].sort((a, b) => a - b);
}

/** Requires an explicit offset so "10:00" can never be silently read as UTC. */
export function parseInstant(value) {
  const s = String(value).trim();
  if (!/(?:[zZ]|[+-]\d{2}:?\d{2})$/.test(s)) {
    throw bad('fire_at needs a timezone offset, e.g. "2026-12-01T09:50:00-05:00" or "...Z"');
  }
  const t = Date.parse(s);
  if (Number.isNaN(t)) throw bad(`fire_at "${s}" is not a valid date-time`);
  return new Date(t).toISOString();
}

/** ["2026-12-09", ...]: phone-local dates a repeating alarm doesn't ring. */
export function parseSkipDates(value) {
  if (value == null) return [];
  if (!Array.isArray(value) || value.length > 366) throw bad('skip_dates must be a list of up to 366 dates like "2026-12-09"');
  const out = new Set();
  for (const d of value) {
    const s = String(d);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(s) || Number.isNaN(Date.parse(`${s}T00:00:00Z`))) {
      throw bad(`skip date "${s}" must look like "2026-12-09"`);
    }
    out.add(s);
  }
  return [...out].sort();
}

function intIn(name, v, lo, hi) {
  const n = Number(v);
  if (!Number.isInteger(n) || n < lo || n > hi) throw bad(`${name} must be a whole number from ${lo} to ${hi}`);
  return n;
}

function bool(name, v) {
  if (typeof v !== 'boolean') throw bad(`${name} must be true or false`);
  return v;
}

/**
 * Builds the database row for a create (existing = null) or an update (existing =
 * current row). Exactly one of fire_at (one-time) or time + days (repeating) wins.
 */
export function toRow(input, existing, source) {
  if (!input || typeof input !== 'object') throw bad('body must be a JSON object');
  const unknown = Object.keys(input).filter((k) => !EDITABLE.includes(k));
  if (unknown.length) throw bad(`unknown field(s): ${unknown.join(', ')}. Allowed: ${EDITABLE.join(', ')}`);

  const row = {};
  if ('label' in input) row.label = String(input.label ?? '').slice(0, 120);
  if ('enabled' in input) row.enabled = bool('enabled', input.enabled);
  if ('vibrate' in input) row.vibrate = bool('vibrate', input.vibrate);
  if ('volume' in input) row.volume = intIn('volume', input.volume, 0, 100);
  if ('ramp_seconds' in input) row.ramp_seconds = intIn('ramp_seconds', input.ramp_seconds, 0, 600);
  if ('snooze_minutes' in input) row.snooze_minutes = intIn('snooze_minutes', input.snooze_minutes, 1, 60);
  if ('sound_id' in input) row.sound_id = input.sound_id || null;
  if ('skip_dates' in input) row.skip_dates = parseSkipDates(input.skip_dates);

  const wantsOnce = input.fire_at != null;
  const wantsRepeat = input.time != null || input.days != null;
  if (wantsOnce && wantsRepeat) throw bad('send either fire_at (one-time) or time + days (repeating), not both');

  if (wantsOnce) {
    row.kind = 'once';
    row.fire_at = parseInstant(input.fire_at);
    row.time_of_day = null;
    row.days = [];
  } else if (wantsRepeat) {
    const time = input.time ?? existing?.time_of_day;
    const days = input.days ?? (existing?.kind === 'repeat' ? existing.days : null);
    if (time == null || days == null) throw bad('a repeating alarm needs both time and days');
    row.kind = 'repeat';
    row.time_of_day = parseTime(time);
    row.days = parseDays(days);
    row.fire_at = null;
  } else if (!existing) {
    throw bad('send fire_at for a one-time alarm, or time + days for a repeating one');
  }

  // A one-time alarm in the past would never ring; refuse it unless it's being turned off.
  const kind = row.kind ?? existing?.kind;
  const fireAt = row.fire_at ?? existing?.fire_at;
  const enabled = row.enabled ?? existing?.enabled ?? true;
  if (kind === 'once' && enabled && Date.parse(fireAt) < Date.now() - 60_000 && (wantsOnce || row.enabled === true)) {
    throw bad(`fire_at ${fireAt} is in the past`);
  }

  if (!existing) row.source = source;
  return row;
}

/** API shape of an alarm. fire_at_phone_local helps an agent double-check the time. */
export function present(row, phoneTz) {
  const out = {
    id: row.id,
    label: row.label,
    kind: row.kind,
    fire_at: row.fire_at,
    time: row.time_of_day,
    days: row.kind === 'repeat' ? row.days : null,
    enabled: row.enabled,
    sound_id: row.sound_id,
    volume: row.volume,
    ramp_seconds: row.ramp_seconds,
    vibrate: row.vibrate,
    snooze_minutes: row.snooze_minutes,
    // Repeating alarms only: dates it doesn't ring. skip_dates are the owner's;
    // calendar_skip_dates come from the calendar sync (cancelled or moved meetings).
    skip_dates: row.kind === 'repeat' ? (row.skip_dates ?? []) : [],
    calendar_skip_dates: row.kind === 'repeat' ? (row.calendar_skip_dates ?? []) : [],
    source: row.source,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
  if (row.fire_at && phoneTz) {
    try {
      out.fire_at_phone_local = new Intl.DateTimeFormat('en-US', {
        timeZone: phoneTz, weekday: 'short', year: 'numeric', month: 'short', day: 'numeric',
        hour: 'numeric', minute: '2-digit', timeZoneName: 'short',
      }).format(new Date(row.fire_at));
    } catch {
      // unknown timezone name; leave it out
    }
  }
  return out;
}
