import { test } from 'node:test';
import assert from 'node:assert/strict';
import { appSupportsSeries, partsIn, planAllSeries, planSeries, planSeriesChanges, weeklyRule, zonedToUtc } from '../lib/calendarSeries.js';
import { desiredAlarms } from '../lib/calendar.js';

const PHX = 'America/Phoenix';
const NOW = Date.parse('2026-12-07T12:00:00-07:00'); // Monday noon, Arizona
const ONYA = { id: 'onya', label: 'Onya', email: 'me@onya.test', priority: 10 };
const TYLER = { id: 'tyler', label: 'Tyler', email: 'me@tyler.test', priority: 20 };
const own = new Set([ONYA.email, TYLER.email]);
const people = [{ email: 'me@onya.test', self: true, responseStatus: 'accepted' }, { email: 'client@example.com' }];

const master = (over = {}) => ({
  id: 'daily',
  iCalUID: 'daily@google.com',
  status: 'confirmed',
  summary: 'Onyaroof Daily Sync',
  start: { dateTime: '2026-11-02T07:00:00-07:00', timeZone: PHX },
  recurrence: ['RRULE:FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR'],
  ...over,
});

/** Occurrences of a weekday 07:00 Phoenix series between two dates, as Google lists them. */
function occurrences(from, to, { days = [1, 2, 3, 4, 5], time = '07:00:00', tz = PHX, uid = 'daily@google.com', id = 'daily' } = {}) {
  const out = [];
  for (let t = Date.parse(`${from}T00:00:00Z`); t <= Date.parse(`${to}T00:00:00Z`); t += 86_400_000) {
    const date = new Date(t).toISOString().slice(0, 10);
    const wd = ((new Date(t).getUTCDay() + 6) % 7) + 1;
    if (!days.includes(wd)) continue;
    const start = new Date(zonedToUtc(date, time, tz)).toISOString();
    out.push({
      id: `${id}_${date}`, iCalUID: uid, recurringEventId: id, status: 'confirmed', eventType: 'default',
      summary: 'Onyaroof Daily Sync', start: { dateTime: start }, originalStartTime: { dateTime: start }, attendees: people,
    });
  }
  return out;
}

test('time zone helpers', () => {
  assert.equal(new Date(zonedToUtc('2026-12-08', '07:00', PHX)).toISOString(), '2026-12-08T14:00:00.000Z');
  assert.equal(new Date(zonedToUtc('2027-03-15', '09:00', 'America/Chicago')).toISOString(), '2027-03-15T14:00:00.000Z'); // CDT
  assert.deepEqual(partsIn(PHX, Date.parse('2026-12-08T14:00:00Z')), { date: '2026-12-08', time: '07:00', seconds: '00', weekday: 2 });
});

test('weeklyRule accepts plain weekly and daily, refuses the rest', () => {
  assert.deepEqual([...weeklyRule(['RRULE:FREQ=WEEKLY;BYDAY=MO,WE']).days], [1, 3]);
  assert.equal(weeklyRule(['RRULE:FREQ=WEEKLY']).days, null);
  assert.equal(weeklyRule(['RRULE:FREQ=DAILY']).days.size, 7);
  assert.ok(weeklyRule(['RRULE:FREQ=WEEKLY;BYDAY=TU;UNTIL=20270601T000000Z']).until);
  assert.ok(weeklyRule(['EXDATE;TZID=America/Phoenix:20261210T070000', 'RRULE:FREQ=WEEKLY;BYDAY=TH']));
  assert.equal(weeklyRule(['RRULE:FREQ=WEEKLY;INTERVAL=2;BYDAY=MO']), null, 'every other week');
  assert.equal(weeklyRule(['RRULE:FREQ=MONTHLY;BYDAY=1TU']), null);
  assert.equal(weeklyRule(['RRULE:FREQ=WEEKLY;BYDAY=MO;COUNT=10']), null);
  assert.equal(weeklyRule(['RRULE:FREQ=WEEKLY;BYDAY=MO', 'RDATE:20261225T070000Z']), null);
  assert.equal(weeklyRule(undefined), null);
});

test('a weekday series becomes one repeating alarm 10 minutes early', () => {
  const plan = planSeries({ calendar: ONYA, master: master(), instances: occurrences('2026-12-07', '2027-01-08'), ownEmails: own, phoneTz: PHX, now: NOW });
  assert.equal(plan.time_of_day, '06:50');
  assert.deepEqual(plan.days, [1, 2, 3, 4, 5]);
  assert.deepEqual(plan.calendar_skip_dates, []);
  assert.equal(plan.label, 'Cal (Onya): Onyaroof Daily Sync');
  assert.ok(plan.covered.length >= 20);
});

