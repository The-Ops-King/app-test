import { HttpError } from './http.js';

const BASE = 'https://backend.composio.dev/api/v3';

function apiKey() {
  const key = process.env.COMPOSIO_API_KEY;
  if (!key) throw new HttpError(500, 'server is missing COMPOSIO_API_KEY');
  return key;
}

async function call(path, { method = 'GET', body } = {}) {
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: { 'x-api-key': apiKey(), 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    // keep text for the error
  }
  if (!res.ok) {
    const detail = json?.error?.message || json?.message || text.slice(0, 300);
    throw new HttpError(502, `Composio ${method} ${path.split('?')[0]} failed (${res.status}): ${detail}`);
  }
  return json;
}

/** Active Google Calendar connections: [{ id, user_id }]. */
export async function calendarAccounts() {
  const out = [];
  let cursor = null;
  for (let page = 0; page < 10; page++) {
    const q = new URLSearchParams({ toolkit_slugs: 'googlecalendar', statuses: 'ACTIVE', limit: '100' });
    if (cursor) q.set('cursor', cursor);
    const res = await call(`/connected_accounts?${q}`);
    for (const a of res?.items ?? []) out.push({ id: a.id, user_id: a.user_id });
    cursor = res?.next_cursor;
    if (!cursor) break;
  }
  return out;
}

/** For error messages: which toolkits this key can see any active connection for. */
export async function visibleToolkits() {
  const res = await call('/connected_accounts?statuses=ACTIVE&limit=100');
  return [...new Set((res?.items ?? []).map((a) => a.toolkit?.slug).filter(Boolean))];
}

/** Runs one Composio tool for one connected account and returns its data. */
export async function execute(slug, account, args) {
  const res = await call(`/tools/execute/${slug}`, {
    method: 'POST',
    body: { connected_account_id: account.id, user_id: account.user_id, arguments: args },
  });
  if (!res?.successful) {
    throw new HttpError(502, `Composio ${slug} failed: ${String(res?.error || 'unknown error').slice(0, 300)}`);
  }
  return res.data ?? {};
}
