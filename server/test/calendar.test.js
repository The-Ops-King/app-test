import { test } from 'node:test';
import assert from 'node:assert/strict';
import { alarmIdFor, alarmLabel, desiredAlarms, eventKey, hasMeetingLink, leadPicker, meetingSpans, planChanges, qualifies } from '../lib/calendar.js';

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

test('qualifies: someone else organizing it counts, even with no other guest listed', () => {
  const booking = { attendees: [{ email: 'me@tyler.test', self: true, responseStatus: 'accepted' }] };
  assert.equal(qualifies(meeting({ ...booking, organizer: { email: 'noreply@calendly.com' } }), own), true, 'Calendly booking');
  assert.equal(qualifies(meeting({ ...booking, organizer: { email: 'me@tyler.test', self: true } }), own), false, 'my own solo block');
  assert.equal(qualifies(meeting({ ...booking, organizer: { email: 'me@onya.test' } }), own), false, 'my other account');
  assert.equal(qualifies(meeting({ attendees: [{ email: 'me@tyler.test', self: true, responseStatus: 'declined' }], organizer: { email: 'x@y.z' } }), own), false, 'declined');
  assert.equal(qualifies(meeting({ attendees: undefined, organizer: { email: 'x@y.z' } }), own), true, 'hidden guest list');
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

test('qualifies: a meeting link is enough without guests', () => {
  const solo = (over) => meeting({ attendees: undefined, organizer: { email: 'me@tyler.test', self: true }, ...over });
  assert.equal(qualifies(solo({ location: 'https://us02web.zoom.us/j/123456' }), own), true, 'Zoom in location');
  assert.equal(qualifies(solo({ description: '<a href="https://meet.google.com/abc-defg-hij">Join</a>' }), own), true, 'Meet in notes');
  assert.equal(qualifies(solo({ hangoutLink: 'https://meet.google.com/abc-defg-hij' }), own), true, 'attached call');
  assert.equal(qualifies(solo({ conferenceData: { entryPoints: [{ entryPointType: 'video', uri: 'https://example.com/x' }] } }), own), true, 'attached call from an add-on');
  assert.equal(qualifies(solo(), own), false, 'gym block: no link, no guests');
  assert.equal(qualifies(solo({ location: 'https://us02web.zoom.us/j/1', start: { date: '2026-12-07' } }), own), false, 'all-day');
  assert.equal(qualifies(solo({ location: 'https://us02web.zoom.us/j/1', status: 'cancelled' }), own), false, 'cancelled');
  assert.equal(
    qualifies(meeting({ location: 'https://us02web.zoom.us/j/1', attendees: [{ email: 'me@tyler.test', self: true, responseStatus: 'declined' }] }), own),
    false,
    'declined, even with a link',
  );
});

test('hasMeetingLink: knows call links, ignores other links', () => {
  for (const location of [
    'https://us06web.zoom.us/webinar/register/WN_abc',
    'https%3A%2F%2Fus06web.zoom.us%2Fj%2F123',
    'https://company.zoom.us/my/someone',
    'https://teams.microsoft.com/l/meetup-join/19%3ameeting',
    'https://acme.webex.com/meet/someone',
    'https://www.skool.com/live/abc',
  ]) assert.equal(hasMeetingLink({ location }), true, location);
  for (const location of ['', 'Main St Gym', 'https://maps.google.com/?q=gym', 'https://www.skool.com/some-group', 'https://zoom.us/pricing', 'https://example.com/zoom']) {
    assert.equal(hasMeetingLink({ location }), false, location);
  }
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
  const want = (key, fire, label = `Cal (Onya): ${key}`, starts = fire) => ({ event_key: key, calendar_id: 'onya', label, starts_at: starts, fire_at: fire });
  const desired = new Map(
    [
      want('new', '2026-12-08T16:00:00Z'),
      want('same', '2026-12-08T17:00:00Z'),
      want('moved', '2026-12-08T19:00:00Z'),
      want('renamed', '2026-12-08T20:00:00Z', 'Cal (Onya): New name'),
      want('deleted', '2026-12-08T21:00:00Z'),
      want('deleted-moved', '2026-12-09T15:00:00Z'),
      // Same meeting start, but now back to back: alarm 1 minute before instead of 10.
      want('retimed', '2026-12-08T23:09:00Z', undefined, '2026-12-08T23:10:00Z'),
      want('deleted-retimed', '2026-12-09T16:09:00Z', undefined, '2026-12-09T16:10:00Z'),
    ].map((w) => [w.event_key, w]),
  );
  const had = (key, fire, alarm_id = `a-${key}`, label = `Cal (Onya): ${key}`, starts = fire) => ({ event_key: key, calendar_id: 'onya', label, starts_at: starts, fire_at: fire, alarm_id });
  const mappings = [
    had('same', '2026-12-08T17:00:00Z'),
    had('moved', '2026-12-08T18:00:00Z'),
    had('renamed', '2026-12-08T20:00:00Z'),
    had('deleted', '2026-12-08T21:00:00Z', null),
    had('deleted-moved', '2026-12-08T22:00:00Z', null),
    had('retimed', '2026-12-08T23:00:00Z', undefined, undefined, '2026-12-08T23:10:00Z'),
    had('deleted-retimed', '2026-12-09T16:00:00Z', null, undefined, '2026-12-09T16:10:00Z'),
    had('cancelled', '2026-12-10T16:00:00Z'),
    had('ringing-now', '2026-12-07T18:55:00Z'), // fired 5 minutes ago, meeting no longer listed
    had('old', '2026-12-05T16:00:00Z'),
  ];
  const plan = planChanges(desired, mappings, NOW);
  assert.deepEqual(plan.create.map((w) => w.event_key), ['new', 'deleted-moved'], 'a deleted alarm only comes back if the meeting moves');
  assert.deepEqual(
    plan.update.map((u) => [u.event_key, u.moved, u.retimed]),
    [['moved', true, true], ['renamed', false, false], ['retimed', false, true]],
  );

  // The rule's volume changed (a meeting became back to back): set it; same volume: leave it.
  const quiet = { ...want('q', '2026-12-08T16:59:00Z', undefined, '2026-12-08T17:00:00Z'), volume: 25 };
  const vplan = planChanges(new Map([['q', quiet]]), [{ ...had('q', '2026-12-08T16:59:00Z', undefined, undefined, '2026-12-08T17:00:00Z'), volume: 80 }], NOW);
  assert.deepEqual(vplan.update.map((u) => [u.revolumed, u.retimed, u.volume]), [[true, false, 25]]);
  assert.equal(planChanges(new Map([['q', quiet]]), [{ ...had('q', '2026-12-08T16:59:00Z', undefined, undefined, '2026-12-08T17:00:00Z'), volume: 25 }], NOW).update.length, 0);
  assert.deepEqual(plan.remove.map((m) => m.event_key), ['cancelled']);
  assert.deepEqual(plan.forget.map((m) => m.event_key), ['old']);
});

test('back to back: 1 minute before when the 10-minute alarm would ring mid-meeting', () => {
  const at = (id, start, end, over = {}) =>
    meeting({ id, iCalUID: `${id}@google.com`, summary: id, start: { dateTime: `${start}-07:00` }, end: { dateTime: `${end}-07:00` }, ...over });
  const events = [
    at('a', '2026-12-08T09:00', '2026-12-08T09:30'),
    at('b', '2026-12-08T09:30', '2026-12-08T10:00'), // straight after a
    at('c', '2026-12-08T10:05', '2026-12-08T10:30'), // 5-minute gap: 9:55 is still in b
    at('d', '2026-12-08T10:45', '2026-12-08T11:00'), // 15-minute gap: 10:35 is free
    at('e', '2026-12-08T10:55', '2026-12-08T11:30'), // double-booked: 10:45 is inside d
    at('f', '2026-12-08T12:30', '2026-12-08T13:00'),
    at('solo', '2026-12-08T13:00', '2026-12-08T14:00', { attendees: [{ email: 'me@onya.test', self: true }] }),
    at('g', '2026-12-08T13:30', '2026-12-08T14:00'), // during a solo block only: not a meeting
    at('declined', '2026-12-08T14:00', '2026-12-08T15:00', { attendees: [{ email: 'me@onya.test', self: true, responseStatus: 'declined' }, { email: 'x@y.z' }] }),
    at('h', '2026-12-08T14:30', '2026-12-08T15:00'), // during a declined meeting: not in a meeting
  ];
  const sources = [{ calendar: ONYA, events }];
  const leadOf = leadPicker(meetingSpans(sources, NOW));
  const fires = Object.fromEntries(
    [...desiredAlarms(sources, NOW, { leadOf }).values()].map((w) => [w.label.slice(12), new Date(w.fire_at).toISOString().slice(11, 16)]),
  );
  // UTC times; Phoenix is UTC-7.
  assert.deepEqual(fires, { a: '15:50', b: '16:29', c: '17:04', d: '17:35', e: '17:54', f: '19:20', g: '20:20', h: '21:20' });
  const volumes = Object.fromEntries([...desiredAlarms(sources, NOW, { leadOf }).values()].map((w) => [w.label.slice(12), w.volume]));
  assert.deepEqual(volumes, { a: 80, b: 25, c: 25, d: 80, e: 25, f: 80, g: 80, h: 80 }, 'quiet when it rings mid-meeting');
});