test('cancelled, declined and moved occurrences become skip dates', () => {
  let inst = occurrences('2026-12-07', '2027-01-08');
  inst = inst.filter((e) => !e.id.endsWith('2026-12-09')); // cancelled
  inst = inst.map((e) => (e.id.endsWith('2026-12-10') ? { ...e, attendees: [{ ...people[0], responseStatus: 'declined' }, people[1]] } : e));
  inst = inst.map((e) => (e.id.endsWith('2026-12-11') ? { ...e, start: { dateTime: '2026-12-11T16:00:00.000Z' } } : e)); // moved to 9:00
  const plan = planSeries({ calendar: ONYA, master: master(), instances: inst, ownEmails: own, phoneTz: PHX, now: NOW });
  assert.deepEqual(plan.calendar_skip_dates, ['2026-12-09', '2026-12-10', '2026-12-11']);

  // The moved one still gets its own one-time alarm; covered ones don't.
  const desired = desiredAlarms([{ calendar: ONYA, events: inst }], NOW, { covered: new Set(plan.covered) });
  assert.deepEqual([...desired.values()].map((w) => w.fire_at), ['2026-12-11T15:50:00.000Z']);
});

test('a series booked to start later in the window skips the days before it', () => {
  const plan = planSeries({
    calendar: ONYA,
    master: master({ start: { dateTime: '2026-12-14T07:00:00-07:00', timeZone: PHX } }),
    instances: occurrences('2026-12-14', '2027-01-08'),
    ownEmails: own, phoneTz: PHX, now: NOW,
  });
  assert.equal(plan.time_of_day, '06:50');
  assert.deepEqual(plan.days, [1, 2, 3, 4, 5]);
  assert.ok(plan.calendar_skip_dates.length > 0);
  assert.ok(plan.calendar_skip_dates.every((d) => d < '2026-12-14'), plan.calendar_skip_dates.join());
});

test('series that can\'t be one repeating alarm stay per occurrence', () => {
  const inst = occurrences('2026-12-07', '2027-01-08');
  const run = (m) => planSeries({ calendar: ONYA, master: m, instances: inst, ownEmails: own, phoneTz: PHX, now: NOW });
  assert.equal(run(master({ recurrence: ['RRULE:FREQ=WEEKLY;INTERVAL=2;BYDAY=MO'] })), null, 'every other week');
  assert.equal(run(master({ recurrence: ['RRULE:FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR;UNTIL=20261220T000000Z'] })), null, 'ends in window');
  assert.equal(run(master({ start: { dateTime: '2027-02-01T07:00:00-07:00', timeZone: PHX } })), null, 'starts after the window');
  assert.equal(run(master({ status: 'cancelled' })), null);
  assert.equal(
    planSeries({ calendar: ONYA, master: master(), instances: inst.map((e) => ({ ...e, attendees: [people[0]] })), ownEmails: own, phoneTz: PHX, now: NOW }),
    null,
    'no other people: nothing rings',
  );
});

test('a Chicago meeting across a DST change waits until the phone time is stable', () => {
  const now = Date.parse('2027-02-22T12:00:00-07:00'); // window crosses Mar 14
  const m = master({ start: { dateTime: '2026-11-02T09:00:00-06:00', timeZone: 'America/Chicago' } });
  const inst = occurrences('2027-02-22', '2027-03-26', { time: '09:00:00', tz: 'America/Chicago' });
  assert.equal(planSeries({ calendar: ONYA, master: m, instances: inst, ownEmails: own, phoneTz: PHX, now }), null);
  // In December the whole window is CST: 9:00 Chicago = 8:00 Phoenix, alarm 7:50.
  const dec = planSeries({ calendar: ONYA, master: m, instances: occurrences('2026-12-07', '2027-01-08', { time: '09:00:00', tz: 'America/Chicago' }), ownEmails: own, phoneTz: PHX, now: NOW });
  assert.equal(dec.time_of_day, '07:50');
});

test('planAllSeries: one alarm when the series is on both calendars, named for Onya', () => {
  const inst = occurrences('2026-12-07', '2027-01-08');
  const masters = new Map([['daily', master()]]);
  const { series, covered } = planAllSeries(
    [{ calendar: TYLER, events: inst, masters }, { calendar: ONYA, events: inst, masters }],
    PHX,
    NOW,
  );
  assert.equal(series.size, 1);
  assert.equal(series.get('daily@google.com').calendar_id, 'onya');
  assert.ok(covered.size >= 20);
  assert.equal(desiredAlarms([{ calendar: TYLER, events: inst }], NOW, { covered }).size, 0);
});

