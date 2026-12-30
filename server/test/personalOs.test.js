import { test } from 'node:test';
import assert from 'node:assert/strict';
import { dayTotals, deepWorkSpans, sendDayTotals } from '../lib/personalOs.js';

const TZ = 'America/Phoenix';
const NOW = Date.parse('2026-12-30T09:00:00-07:00');
const at = (s) => Date.parse(`${s}-07:00`);

test('dayTotals: overlapping meetings count once, split at local midnight', () => {
  const meetings = [
    { start: at('2026-12-30T10:00:00'), end: at('2026-12-30T11:00:00') },
    { start: at('2026-12-30T10:30:00'), end: at('2026-12-30T11:30:00') }, // overlaps the first
    { start: at('2026-12-31T23:30:00'), end: at('2027-01-01T00:30:00') }, // crosses midnight
  ];
  const days = dayTotals(meetings, [], TZ, NOW);
  assert.equal(days[0].date, '2026-12-30');
  assert.equal(days.length, 8);
  assert.equal(days[0].meetingHours, 1.5);
  assert.equal(days[1].meetingHours, 0.5);
  assert.equal(days[2].meetingHours, 0.5);
  assert.equal(days[3].meetingHours, 0, 'a day with nothing is 0, so a cancelled meeting clears');
});

test('deepWorkSpans: focus time and named blocks, not declined, once across calendars', () => {
  const ev = (over) => ({ id: 'a', iCalUID: 'a@x', status: 'confirmed', eventType: 'default', summary: 'Lunch', start: { dateTime: '2026-12-30T13:00:00-07:00' }, end: { dateTime: '2026-12-30T15:00:00-07:00' }, ...over });
  const sources = [
    { events: [ev({ eventType: 'focusTime', summary: 'Focus' }), ev({ id: 'b', iCalUID: 'b@x', summary: 'Deep work: offer' }), ev({ id: 'c', iCalUID: 'c@x', summary: 'Lunch' })] },
    { events: [ev({ id: 'b2', iCalUID: 'b@x', summary: 'Deep work: offer' })] }, // same event on a second calendar
    { events: [ev({ id: 'd', iCalUID: 'd@x', summary: 'Deep work', attendees: [{ self: true, responseStatus: 'declined' }] })] },
    { events: [ev({ id: 'e', iCalUID: 'e@x', summary: 'Deep work with Sam', hangoutLink: 'https://meet.google.com/abc' })] }, // a meeting, not deep work
  ];
  const spans = deepWorkSpans(sources);
  assert.equal(spans.length, 2);
  assert.equal(dayTotals([], spans, TZ, NOW)[0].deepWorkHours, 2, 'the two overlap, so 2 hours not 4');
});

test('sendDayTotals: off without settings, never throws', async () => {
  assert.equal(await sendDayTotals([], { url: '', secret: '' }), 'off');
  const bad = async () => { throw new Error('offline'); };
  assert.match(await sendDayTotals([{ date: '2026-12-30' }], { url: 'https://x', secret: 's', fetchImpl: bad }), /^failed: offline/);
  let sent;
  const ok = async (u, init) => { sent = { u, init }; return { ok: true }; };
  assert.match(await sendDayTotals(() => { throw new Error('bad event'); }, { url: 'https://x', secret: 's', fetchImpl: ok }), /^failed: bad event/);
  assert.equal(await sendDayTotals([{ date: '2026-12-30', meetingHours: 1, deepWorkHours: 0 }], { url: 'https://os.example/', secret: 's', fetchImpl: ok }), 'sent 1 day');
  assert.equal(sent.u, 'https://os.example/api/ingest/calendar');
  assert.equal(sent.init.headers.authorization, 'Bearer s');
  assert.deepEqual(JSON.parse(sent.init.body), { days: [{ date: '2026-12-30', meetingHours: 1, deepWorkHours: 0 }] });
});
