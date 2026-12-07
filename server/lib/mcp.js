import { HttpError } from './http.js';
import * as svc from './service.js';
import { calendarStatus, fullSync } from './calendarSync.js';

const ALARM_FIELDS = {
  label: { type: 'string', description: 'Short name shown when it rings, e.g. "Call with Dana".' },
  fire_at: {
    type: 'string',
    description: 'One-time alarm: exact date-time WITH timezone offset, e.g. "2026-12-01T09:50:00-05:00". Do not combine with time/days.',
  },
  time: { type: 'string', description: 'Repeating alarm: wall-clock time on the phone, "HH:MM" 24h or "7:30 am".' },
  days: {
    description: 'Repeating alarm days: list of 1-7 (1 = Monday) or mon..sun, or "daily", "weekdays", "weekends".',
    anyOf: [{ type: 'array', items: { anyOf: [{ type: 'integer' }, { type: 'string' }] } }, { type: 'string' }],
  },
  enabled: { type: 'boolean', description: 'On/off. Defaults to true.' },
  sound_id: { type: ['string', 'null'], description: 'Sound to play (from list_sounds). null = default alarm tone.' },
  volume: { type: 'integer', minimum: 0, maximum: 100, description: 'Alarm volume in percent. Default 80.' },
  ramp_seconds: { type: 'integer', minimum: 0, maximum: 600, description: 'Fade the volume in over this many seconds. 0 = full volume at once.' },
  vibrate: { type: 'boolean', description: 'Default true.' },
  snooze_minutes: { type: 'integer', minimum: 1, maximum: 60, description: 'Default 9.' },
  skip_dates: {
    type: 'array',
    items: { type: 'string' },
    description: 'Repeating alarm: phone-local dates ("2026-12-09") it should not ring. Replaces the whole list.',
  },
};

const TOOLS = [
  {
    name: 'phone_status',
    description: "The phone's timezone, app version and when it last checked in. Check the timezone before building fire_at values.",
    inputSchema: { type: 'object', properties: {} },
    run: () => svc.phoneStatus(),
  },
  {
    name: 'list_alarms',
    description: 'All alarms on the phone, including ones set on the phone itself.',
    inputSchema: { type: 'object', properties: {} },
    run: () => svc.listAlarms(),
  },
  {
    name: 'create_alarm',
    description: 'Create an alarm. One-time: pass fire_at. Repeating: pass time and days. The phone gets it within seconds.',
    inputSchema: { type: 'object', properties: ALARM_FIELDS },
    run: (a) => svc.createAlarm(a, 'agent'),
  },
  {
    name: 'update_alarm',
    description: 'Change any fields of an alarm, including turning it on or off with enabled.',
    inputSchema: { type: 'object', properties: { id: { type: 'string' }, ...ALARM_FIELDS }, required: ['id'] },
    run: ({ id, ...rest }) => svc.updateAlarm(id, rest),
  },
  {
    name: 'delete_alarm',
    description: 'Delete an alarm.',
    inputSchema: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] },
    run: ({ id }) => svc.deleteAlarm(id),
  },
  {
    name: 'list_sounds',
    description: 'Custom alarm sounds available on the phone.',
    inputSchema: { type: 'object', properties: {} },
    run: () => svc.listSounds(),
  },
  {
    name: 'add_sound_from_url',
    description:
      'Add an alarm sound from a public URL (mp3, m4a, ogg, wav, flac, webm; max 20 MB). Google Drive share links work if shared as "Anyone with the link". To upload a local file instead (e.g. an ElevenLabs mp3), POST its bytes to /api/sounds?name=... with curl.',
    inputSchema: { type: 'object', properties: { name: { type: 'string' }, url: { type: 'string' } }, required: ['name', 'url'] },
    run: ({ name, url }) => svc.addSoundFromUrl(name, url),
  },
  {
    name: 'delete_sound',
    description: 'Delete a custom sound. Alarms that used it fall back to the default tone.',
    inputSchema: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] },
    run: ({ id }) => svc.deleteSound(id),
  },
  {
    name: 'ring_phone',
    description: 'Make the phone ring right now (find my phone). By default: volume 100, overrides Do Not Disturb, rings up to 10 minutes or until dismissed.',
    inputSchema: {
      type: 'object',
      properties: {
        volume: { type: 'integer', minimum: 0, maximum: 100 },
        sound_id: { type: ['string', 'null'] },
        override_dnd: { type: 'boolean' },
        max_minutes: { type: 'integer', minimum: 1, maximum: 30 },
      },
    },
    run: (a) => svc.ring({ ...a, reason: 'agent' }),
  },
  {
    name: 'stop_ringing',
    description: 'Stop the phone if it is ringing.',
    inputSchema: { type: 'object', properties: {} },
    run: () => svc.stopRinging(),
  },
  {
    name: 'sync_calendar',
    description:
      'Sync calendar meeting alarms now. The server already does this on its own whenever a calendar changes and every day at 5 AM Arizona time, so this is only for checking or forcing it. Alarms it owns have source "calendar" and labels starting "Cal (": leave those to the sync.',
    inputSchema: { type: 'object', properties: {} },
    run: () => fullSync('manual'),
  },
  {
    name: 'calendar_status',
    description: 'Which calendars feed the meeting alarms, when each last synced, any error, and the last sync result.',
    inputSchema: { type: 'object', properties: {} },
    run: () => calendarStatus(),
  },
  {
    name: 'create_pairing_link',
    description: 'One-time link to pair a phone (new phone or reinstall). It expires after 30 minutes unless expires_in_minutes is given (max 1440).',
    inputSchema: { type: 'object', properties: { expires_in_minutes: { type: 'integer', minimum: 5, maximum: 1440 } } },
    run: (a, ctx) => svc.createPairingLink(ctx.origin, a.expires_in_minutes ?? 30),
  },
];

