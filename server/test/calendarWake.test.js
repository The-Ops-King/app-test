import { test } from 'node:test';
import assert from 'node:assert/strict';
import { meetingSpans } from '../lib/calendar.js';
import { planWake, wakeLabel, wakeTimes } from '../lib/calendarWake.js';

const PHX = 'America/Phoenix';
const NOW = Date.parse('2026-12-07T12:00:00-07:00'); // Monday noon, Arizona
const ONYA = { id: 'onya', label: 'Onya', email: 'me@onya.test', priority: 10 };
const TYLER = { id: 'tyler', label: 'Tyler', email: 'me@tyler.test', priority: 20 };
const people = (self) => [{ email: self, self: true, responseStatus: 'accepted' }, { email: 'client@example.com' }];

let n = 0;
const ev = (local, over = {}) => {
  const start = new Date(`${local}-07:00`).toISOString();
  return {
    id: `e${++n}`, iCalUID: `e${n}@google.com`, status: 'confirmed', eventType: 'default', summary: 'Meeting',
    start: { dateTime: start }, attendees: people('me@onya.test'), ...over,
  };
};
const at = (local) => ({ calendar_id: 'onya', start: Date.parse(`${local}-07:00`) });

test('label reads like a clock', () => {
  assert.equal(wakeLabel('06:45'), 'Wake up: first meeting at 6:45 AM');
});

test('a day whose first meeting starts before 7:00 gets a wake-up 30 minutes early', () => {
  const e = wakeTimes([at('2026-12-08T06:45'), at('2026-12-08T06:30'), at('2026-12-08T09:00')], PHX, NOW);
  assert.equal(e.length, 1);
  assert.equal(e[0].time, '06:00', 'goes by the first meeting, 6:30');
  assert.equal(e[0].meetingTime, '06:30');
});

test('first meeting at 7:00 or later, or a wake-up already past: none', () => {
  assert.equal(wakeTimes([at('2026-12-08T07:00')], PHX, NOW).length, 0);
  assert.equal(wakeTimes([at('2026-12-08T07:05')], PHX, NOW).length, 0, 'its meeting alarm is 6:55, but the meeting is after 7');
  // Earlier today's meeting counts as the first, even though it already happened.
  const morning = Date.parse('2026-12-08T06:20:00-07:00');
  assert.equal(wakeTimes([at('2026-12-08T06:05'), at('2026-12-08T06:55')], PHX, morning).length, 0);
});

test('meetingSpans follows the meeting rules and counts shared meetings once', () => {
  const shared = ev('2026-12-08T06:45');
  const sources = [
    { calendar: TYLER, events: [{ ...shared, attendees: people('me@tyler.test') }, ev('2026-12-09T06:00', { attendees: [people('me@tyler.test')[0]] })] },
    { calendar: ONYA, events: [shared, ev('2026-12-10T06:00', { attendees: [{ ...people('me@onya.test')[0], responseStatus: 'declined' }, { email: 'x@y.z' }] })] },
  ];
  const m = meetingSpans(sources, NOW);
  assert.equal(m.length, 1, 'alone, declined and duplicate meetings drop out');
  assert.equal(m[0].calendar_id, 'onya');
});

/** Wake-ups at 06:15 on every weekday from Dec 8 to Jan 6, except the given dates. */
function weekdayWakes(except = [], extra = []) {
  const meetings = [];
  for (let t = Date.parse('2026-12-08T00:00:00Z'); t <= Date.parse('2027-01-06T00:00:00Z'); t += 86_400_000) {
    const date = new Date(t).toISOString().slice(0, 10);
    const wd = new Date(t).getUTCDay();
    if (wd === 0 || wd === 6 || except.includes(date)) continue;
    meetings.push(at(`${date}T06:45`));
  }
  return wakeTimes([...meetings, ...extra.map(at)], PHX, NOW);
}

test('a regular wake-up becomes one repeating alarm, odd days one-time', () => {
  const entries = weekdayWakes(['2026-12-25'], ['2026-12-16T06:00', '2026-12-19T06:40']);
  const { series, once } = planWake(entries, PHX, NOW);
  assert.equal(series.time_of_day, '06:15');
  assert.deepEqual(series.days, [1, 2, 3, 4, 5]);
  assert.equal(series.label, 'Wake up: first meeting at 6:45 AM');
  assert.deepEqual(series.calendar_skip_dates, ['2026-12-16', '2026-12-25'], 'earlier that day, and a day off');
  assert.deepEqual([...once.keys()].sort(), ['wake|2026-12-16', 'wake|2026-12-19']);
  assert.equal(once.get('wake|2026-12-16').fire_at, '2026-12-16T12:30:00.000Z');
  assert.equal(once.get('wake|2026-12-19').label, 'Wake up: first meeting at 6:40 AM');
});

test('without skip-date support, every wake-up is one-time', () => {
  const { series, once } = planWake(weekdayWakes(), PHX, NOW, { repeating: false });
  assert.equal(series, null);
  assert.equal(once.size, 22);
});

test('a weekday that needs the time only once stays one-time', () => {
  const entries = wakeTimes([at('2026-12-08T06:45'), at('2026-12-15T06:45'), at('2026-12-10T06:45')], PHX, NOW);
  const { series, once } = planWake(entries, PHX, NOW);
  assert.deepEqual(series.days, [2]);
  assert.deepEqual([...once.keys()], ['wake|2026-12-10']);
  assert.ok(series.calendar_skip_dates.includes('2026-12-22'));
});