test('planSeriesChanges: create, update, mute, remove', () => {
  const want = (key, over = {}) => ({ series_key: key, calendar_id: 'onya', label: `Cal (Onya): ${key}`, time_of_day: '06:50', days: [1, 2, 3, 4, 5], calendar_skip_dates: [], ...over });
  const had = (key, over = {}) => ({ ...want(key), alarm_id: `a-${key}`, ...over });
  const wanted = new Map([
    ['new', want('new')],
    ['same', want('same')],
    ['moved', want('moved', { time_of_day: '07:20' })],
    ['skip', want('skip', { calendar_skip_dates: ['2026-12-09'] })],
    ['deleted', want('deleted', { time_of_day: '08:00' })],
    ['off', want('off', { label: 'Cal (Onya): renamed' })],
  ].map(([k, v]) => [k, v]));
  const mappings = [
    had('same'), had('moved'), had('skip'), had('deleted', { alarm_id: null }), had('off'),
    had('ended'), had('ended-muted', { alarm_id: null }),
  ];
  const enabled = new Map([['a-same', true], ['a-moved', true], ['a-skip', true], ['a-off', false], ['a-ended', true]]);
  const plan = planSeriesChanges(wanted, mappings, enabled);
  assert.deepEqual(plan.create.map((w) => w.series_key), ['new']);
  assert.deepEqual(plan.update.map((u) => u.series_key), ['moved', 'skip', 'off'], 'switched-off alarms still follow the meeting');
  assert.deepEqual(plan.remove.map((r) => [r.series_key, r.keepMemory]), [['ended', false], ['ended-muted', true]]);
  assert.deepEqual([...plan.muted].sort(), ['deleted', 'ended-muted', 'off']);
});

test('series mode needs the app version that understands skip dates', () => {
  assert.equal(appSupportsSeries('1.0.3'), false);
  assert.equal(appSupportsSeries('1.0.4'), true);
  assert.equal(appSupportsSeries(null), false);
});

test('back to back on some days: usual time repeats, the other days are one-time', async () => {
  const { leadPicker, meetingSpans } = await import('../lib/calendar.js');
  const daily = occurrences('2026-12-07', '2027-01-08').map((e) => ({ ...e, end: { dateTime: new Date(Date.parse(e.start.dateTime) + 15 * 60_000).toISOString() } }));
  // A 6:45-7:00 meeting right before it, on Mondays and Wednesdays only.
  const pre = occurrences('2026-12-07', '2027-01-08', { days: [1, 3], time: '06:45:00', uid: 'pre@google.com', id: 'pre' })
    .map((e) => ({ ...e, summary: 'Pre', end: { dateTime: new Date(Date.parse(e.start.dateTime) + 15 * 60_000).toISOString() } }));
  const sources = [{ calendar: ONYA, events: [...daily, ...pre] }];
  const leadOf = leadPicker(meetingSpans(sources, NOW));

  const plan = planSeries({ calendar: ONYA, master: master(), instances: daily, ownEmails: own, phoneTz: PHX, now: NOW, leadOf });
  assert.equal(plan.time_of_day, '06:50', 'Tue, Thu, Fri are the usual');
  assert.deepEqual(plan.days, [1, 2, 3, 4, 5]);
  assert.ok(plan.calendar_skip_dates.includes('2026-12-09') && plan.calendar_skip_dates.includes('2026-12-14'));
  assert.ok(!plan.calendar_skip_dates.includes('2026-12-08'));

  const desired = desiredAlarms([{ calendar: ONYA, events: daily }], NOW, { covered: new Set(plan.covered), leadOf });
  const fires = [...desired.values()].map((w) => w.fire_at);
  assert.ok(fires.includes('2026-12-09T13:59:00.000Z'), 'Wednesday rings 6:59 as a one-time alarm');
  assert.ok(fires.every((f) => f.endsWith('13:59:00.000Z')));

  // Back to back every weekday: the repeating alarm itself moves to 6:59.
  const everyDay = occurrences('2026-12-07', '2027-01-08', { time: '06:45:00', uid: 'pre@google.com', id: 'pre' })
    .map((e) => ({ ...e, summary: 'Pre', end: { dateTime: new Date(Date.parse(e.start.dateTime) + 15 * 60_000).toISOString() } }));
  const leadAll = leadPicker(meetingSpans([{ calendar: ONYA, events: [...daily, ...everyDay] }], NOW));
  const all = planSeries({ calendar: ONYA, master: master(), instances: daily, ownEmails: own, phoneTz: PHX, now: NOW, leadOf: leadAll });
  assert.equal(all.time_of_day, '06:59');
  assert.equal(all.volume, 25, 'rings mid-meeting, so quietly');
  assert.equal(plan.volume, 80);
  assert.deepEqual(all.calendar_skip_dates, []);
});