const SUPPORTED = ['2025-06-18', '2025-03-26', '2024-11-05'];

/** Minimal stateless MCP server (Streamable HTTP, JSON responses). */
export async function handleMcp(msg, ctx) {
  if (Array.isArray(msg)) {
    const out = (await Promise.all(msg.map((m) => handleMcp(m, ctx)))).filter(Boolean);
    return out.length ? out : null;
  }
  const { id, method, params } = msg || {};
  const reply = (result) => ({ jsonrpc: '2.0', id, result });
  const fail = (code, message) => ({ jsonrpc: '2.0', id: id ?? null, error: { code, message } });
  if (id === undefined || id === null) return null; // notification

  switch (method) {
    case 'initialize': {
      const asked = params?.protocolVersion;
      return reply({
        protocolVersion: SUPPORTED.includes(asked) ? asked : SUPPORTED[0],
        capabilities: { tools: {} },
        serverInfo: { name: 'toolbox-alarms', version: '1.0.0' },
        instructions:
          'Controls the alarms on the owner\'s Android phone. Call phone_status first to learn its timezone. One-time alarms take fire_at with an explicit offset; repeating alarms take time + days in phone-local time.',
      });
    }
    case 'ping':
      return reply({});
    case 'tools/list':
      return reply({ tools: TOOLS.map(({ name, description, inputSchema }) => ({ name, description, inputSchema })) });
    case 'tools/call': {
      const tool = TOOLS.find((t) => t.name === params?.name);
      if (!tool) return fail(-32602, `unknown tool ${params?.name}`);
      try {
        const result = await tool.run(params.arguments || {}, ctx);
        return reply({ content: [{ type: 'text', text: JSON.stringify(result, null, 2) }] });
      } catch (e) {
        const message = e instanceof HttpError ? e.message : `internal error: ${e.message}`;
        return reply({ content: [{ type: 'text', text: message }], isError: true });
      }
    }
    default:
      return fail(-32601, `method not found: ${method}`);
  }
}
