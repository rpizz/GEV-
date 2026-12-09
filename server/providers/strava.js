import crypto from 'node:crypto';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { decodePolyline } from '../../src/data/placeBoundaries.js';
import { admitSameSite } from './common/same-site.js';

const AUTHORIZE_URL = 'https://www.strava.com/oauth/authorize';
const TOKEN_URL = 'https://www.strava.com/api/v3/oauth/token';
const API_ROOT = 'https://www.strava.com/api/v3';
const STATE_TTL_MS = 10 * 60 * 1000;
const ACTIVITY_LIMIT = 10;
const RIDE_LIMITS = new Map([
  ['1', 1],
  ['10', 10],
  ['100', 100],
  ['all', Infinity],
]);

export async function listRideRoutes(limit, getPage) {
  const rides = [];
  for (let page = 1; rides.length < limit; page++) {
    const activities = await getPage(page);
    if (!Array.isArray(activities))
      throw new Error('Invalid Strava activity list');
    if (!activities.length) break;
    for (const activity of activities) {
      const type = activity.sport_type || activity.type || '';
      if (!type.endsWith('Ride') && !['Handcycle', 'Velomobile'].includes(type))
        continue;
      const encoded = activity.map?.summary_polyline;
      if (typeof encoded !== 'string' || !encoded) continue;
      // The decoder returns axes in encoded order; Strava encodes latitude first.
      const points = decodePolyline(encoded).filter(
        ([lat, lon]) => Math.abs(lat) <= 90 && Math.abs(lon) <= 180,
      );
      if (points.length < 2) continue;
      rides.push({
        id: String(activity.id),
        name: String(activity.name || 'Activity'),
        type,
        startDate: activity.start_date || null,
        distance: Number(activity.distance) || 0,
        elapsedTime: Number(activity.elapsed_time) || 0,
        points,
        url: `https://www.strava.com/activities/${activity.id}`,
      });
      if (rides.length === limit) break;
    }
  }
  return rides;
}

const json = (res, status, payload) => {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify(payload));
};

function credentials() {
  return {
    clientId: String(process.env.STRAVA_CLIENT_ID || '').trim(),
    clientSecret: String(process.env.STRAVA_CLIENT_SECRET || '').trim(),
  };
}

function cacheFile(sourceRoot) {
  return path.join(sourceRoot, '.gev-cache', 'strava-auth.json');
}

async function readAuth(sourceRoot) {
  try {
    const value = JSON.parse(await fsp.readFile(cacheFile(sourceRoot), 'utf8'));
    return value?.refresh_token && value?.access_token ? value : null;
  } catch (error) {
    if (error?.code === 'ENOENT' || error instanceof SyntaxError) return null;
    throw error;
  }
}

async function writeAuth(sourceRoot, value) {
  const target = cacheFile(sourceRoot);
  await fsp.mkdir(path.dirname(target), { recursive: true });
  const temporary = `${target}.${process.pid}.tmp`;
  await fsp.writeFile(temporary, `${JSON.stringify(value, null, 2)}\n`, {
    encoding: 'utf8',
    mode: 0o600,
  });
  await fsp.rename(temporary, target);
}

async function tokenRequest(parameters, fetchImpl) {
  const response = await fetchImpl(TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(parameters),
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok)
    throw Object.assign(
      new Error(payload?.message || `Strava OAuth HTTP ${response.status}`),
      {
        status: response.status,
      },
    );
  return payload;
}

async function accessToken(sourceRoot, fetchImpl) {
  let auth = await readAuth(sourceRoot);
  if (!auth) return null;
  if (Number(auth.expires_at) * 1000 > Date.now() + 60_000)
    return auth.access_token;
  const { clientId, clientSecret } = credentials();
  const refreshed = await tokenRequest(
    {
      client_id: clientId,
      client_secret: clientSecret,
      grant_type: 'refresh_token',
      refresh_token: auth.refresh_token,
    },
    fetchImpl,
  );
  auth = { ...auth, ...refreshed, athlete: refreshed.athlete || auth.athlete };
  await writeAuth(sourceRoot, auth);
  return auth.access_token;
}

async function stravaGet(endpoint, token, fetchImpl, signal) {
  const response = await fetchImpl(`${API_ROOT}${endpoint}`, {
    headers: { Authorization: `Bearer ${token}` },
    signal,
  });
  const payload = await response.json().catch(() => null);
  if (!response.ok)
    throw Object.assign(
      new Error(payload?.message || `Strava HTTP ${response.status}`),
      {
        status: response.status,
      },
    );
  return payload;
}

function redirectUri(req) {
  const configured = String(process.env.STRAVA_REDIRECT_URI || '').trim();
  if (configured) return configured;
  const protocol = req.socket?.encrypted ? 'https' : 'http';
  return `${protocol}://${req.headers.host}/api/strava/callback`;
}

function publicAthlete(athlete) {
  if (!athlete) return null;
  return {
    id: athlete.id,
    firstname: athlete.firstname || '',
    lastname: athlete.lastname || '',
    profile: athlete.profile_medium || athlete.profile || '',
  };
}

