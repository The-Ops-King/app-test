import { HttpError, bearer, jsonBody, rawBody, sameSecret, sendJson } from '../lib/http.js';
import { waitUntil } from '@vercel/functions';
import { calendarStatus, fullSync, handleNotification, runSync } from '../lib/calendarSync.js';
import { handleMcp } from '../lib/mcp.js';
import { PAIR_PAGE } from '../lib/pairPage.js';
import { MAX_SOUND_BYTES } from '../lib/sounds.js';
import * as svc from '../lib/service.js';

function origin(req) {
  const proto = req.headers['x-forwarded-proto'] || 'https';
  return `${proto}://${req.headers['x-forwarded-host'] || req.headers.host}`;
}

const requireAgent = (req) => svc.authAgent(bearer(req));

async function soundUpload(req, url) {
  const type = String(req.headers['content-type'] || '');
  if (type.startsWith('application/json')) {
    const { name, url: src } = await jsonBody(req);
    return svc.addSoundFromUrl(name, src);
  }
  // Raw bytes: curl --data-binary @alarm.mp3 -H "Content-Type: audio/mpeg" ".../api/sounds?name=Wake%20up"
  const bytes = await rawBody(req, MAX_SOUND_BYTES);
  return svc.addSound(url.searchParams.get('name'), bytes);
}

async function route(req, res) {
  const url = new URL(req.url, 'http://x');
  const path = url.pathname.replace(/\/+$/, '') || '/';
  const m = req.method;
  let match;

  if (path === '/pair' && m === 'GET') {
    res.statusCode = 200;
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Referrer-Policy', 'no-referrer');
    return res.end(PAIR_PAGE);
  }
  if (path === '/api/health') return sendJson(res, 200, { ok: true });

  // ---- calendar sync ----
  // Google's change notices. Authenticated by the per-channel token Google echoes back.
  if (path === '/api/calendar/notify' && m === 'POST') return sendJson(res, 200, await handleNotification(req.headers));
  // Vercel Cron (daily, 5:00 Arizona). Vercel sends CRON_SECRET as a bearer token.
  if (path === '/api/cron/calendar' && m === 'GET') {
    if (!sameSecret(bearer(req), process.env.CRON_SECRET)) throw new HttpError(401, 'not allowed');
    return sendJson(res, 200, await fullSync('daily 5 AM run'));
  }

  // ---- phone ----
  if (path === '/api/device/pair' && m === 'POST') return sendJson(res, 200, await svc.pairDevice((await jsonBody(req)).code));
  if (path.startsWith('/api/device/')) {
    await svc.authDevice(bearer(req));
    if (path === '/api/device/sync' && m === 'GET') {
      return sendJson(res, 200, await svc.deviceSync({
        after: url.searchParams.get('after') ?? 0,
        timezone: req.headers['x-device-timezone'],
        appVersion: req.headers['x-app-version'],
        // Re-plan calendar alarms after the response, e.g. repeating alarms once the app
        // can skip dates. The sync pokes the phone when it's done.
        onPhoneChanged: (reason) => waitUntil(runSync(reason).catch((e) => console.error('calendar sync failed:', e.message))),
      }));
    }
    if (path === '/api/device/alarms' && m === 'POST') {
      const { id, ...input } = await jsonBody(req);
      return sendJson(res, 201, await svc.createAlarm(input, 'phone', id));
    }
    if ((match = /^\/api\/device\/alarms\/([^/]+)$/.exec(path))) {
      if (m === 'PATCH') return sendJson(res, 200, await svc.updateAlarm(match[1], await jsonBody(req)));
      if (m === 'DELETE') return sendJson(res, 200, await svc.deleteAlarm(match[1]));
    }
    throw new HttpError(404, 'not found');
  }

  // ---- agent ----
  if (path === '/api/mcp') {
    await requireAgent(req);
    if (m !== 'POST') {
      res.statusCode = 405;
      res.setHeader('Allow', 'POST');
      return res.end();
    }
    const out = await handleMcp(await jsonBody(req), { origin: origin(req) });
    if (!out) {
      res.statusCode = 202;
      return res.end();
    }
    return sendJson(res, 200, out);
  }

  await requireAgent(req);
  if (path === '/api/alarms') {
    if (m === 'GET') return sendJson(res, 200, await svc.listAlarms());
    if (m === 'POST') return sendJson(res, 201, await svc.createAlarm(await jsonBody(req), 'agent'));
  }
  if ((match = /^\/api\/alarms\/([^/]+)$/.exec(path))) {
    if (m === 'GET') return sendJson(res, 200, await svc.getAlarm(match[1]));
    if (m === 'PATCH') return sendJson(res, 200, await svc.updateAlarm(match[1], await jsonBody(req)));
    if (m === 'DELETE') return sendJson(res, 200, await svc.deleteAlarm(match[1]));
  }
  if (path === '/api/sounds') {
    if (m === 'GET') return sendJson(res, 200, await svc.listSounds());
    if (m === 'POST') return sendJson(res, 201, await soundUpload(req, url));
  }
  if ((match = /^\/api\/sounds\/([^/]+)$/.exec(path)) && m === 'DELETE') return sendJson(res, 200, await svc.deleteSound(match[1]));
  if (path === '/api/ring' && m === 'POST') return sendJson(res, 200, await svc.ring({ ...(await jsonBody(req)), reason: 'agent' }));
  if (path === '/api/stop' && m === 'POST') return sendJson(res, 200, await svc.stopRinging());
  if (path === '/api/calendar/sync' && m === 'POST') return sendJson(res, 200, await fullSync('manual'));
  if (path === '/api/calendar' && m === 'GET') return sendJson(res, 200, await calendarStatus());
  if (path === '/api/phone' && m === 'GET') return sendJson(res, 200, await svc.phoneStatus());
  if (path === '/api/pairing-link' && m === 'POST') {
    return sendJson(res, 200, await svc.createPairingLink(origin(req), (await jsonBody(req)).expires_in_minutes ?? 30));
  }
  throw new HttpError(404, 'not found');
}

export default async function handler(req, res) {
  try {
    await route(req, res);
  } catch (e) {
    if (e instanceof HttpError) return sendJson(res, e.status, { error: e.message });
    console.error(e);
    return sendJson(res, 500, { error: 'internal error' });
  }
}
