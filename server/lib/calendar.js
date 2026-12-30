import { createHash } from 'node:crypto';

// Pure rules for turning calendar events into alarms. No I/O here, so it's all testable.

export const LEAD_MINUTES = 10;
export const BACK_TO_BACK_LEAD_MINUTES = 1; // when the usual alarm would ring mid-meeting
export const NORMAL_VOLUME = 80; // the app's default
export const QUIET_VOLUME = 25; // a 1-minute alarm rings while another meeting is on
export const volumeFor = (leadMinutes) => (leadMinutes === BACK_TO_BACK_LEAD_MINUTES ? QUIET_VOLUME : NORMAL_VOLUME);
export const SNOOZE_MINUTES = 9;
export const WINDOW_DAYS = 30;
const TITLE_MAX = 60;
const MIN = 60_000;
const DAY = 86_400_000;

/**
 * Same meeting, same key, whichever calendar it came from. Recurring instances use
 * their original start, so an instance that gets moved keeps its key (and its alarm).
 */
export function eventKey(ev) {
  const original = ev.originalStartTime?.dateTime ?? ev.start?.dateTime;
  return `${ev.iCalUID || ev.id}|${new Date(original).toISOString()}`;
}

// Links that open a call or live session. A link of any other kind (a map, a shop, an
// article) doesn't make an event a meeting.
const MEETING_LINK = new RegExp(
  [
    String.raw`\bzoom(?:gov)?\.(?:us|com)/(?:j|w|s|my|wc|webinar|meeting)/`,
    String.raw`\bmeet\.google\.com/[a-z]`,
    String.raw`\bteams\.(?:microsoft|live)\.com/(?:l/meetup-join|meet)/`,
    String.raw`\bwebex\.com/(?:meet|join|[^\s"<>]*(?:/j\.php|meeting|webappng))`,
    String.raw`\bskool\.com/live/`,
    String.raw`\bwhereby\.com/[a-z0-9]`,
    String.raw`\b(?:meet\.goto|gotomeet|gotomeeting|gotowebinar)\.com/`,
    String.raw`\b(?:streamyard|riverside)\.(?:com|fm)/`,
    String.raw`\bmeet\.jit\.si/`,
  ].join('|'),
  'i',
);

/** Whether an event has a video call attached, or a meeting link in its location or notes. */
export function hasMeetingLink(ev) {
  if (ev.hangoutLink || ev.conferenceData?.entryPoints?.some((p) => p.entryPointType === 'video')) return true;
  // Links pasted by some "add to calendar" buttons arrive percent-encoded.
  const text = `${ev.location || ''}\n${ev.description || ''}`.replace(/%3A/gi, ':').replace(/%2F/gi, '/');
  return MEETING_LINK.test(text);
}

/**
 * A timed event that the owner hasn't declined and that has a meeting link or at least
 * one other person. The link is enough on its own: the owner adds calls and webinars to
 * the calendar without guests. Without a link, it needs someone else.
 * Someone else organizing it counts (booking links like Calendly, and invites with a
 * hidden guest list, list only the owner as a guest). The owner's own synced accounts
 * don't count as other people.
 */
export function qualifies(ev, ownEmails) {
  if (!ev || ev.status === 'cancelled') return false;
  if (!ev.start?.dateTime) return false; // all-day
  if (ev.eventType && ev.eventType !== 'default') return false; // working location, focus time, out of office
  const attendees = Array.isArray(ev.attendees) ? ev.attendees : [];
  if (attendees.some((a) => a.self && a.responseStatus === 'declined')) return false;
  if (hasMeetingLink(ev)) return true;
  const organizer = ev.organizer;
  if (organizer && !organizer.self && organizer.email && !ownEmails.has(String(organizer.email).toLowerCase())) return true;
  return attendees.some((a) => !a.self && !a.resource && !ownEmails.has(String(a.email || '').toLowerCase()));
}

export function alarmLabel(calendarLabel, summary) {
  let title = String(summary || '').replace(/\s+/g, ' ').trim() || 'Meeting';
  if (title.length > TITLE_MAX) title = `${title.slice(0, TITLE_MAX - 1).trimEnd()}…`;
  return `Cal (${calendarLabel}): ${title}`;
}

/**
 * Every meeting that gets an alarm, once each, with its start and end (ms). A meeting on
 * several calendars counts from the calendar with the lowest priority number. Includes
 * meetings from a day back, so earlier meetings today are seen too.
 */
export function meetingSpans(sources, now = Date.now()) {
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
      const end = Date.parse(ev.end?.dateTime);
      out.push({ key, calendar_id: calendar.id, start, end: Number.isNaN(end) ? start : end });
    }
  }
  return out;
}

