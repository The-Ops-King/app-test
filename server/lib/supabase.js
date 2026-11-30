import { HttpError } from './http.js';

const env = (name) => {
  const v = process.env[name];
  if (!v) throw new HttpError(500, `server is missing ${name}`);
  return v;
};

export const BUCKET = 'toolbox-sounds';

function headers(extra = {}) {
  return { apikey: env('SUPABASE_SECRET_KEY'), ...extra };
}

/** PostgREST call. Constraint violations come back as 400 so callers see why. */
export async function rest(path, { method = 'GET', body, prefer } = {}) {
  const res = await fetch(`${env('SUPABASE_URL')}/rest/v1/${path}`, {
    method,
    headers: headers({ 'Content-Type': 'application/json', ...(prefer ? { Prefer: prefer } : {}) }),
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  if (!res.ok) {
    let detail = text;
    try {
      const e = JSON.parse(text);
      detail = e.message || text;
      if (['23514', '23502', '22P02', '23503', '22007', '22008'].includes(e.code)) throw new HttpError(400, detail);
      if (e.code === '23505') throw new HttpError(409, detail);
    } catch (err) {
      if (err instanceof HttpError) throw err;
    }
    throw new HttpError(502, `database error: ${detail}`);
  }
  return text ? JSON.parse(text) : null;
}

export async function uploadObject(path, bytes, contentType) {
  const res = await fetch(`${env('SUPABASE_URL')}/storage/v1/object/${BUCKET}/${path}`, {
    method: 'POST',
    headers: headers({ 'Content-Type': contentType, 'x-upsert': 'false' }),
    body: bytes,
  });
  if (!res.ok) throw new HttpError(502, `storage upload failed: ${await res.text()}`);
}

export async function removeObjects(paths) {
  if (!paths.length) return;
  const res = await fetch(`${env('SUPABASE_URL')}/storage/v1/object/${BUCKET}`, {
    method: 'DELETE',
    headers: headers({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({ prefixes: paths }),
  });
  if (!res.ok) throw new HttpError(502, `storage delete failed: ${await res.text()}`);
}

/** Time-limited download URLs for the phone. */
export async function signUrls(paths, expiresIn = 3600) {
  if (!paths.length) return {};
  const res = await fetch(`${env('SUPABASE_URL')}/storage/v1/object/sign/${BUCKET}`, {
    method: 'POST',
    headers: headers({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({ expiresIn, paths }),
  });
  if (!res.ok) throw new HttpError(502, `storage sign failed: ${await res.text()}`);
  const out = {};
  for (const item of await res.json()) {
    if (item.signedURL) out[item.path] = `${env('SUPABASE_URL')}/storage/v1${item.signedURL}`;
  }
  return out;
}

/**
 * Pokes the phone over Supabase Realtime. The message carries no data and the
 * phone treats it only as a hint to call /api/device/sync, so a forged poke on
 * this channel can't make the phone do anything.
 */
let cached = { at: 0, value: null };

/** Agent token hash and Realtime channel, cached briefly per function instance. */
export async function deviceSecrets() {
  if (cached.value && Date.now() - cached.at < 30_000) return cached.value;
  const [row] = await rest('toolbox_device?id=eq.1&select=agent_token_hash,realtime_channel');
  if (!row) throw new HttpError(500, 'toolbox_device row is missing');
  cached = { at: Date.now(), value: row };
  return row;
}

export async function pokePhone() {
  try {
    const { realtime_channel: channel } = await deviceSecrets();
    await fetch(`${env('SUPABASE_URL')}/realtime/v1/api/broadcast`, {
      method: 'POST',
      headers: headers({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ messages: [{ topic: channel, event: 'poke', payload: {} }] }),
    });
  } catch {
    // The phone also syncs on reconnect and every 15 minutes, so a lost poke only delays.
  }
}

export async function realtimeConfig() {
  const host = new URL(env('SUPABASE_URL')).host;
  const { realtime_channel: channel } = await deviceSecrets();
  return {
    url: `wss://${host}/realtime/v1/websocket?apikey=${env('SUPABASE_PUBLISHABLE_KEY')}&vsn=1.0.0`,
    topic: `realtime:${channel}`,
  };
}
