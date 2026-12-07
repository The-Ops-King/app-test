import { randomBytes, randomUUID } from 'node:crypto';
import { HttpError, sha256, sameSecret } from './http.js';
import { present, toRow } from './alarms.js';
import { checkAudio, downloadAudio } from './sounds.js';
import { deviceSecrets, pokePhone, realtimeConfig, removeObjects, rest, signUrls, uploadObject } from './supabase.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const checkId = (id, what) => {
  if (!UUID.test(id || '')) throw new HttpError(400, `${what} id must be a UUID`);
  return id;
};

async function device() {
  const rows = await rest('toolbox_device?id=eq.1&select=*');
  return rows[0] ?? {};
}

async function phoneTz() {
  return (await device()).timezone || null;
}

async function alarmRow(id) {
  const rows = await rest(`toolbox_alarms?id=eq.${checkId(id, 'alarm')}&select=*`);
  if (!rows.length) throw new HttpError(404, `no alarm with id ${id}`);
  return rows[0];
}

async function assertSound(soundId) {
  if (!soundId) return;
  const rows = await rest(`toolbox_sounds?id=eq.${checkId(soundId, 'sound')}&select=id`);
  if (!rows.length) throw new HttpError(400, `no sound with id ${soundId}. Use list_sounds or add one first.`);
}

// ---------- alarms ----------

export async function listAlarms() {
  const [rows, tz] = await Promise.all([rest('toolbox_alarms?select=*&order=created_at'), phoneTz()]);
  return rows.map((r) => present(r, tz));
}

export async function getAlarm(id) {
  return present(await alarmRow(id), await phoneTz());
}

/**
 * The phone sends its own UUID so a create it retries after a dropped connection
 * can't make a duplicate: a repeat of the same id updates the alarm instead.
 */
export async function createAlarm(input, source, id = null) {
  const row = toRow(input, null, source);
  if (id) row.id = checkId(id, 'alarm');
  await assertSound(row.sound_id);
  let created;
  try {
    [created] = await rest('toolbox_alarms', { method: 'POST', body: row, prefer: 'return=representation' });
  } catch (e) {
    if (!(id && e instanceof HttpError && e.status === 409)) throw e;
    return updateAlarm(id, input);
  }
  await pokePhone();
  return present(created, await phoneTz());
}

export async function updateAlarm(id, input) {
  const existing = await alarmRow(id);
  const row = toRow(input, existing, null);
  if ('sound_id' in row) await assertSound(row.sound_id);
  const [updated] = await rest(`toolbox_alarms?id=eq.${id}`, { method: 'PATCH', body: row, prefer: 'return=representation' });
  await pokePhone();
  return present(updated, await phoneTz());
}

export async function deleteAlarm(id) {
  await alarmRow(id);
  await rest(`toolbox_alarms?id=eq.${id}`, { method: 'DELETE' });
  await pokePhone();
  return { deleted: id };
}

// ---------- sounds ----------

const presentSound = (s) => ({ id: s.id, name: s.name, content_type: s.content_type, size_bytes: s.size_bytes, created_at: s.created_at });

export async function listSounds() {
  return (await rest('toolbox_sounds?select=*&order=created_at')).map(presentSound);
}

export async function addSound(name, bytes) {
  const label = String(name || '').trim().slice(0, 80);
  if (!label) throw new HttpError(400, 'name is required');
  const { type, ext } = checkAudio(bytes);
  const id = randomUUID();
  const path = `${id}.${ext}`;
  await uploadObject(path, bytes, type);
  const [row] = await rest('toolbox_sounds', {
    method: 'POST',
    body: { id, name: label, storage_path: path, content_type: type, size_bytes: bytes.length },
    prefer: 'return=representation',
  });
  await pokePhone();
  return presentSound(row);
}

export async function addSoundFromUrl(name, url) {
  if (!url) throw new HttpError(400, 'url is required');
  return addSound(name, await downloadAudio(url));
}

export async function deleteSound(id) {
  const rows = await rest(`toolbox_sounds?id=eq.${checkId(id, 'sound')}&select=*`);
  if (!rows.length) throw new HttpError(404, `no sound with id ${id}`);
  // Alarms using it fall back to the default tone (FK is ON DELETE SET NULL).
  await rest(`toolbox_sounds?id=eq.${id}`, { method: 'DELETE' });
  await removeObjects([rows[0].storage_path]);
  await pokePhone();
  return { deleted: id };
}

// ---------- ring now ----------

async function pruneCommands() {
  await rest(`toolbox_commands?expires_at=lt.${encodeURIComponent(new Date(Date.now() - 86_400_000).toISOString())}`, { method: 'DELETE' });
}