/**
 * Minutes of warning for a meeting: the usual 10, or 1 if the 10-minute alarm would
 * ring while another meeting is still going (back to back, a short gap, or overlap).
 * Returns (key, startMs) -> minutes.
 */
export function leadPicker(spans) {
  return (key, start) => {
    const fire = start - LEAD_MINUTES * MIN;
    const busy = spans.some((s) => s.key !== key && s.start <= fire && s.end > fire);
    return busy ? BACK_TO_BACK_LEAD_MINUTES : LEAD_MINUTES;
  };
}

const usualLead = () => LEAD_MINUTES;

/** Stable alarm id per meeting, so a retried create can't make a second alarm. */
export function alarmIdFor(key) {
  const h = createHash('sha256').update(`toolbox-calendar:${key}`).digest('hex');
  const variant = ((parseInt(h[16], 16) & 0x3) | 0x8).toString(16);
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-5${h.slice(13, 16)}-${variant}${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

/**
 * sources: [{ calendar: { id, label, email, priority }, events: [...] }]
 * covered: occurrences a repeating series alarm already rings for.
 * mutedSeries: iCalUIDs of series the owner turned off for good.
 * leadOf: (key, startMs) -> minutes of warning (see leadPicker); 10 if not given.
 * Returns Map(event_key -> wanted one-time alarm). When a meeting is on several calendars,
 * the calendar with the lowest priority number names it.
 */
export function desiredAlarms(sources, now = Date.now(), { covered = new Set(), mutedSeries = new Set(), leadOf = usualLead } = {}) {
  const ownEmails = new Set(sources.map((s) => String(s.calendar.email).toLowerCase()));
  const ordered = [...sources].sort((a, b) => a.calendar.priority - b.calendar.priority);
  const out = new Map();
  for (const { calendar, events } of ordered) {
    for (const ev of events) {
      if (!qualifies(ev, ownEmails)) continue;
      const start = Date.parse(ev.start.dateTime);
      if (Number.isNaN(start)) continue;
      const key = eventKey(ev);
      const lead = leadOf(key, start);
      const fire = start - lead * MIN;
      if (fire <= now || start > now + WINDOW_DAYS * DAY) continue;
      if (out.has(key) || covered.has(key)) continue; // covered: a repeating alarm already rings for it
      if (mutedSeries.has(ev.iCalUID)) continue; // owner switched this meeting's repeating alarm off for good
      out.set(key, {
        event_key: key,
        calendar_id: calendar.id,
        label: alarmLabel(calendar.label, ev.summary),
        starts_at: new Date(start).toISOString(),
        fire_at: new Date(fire).toISOString(),
        volume: volumeFor(lead),
      });
    }
  }
  return out;
}

/**
 * Compares wanted alarms with what the sync made before (mappings).
 * - new meeting: create
 * - moved meeting: move the alarm (and switch it back on); if the owner had deleted
 *   it, a move brings it back, since it's effectively a new time
 * - same meeting, new alarm time (its warning changed from 10 minutes to 1 or back):
 *   retime the alarm, but leave it off or deleted if the owner did that
 * - volume the rule wants changed (quiet when back to back): set it; a volume the owner
 *   set by hand stays until the rule's choice changes
 * - renamed meeting: relabel
 * - deleted on the phone and not moved: leave it deleted
 * - gone (cancelled, declined, no other attendees or link, moved past the window): remove,
 *   but only while its alarm is still ahead, so a ringing or snoozed alarm is never pulled
 * - rang more than a day ago: forget (and delete the old one-time alarm)
 */
export function planChanges(desired, mappings, now = Date.now()) {
  const plan = { create: [], update: [], remove: [], forget: [] };
  const known = new Map(mappings.map((m) => [m.event_key, m]));
  for (const want of desired.values()) {
    const had = known.get(want.event_key);
    if (!had) {
      plan.create.push(want);
      continue;
    }
    const moved = Date.parse(had.starts_at) !== Date.parse(want.starts_at);
    const retimed = Date.parse(had.fire_at) !== Date.parse(want.fire_at);
    if (!had.alarm_id) {
      if (moved) plan.create.push(want);
      continue;
    }
    const revolumed = had.volume !== want.volume;
    if (moved || retimed || revolumed || had.label !== want.label || had.calendar_id !== want.calendar_id) {
      plan.update.push({ ...want, alarm_id: had.alarm_id, moved, retimed, revolumed });
    }
  }
  for (const had of mappings) {
    if (desired.has(had.event_key)) continue;
    const fire = Date.parse(had.fire_at);
    if (fire > now) plan.remove.push(had);
    else if (fire < now - DAY) plan.forget.push(had);
  }
  return plan;
}
