import { test } from 'node:test';
import assert from 'node:assert/strict';
import { alarmIdFor, alarmLabel, desiredAlarms, eventKey, planChanges, qualifies } from '../lib/calendar.js';

const NOW = Date.parse('2026-12-07T12:00:00-07:00');
const ONYA = { id: 'onya', label: 'Onya', email: 'me@onya.test', priority: 10 };
const TYLER = { id: 'tyler', label: 'Tyler', email: 'me@tyler.test', priority: 20 };
const own = new Set([ONYA.email, TYLER.email]);

const meeting = (over = {}) => ({
  id: 'ev1',
  iCalUID: 'ev1@google.com',
  status: 'confirmed',
  eventType: 'default',
  summary: 'Roof bid review',
  start: { dateTime: '2026-12-07T14:00:00-07:00' },
  attendees: [
    { email: 'me@onya.test', self: true, responseStatus: 'accepted' },
    { email: 'client@example.com', responseStatus: 'accepted' },
  ],
  ...over,
});

test('qualifies: only timed meetings with someone else, not declined', () => {
  assert.equal(qualifies(meeting(), own), true);
  assert.equal(qualifies(meeting({ start: { date: '2026-12-07' } }), own), false, 'all-day');
  assert.equal(qualifies(meeting({ status: 'cancelled' }), own), false);
  assert.equal(qualifies(meeting({ eventType: 'workingLocation' }), own), false);
  assert.equal(qualifies(meeting({ attendees: undefined }), own), false, 'no guests');
  assert.equal(qualifies(meeting({ attendees: [{ email: 'me@onya.test', self: true }] }), own), false, 'only me');
  assert.equal(
    qualifies(meeting({ attendees: [{ email: 'me@onya.test', self: true }, { email: 'me@tyler.test' }] }), own),
    false,
    'my other account is not another person',
  );
  assert.equal(
    qualifies(meeting({ attendees: [{ email: 'me@onya.test', self: true }, { email: 'room@resource.test', resource: true }] }), own),
    false,
    'a room is not a person',
  );
  assert.equal(
    qualifies(meeting({ attendees: [{ email: 'me@onya.test', self: true, responseStatus: 'declined' }, { email: 'x@y.z' }] }), own),
    false,
    'declined',
  );
});

test('eventKey keeps recurring instances apart and survives a moved instance', () => {
  const a = meeting({ id: 'r_20261208', iCalUID: 'r@google.com', start: { dateTime: '2026-12-08T09:00:00-07:00' }, originalStartTime: { dateTime: '2026-12-08T09:00:00-07:00' } });
  const b = meeting({ id: 'r_20261215', iCalUID: 'r@google.com', start: { dateTime: '2026-12-15T09:00:00-07:00' }, originalStartTime: { dateTime: '2026-12-15T09:00:00-07:00' } });
  const aMoved = { ...a, start: { dateTime: '2026-12-08T11:00:00-07:00' } };
  assert.notEqual(eventKey(a), eventKey(b));
  assert.equal(eventKey(a), eventKey(aMoved));
});

test('desiredAlarms: 10 minutes before, inside 30 days, future only', () => {
  const events = [
    meeting(),
    meeting({ id: 'past', iCalUID: 'past', start: { dateTime: '2026-12-07T12:05:00-07:00' } }), // fires 11:55, already past
    meeting({ id: 'far', iCalUID: 'far', start: { dateTime: '2027-01-20T09:00:00-07:00' } }),
  ];
  const out = desiredAlarms([{ calendar: ONYA, events }], NOW);
  assert.deepEqual([...out.values()].map((w) => w.fire_at), ['2026-12-07T20:50:00.000Z']);
  assert.equal([...out.values()][0].label, 'Cal (Onya): Roof bid review');
});

test('desiredAlarms: a meeting on both calendars gets one alarm, named for Onya', () => {
  const onTyler = meeting({ attendees: [{ email: 'me@tyler.test', self: true }, { email: 'client@example.com' }] });
  const out = desiredAlarms([{ calendar: TYLER, events: [onTyler] }, { calendar: ONYA, events: [meeting()] }], NOW);
  assert.equal(out.size, 1);
  assert.equal([...out.values()][0].calendar_id, 'onya');
});

test('desiredAlarms: weekly recurring meeting gives one alarm per instance', () => {
  const instances = ["08", "15", "22", "29"].map((d) =>
    meeting({ id: `w_${d}`, iCalUID: 'weekly@google.com', start: { dateTime: `2026-12-${d}T09:00:00-07:00` }, originalStartTime: { dateTime: `2026-12-${d}T09:00:00-07:00` } }),
  );
  assert.equal(desiredAlarms([{ calendar: TYLER, events: instances }], NOW).size, 4);
});

test('alarmLabel trims long titles', () => {
  const label = alarmLabel('Onya', 'x'.repeat(100));
  assert.ok(label.length <= 'Cal (Onya): '.length + 60);
  assert.equal(alarmLabel('Tyler', ''), 'Cal (Tyler): Meeting');
});

test('alarmIdFor is a stable UUID', () => {
  assert.match(alarmIdFor('k'), /^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  assert.equal(alarmIdFor('k'), alarmIdFor('k'));
  assert.notEqual(alarmIdFor('k'), alarmIdFor('j'));
});

test('planChanges', () => {
  const want = (key, fire, label = `Cal (Onya): ${key}`) => ({ event_key: key, calendar_id: 'onya', label, starts_at: fire, fire_at: fire });
  const desired = new Map(
    [
      want('new', '2026-12-08T16:00:00Z'),
      want('same', '2026-12-08T17:00:00Z'),
      want('moved', '2026-12-08T19:00:00Z'),
      want('renamed', '2026-12-08T20:00:00Z', 'Cal (Onya): New name'),
      want('deleted', '2026-12-08T21:00:00Z'),
      want('deleted-moved', '2026-12-09T15:00:00Z'),
    ].map((w) => [w.event_key, w]),
  );
  const had = (key, fire, alarm_id = `a-${key}`, label = `Cal (Onya): ${key}`) => ({ event_key: key, calendar_id: 'onya', label, fire_at: fire, alarm_id });
  const mappings = [
    had('same', '2026-12-08T17:00:00Z'),
    had('moved', '2026-12-08T18:00:00Z'),
    had('renamed', '2026-12-08T20:00:00Z'),
    had('deleted', '2026-12-08T21:00:00Z', null),
    had('deleted-moved', '2026-12-08T22:00:00Z', null),
    had('cancelled', '2026-12-10T16:00:00Z'),
    had('ringing-now', '2026-12-07T18:55:00Z'), // fired 5 minutes ago, meeting no longer listed
    had('old', '2026-12-05T16:00:00Z'),
  ];
  const plan = planChanges(desired, mappings, NOW);
  assert.deepEqual(plan.create.map((w) => w.event_key), ['new', 'deleted-moved']);
  assert.deepEqual(plan.update.map((u) => [u.event_key, u.moved]), [['moved', true], ['renamed', false]]);
  assert.deepEqual(plan.remove.map((m) => m.event_key), ['cancelled']);
  assert.deepEqual(plan.forget.map((m) => m.event_key), ['old']);
});