export async function ring({ volume = 100, sound_id = null, override_dnd = true, max_minutes = 10, reason = 'agent' } = {}) {
  const v = Number(volume);
  const m = Number(max_minutes);
  if (!Number.isInteger(v) || v < 0 || v > 100) throw new HttpError(400, 'volume must be 0-100');
  if (!Number.isInteger(m) || m < 1 || m > 30) throw new HttpError(400, 'max_minutes must be 1-30');
  await assertSound(sound_id);
  await pruneCommands();
  const [cmd] = await rest('toolbox_commands', {
    method: 'POST',
    body: {
      type: 'ring',
      payload: { volume: v, sound_id, override_dnd: Boolean(override_dnd), max_minutes: m, reason: String(reason).slice(0, 80) },
      expires_at: new Date(Date.now() + 5 * 60_000).toISOString(),
    },
    prefer: 'return=representation',
  });
  await pokePhone();
  return { queued: true, command_id: cmd.id, note: 'The phone rings within seconds if it is online. Requests expire after 5 minutes.' };
}

export async function stopRinging() {
  const [cmd] = await rest('toolbox_commands', {
    method: 'POST',
    body: { type: 'stop', payload: {}, expires_at: new Date(Date.now() + 5 * 60_000).toISOString() },
    prefer: 'return=representation',
  });
  await pokePhone();
  return { queued: true, command_id: cmd.id };
}

// ---------- phone ----------

export async function phoneStatus() {
  const d = await device();
  return {
    paired: Boolean(d.device_token_hash),
    timezone: d.timezone || null,
    app_version: d.app_version || null,
    last_seen_at: d.last_seen_at || null,
    note: 'Repeating alarms use the phone\'s local time. One-time alarms (fire_at) are exact instants.',
  };
}

export async function createPairingLink(origin, minutes = 30) {
  const ttl = Number(minutes);
  if (!Number.isInteger(ttl) || ttl < 5 || ttl > 1440) throw new HttpError(400, 'expires_in_minutes must be 5-1440');
  const code = randomBytes(18).toString('base64url');
  await rest('toolbox_device?id=eq.1', {
    method: 'PATCH',
    body: { pair_code_hash: sha256(code), pair_code_expires_at: new Date(Date.now() + ttl * 60_000).toISOString() },
  });
  return { link: `${origin}/pair#${code}`, expires_in_minutes: ttl, note: 'Open the link on the phone. It works once.' };
}

export async function pairDevice(code) {
  const d = await device();
  const valid = d.pair_code_hash && Date.parse(d.pair_code_expires_at) > Date.now() && sameSecret(sha256(String(code || '')), d.pair_code_hash);
  if (!valid) throw new HttpError(401, 'this pairing link is invalid or expired. Ask for a new one.');
  const token = randomBytes(32).toString('base64url');
  await rest('toolbox_device?id=eq.1', {
    method: 'PATCH',
    body: { device_token_hash: sha256(token), pair_code_hash: null, pair_code_expires_at: null },
  });
  return { token };
}

export async function authAgent(token) {
  const { agent_token_hash: hash } = await deviceSecrets();
  if (!hash || !sameSecret(sha256(token || ''), hash)) throw new HttpError(401, 'missing or wrong agent token');
}

export async function authDevice(token) {
  const d = await device();
  if (!d.device_token_hash || !sameSecret(sha256(token || ''), d.device_token_hash)) {
    throw new HttpError(401, 'device is not paired');
  }
}

/** Why the phone's report changes how calendar alarms are planned, or null. */
export function phoneChange(before, patch) {
  if (patch.app_version && patch.app_version !== before.app_version) return `app updated to ${patch.app_version}`;
  if (patch.timezone && patch.timezone !== before.timezone) return `phone time zone now ${patch.timezone}`;
  return null;
}

/**
 * Everything the phone needs in one call: alarms, sound URLs, pending commands.
 * onPhoneChanged(reason) is called when the phone reports a new app version or time
 * zone, since calendar alarms are planned from both.
 */
export async function deviceSync({ after = 0, timezone, appVersion, onPhoneChanged }) {
  const patch = { last_seen_at: new Date().toISOString() };
  if (timezone) patch.timezone = String(timezone).slice(0, 64);
  if (appVersion) patch.app_version = String(appVersion).slice(0, 32);
  if (onPhoneChanged && (patch.timezone || patch.app_version)) {
    const reason = phoneChange(await device(), patch);
    if (reason) onPhoneChanged(reason);
  }
  const cursor = Number.isInteger(Number(after)) ? Number(after) : 0;
  const [, alarms, sounds, commands] = await Promise.all([
    rest('toolbox_device?id=eq.1', { method: 'PATCH', body: patch }),
    rest('toolbox_alarms?select=*&order=created_at'),
    rest('toolbox_sounds?select=*&order=created_at'),
    rest(`toolbox_commands?id=gt.${cursor}&expires_at=gt.${encodeURIComponent(new Date().toISOString())}&select=*&order=id`),
  ]);
  const urls = await signUrls(sounds.map((s) => s.storage_path), 6 * 3600);
  const lastCommand = await rest('toolbox_commands?select=id&order=id.desc&limit=1');
  return {
    server_time: new Date().toISOString(),
    alarms: alarms.map((r) => present(r, null)),
    sounds: sounds.map((s) => ({ ...presentSound(s), url: urls[s.storage_path] ?? null })),
    commands: commands.map((c) => ({ id: c.id, type: c.type, payload: c.payload, created_at: c.created_at })),
    command_cursor: Math.max(cursor, lastCommand[0]?.id ?? 0),
    realtime: await realtimeConfig(),
  };
}
