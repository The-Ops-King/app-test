import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseDays, parseInstant, parseTime, toRow } from '../lib/alarms.js';
import { directDownloadUrl, sniffAudio } from '../lib/sounds.js';

test('parseTime', () => {
  assert.equal(parseTime('7:30'), '07:30');
  assert.equal(parseTime('7:30 pm'), '19:30');
  assert.equal(parseTime('12:05 am'), '00:05');
  assert.throws(() => parseTime('25:00'));
  assert.throws(() => parseTime('noon'));
});

test('parseDays', () => {
  assert.deepEqual(parseDays('weekdays'), [1, 2, 3, 4, 5]);
  assert.deepEqual(parseDays(['Sunday', 'mon', 3]), [1, 3, 7]);
  assert.throws(() => parseDays([]));
  assert.throws(() => parseDays(['funday']));
});

test('parseInstant requires an offset', () => {
  assert.equal(parseInstant('2030-01-01T10:00:00-05:00'), '2030-01-01T15:00:00.000Z');
  assert.throws(() => parseInstant('2030-01-01T10:00:00'), /offset/);
});

test('toRow picks one-time or repeating', () => {
  const once = toRow({ fire_at: '2099-01-01T09:50:00Z', label: 'x' }, null, 'agent');
  assert.equal(once.kind, 'once');
  assert.equal(once.source, 'agent');
  const rep = toRow({ time: '6:30 am', days: 'weekdays' }, null, 'phone');
  assert.deepEqual([rep.kind, rep.time_of_day, rep.days], ['repeat', '06:30', [1, 2, 3, 4, 5]]);
  assert.throws(() => toRow({ fire_at: '2099-01-01T00:00:00Z', time: '06:00' }, null, 'agent'), /not both/);
  assert.throws(() => toRow({ fire_at: '2000-01-01T00:00:00Z' }, null, 'agent'), /past/);
  assert.throws(() => toRow({ label: 'no time' }, null, 'agent'));
  assert.throws(() => toRow({ fire_at: '2099-01-01T00:00:00Z', colour: 'red' }, null, 'agent'), /unknown field/);
  // update: toggling off an old one-time alarm is fine
  const old = { kind: 'once', fire_at: '2000-01-01T00:00:00Z', enabled: true };
  assert.deepEqual(toRow({ enabled: false }, old, null), { enabled: false });
  // update: change only the time of a repeating alarm
  const r = toRow({ time: '08:00' }, { kind: 'repeat', time_of_day: '06:30', days: [1, 2] }, null);
  assert.deepEqual([r.time_of_day, r.days], ['08:00', [1, 2]]);
});

test('drive links become direct downloads', () => {
  assert.match(directDownloadUrl('https://drive.google.com/file/d/AbC_123/view?usp=sharing'), /download\?id=AbC_123/);
  assert.match(directDownloadUrl('https://drive.google.com/open?id=XyZ'), /download\?id=XyZ/);
  assert.equal(directDownloadUrl('https://example.com/a.mp3'), 'https://example.com/a.mp3');
});

test('sniffAudio', () => {
  assert.equal(sniffAudio(Buffer.from('ID3\x04rest', 'latin1')).ext, 'mp3');
  assert.equal(sniffAudio(Buffer.from('OggS....', 'latin1')).ext, 'ogg');
  assert.equal(sniffAudio(Buffer.from('<html>', 'latin1')), null);
});

test('a new app version or time zone from the phone re-plans calendar alarms', async () => {
  const { phoneChange } = await import('../lib/service.js');
  const before = { app_version: '1.0.3', timezone: 'America/Phoenix' };
  assert.equal(phoneChange(before, { app_version: '1.0.4', timezone: 'America/Phoenix' }), 'app updated to 1.0.4');
  assert.equal(phoneChange(before, { app_version: '1.0.3', timezone: 'America/Denver' }), 'phone time zone now America/Denver');
  assert.equal(phoneChange(before, { app_version: '1.0.3', timezone: 'America/Phoenix' }), null);
  assert.equal(phoneChange(before, {}), null);
});