function callbackPage(res, ok, message) {
  res.statusCode = ok ? 200 : 400;
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  const text = String(message).replace(
    /[&<>"']/g,
    (character) =>
      ({
        '&': '&amp;',
        '<': '&lt;',
        '>': '&gt;',
        '"': '&quot;',
        "'": '&#39;',
      })[character],
  );
  res.end(
    `<!doctype html><meta charset="utf-8"><title>Strava</title><style>body{font:16px system-ui;background:#10151c;color:#eef;padding:3rem}strong{color:#fc4c02}</style><strong>${ok ? 'Strava connected' : 'Strava connection failed'}</strong><p>${text}</p><p>You may close this window.</p>`,
  );
}

export function stravaProxy({
  sourceRoot = process.cwd(),
  fetchImpl = globalThis.fetch,
} = {}) {
  const states = new Map();

  async function handler(req, res) {
    const url = new URL(req.url || '/', 'http://localhost');
    const route = url.pathname.replace(/\/+$/, '') || '/';
    const { clientId, clientSecret } = credentials();
    const configured = Boolean(clientId && clientSecret);
    try {
      if (route === '/status' && req.method === 'GET') {
        const auth = configured ? await readAuth(sourceRoot) : null;
        return json(res, 200, {
          configured,
          connected: Boolean(auth),
          athlete: publicAthlete(auth?.athlete),
        });
      }
      if (route === '/authorize' && req.method === 'GET') {
        if (!configured)
          return json(res, 503, {
            error: 'Strava credentials are not configured',
          });
        const state = crypto.randomBytes(24).toString('hex');
        const callback = redirectUri(req);
        states.set(state, { callback, expires: Date.now() + STATE_TTL_MS });
        const target = new URL(AUTHORIZE_URL);
        target.search = new URLSearchParams({
          client_id: clientId,
          redirect_uri: callback,
          response_type: 'code',
          approval_prompt: 'auto',
          scope: 'activity:read_all',
          state,
        });
        res.statusCode = 302;
        res.setHeader('Location', target.toString());
        res.setHeader('Cache-Control', 'no-store');
        return res.end();
      }
      if (route === '/callback' && req.method === 'GET') {
        const state = states.get(url.searchParams.get('state'));
        states.delete(url.searchParams.get('state'));
        if (!state || state.expires < Date.now())
          return callbackPage(
            res,
            false,
            'The sign-in request expired. Please try again.',
          );
        if (url.searchParams.get('error'))
          return callbackPage(res, false, 'Authorization was cancelled.');
        const code = url.searchParams.get('code');
        if (!code)
          return callbackPage(
            res,
            false,
            'Strava did not return an authorization code.',
          );
        const auth = await tokenRequest(
          {
            client_id: clientId,
            client_secret: clientSecret,
            code,
            grant_type: 'authorization_code',
          },
          fetchImpl,
        );
        await writeAuth(sourceRoot, auth);
        return callbackPage(
          res,
          true,
          'You can return to God’s Eye View and press Refresh.',
        );
      }
      if (route === '/activities' && req.method === 'GET') {
        const range = url.searchParams.get('rides');
        if (range !== null && !RIDE_LIMITS.has(range))
          return json(res, 400, { error: 'Invalid ride range' });
        if (!configured) return json(res, 503, { error: 'not_configured' });
        const token = await accessToken(sourceRoot, fetchImpl);
        if (!token) return json(res, 401, { error: 'not_connected' });
        if (range !== null) {
          const controller = new AbortController();
          const cancel = () => controller.abort();
          res.once('close', cancel);
          try {
            const activities = await listRideRoutes(
              RIDE_LIMITS.get(range),
              (page) =>
                stravaGet(
                  `/athlete/activities?per_page=200&page=${page}`,
                  token,
                  fetchImpl,
                  controller.signal,
                ),
            );
            return json(res, 200, { activities });
          } catch (error) {
            if (!controller.signal.aborted) throw error;
            return;
          } finally {
            res.off('close', cancel);
          }
        }
        const activities = await stravaGet(
          `/athlete/activities?per_page=${ACTIVITY_LIMIT}&page=1`,
          token,
          fetchImpl,
        );
        const tracks = await Promise.all(
          activities.map(async (activity) => {
            const streams = await stravaGet(
              `/activities/${encodeURIComponent(activity.id)}/streams?keys=latlng&key_by_type=true`,
              token,
              fetchImpl,
            );
            const points = Array.isArray(streams?.latlng?.data)
              ? streams.latlng.data.filter(
                  (point) => Array.isArray(point) && point.length === 2,
                )
              : [];
            return {
              id: String(activity.id),
              name: String(activity.name || 'Activity'),
              type: String(activity.sport_type || activity.type || 'Activity'),
              startDate: activity.start_date || null,
              distance: Number(activity.distance) || 0,
              elapsedTime: Number(activity.elapsed_time) || 0,
              points,
              url: `https://www.strava.com/activities/${activity.id}`,
            };
          }),
        );
        return json(res, 200, {
          activities: tracks.filter((track) => track.points.length > 1),
        });
      }
      if (route === '/disconnect' && req.method === 'POST') {
        await fsp.rm(cacheFile(sourceRoot), { force: true });
        return json(res, 200, { connected: false });
      }
      return json(res, 404, { error: 'Not found' });
    } catch (error) {
      console.warn('[Strava]', error?.message || error);
      return json(res, error?.status === 401 ? 401 : 502, {
        error: error?.message || 'Strava request failed',
      });
    }
  }

  const install = (middlewares) => {
    middlewares.use('/api/strava', (req, res) => {
      // The OAuth provider returns through a cross-site top-level navigation.
      // Its short-lived, single-use state token is the callback's CSRF gate;
      // every app-initiated route keeps the stricter same-site request gate.
      const pathname = new URL(req.url || '/', 'http://localhost').pathname;
      if (pathname !== '/callback' && admitSameSite(req, res)) return;
      return handler(req, res);
    });
  };
  return {
    name: 'strava-proxy',
    configureServer: (server) => install(server.middlewares),
    configurePreviewServer: (server) => install(server.middlewares),
  };
}
