import { fromDegrees } from '../../geo/ellipsoid.js';
import { drawOf } from '../../render/rendererOf.js';

// Portable layer: English data is translated at the presentation boundary.
const msg = (text) => text;
let instances = 0;
const RIDE_RANGES = [
  ['1', msg('Last ride')],
  ['10', msg('Last 10 rides')],
  ['100', msg('Last 100 rides')],
  ['all', msg('All time')],
];

export function createStravaLayer({ source } = {}) {
  if (
    typeof source?.getActivities !== 'function' ||
    typeof source?.getStatus !== 'function'
  )
    throw new TypeError('Strava requires an activity source');
  let routes = null;
  let enabled = false;
  let request = null;
  let count = 0;
  let error = null;
  let status = { configured: false, connected: false, athlete: null };
  let panel = null;
  let rideRange = '10';

  const notify = () => panel?.invalidate?.();
  const connect = () => {
    const popup = globalThis.open?.(
      source.authorizeUrl,
      'gev-strava-oauth',
      'popup,width=720,height=760',
    );
    if (!popup) return;
    const poll = globalThis.setInterval?.(() => {
      if (!popup.closed) return;
      globalThis.clearInterval?.(poll);
      if (enabled) void load();
    }, 500);
  };
  const load = async () => {
    if (!enabled || !routes) return false;
    request?.abort();
    const current = new AbortController();
    request = current;
    try {
      const nextStatus = await source.getStatus({ signal: current.signal });
      if (current.signal.aborted || request !== current || !enabled)
        return false;
      status = nextStatus;
      if (!status.connected) {
        routes.clear();
        count = 0;
        error = status.configured
          ? msg('Connect your Strava account to show activities')
          : msg('Add STRAVA_CLIENT_ID and STRAVA_CLIENT_SECRET, then restart');
        notify();
        // Disconnected is a ready, empty layer state. Returning false here
        // rejects the manager's initial enable transition and removes the row
        // controls before the user can press CONNECT STRAVA.
        return true;
      }
      const payload = await source.getActivities({
        signal: current.signal,
        rides: rideRange,
      });
      if (current.signal.aborted || request !== current || !enabled)
        return false;
      const lines = [];
      for (const activity of payload.activities || []) {
        const positions = activity.points.map(([lat, lon]) =>
          fromDegrees(Number(lon), Number(lat)),
        );
        if (positions.length < 2) continue;
        lines.push({
          id: `strava:${activity.id}`,
          positions,
          widthPx: 4,
          mode: 'draped',
          style: { kind: 'glow', color: '#fc4c02', power: 0.2 },
        });
      }
      routes.set(lines);
      count = lines.length;
      error = null;
      notify();
      return true;
    } catch (failure) {
      if (current.signal.aborted) return false;
      error =
        failure?.code === 'not_connected'
          ? msg('Connect your Strava account to show activities')
          : failure?.message || msg('Strava unavailable');
      notify();
      // Keep the enabled layer and its retry/connect controls available. The
      // error remains visible in stats; lifecycle false is reserved for a
      // cancelled or invalid transition, not an upstream refusal.
      return enabled;
    } finally {
      if (request === current) request = null;
    }
  };

  return {
    id: 'strava',
    name: 'Strava Activities',
    icon: '🏃',
    source: 'Strava',
    updateInterval: 30 * 60 * 1000,
    init(viewer, options = {}) {
      panel = options.panel || null;
      routes = drawOf(viewer).lines({
        id: `strava-activities:${++instances}`,
        clampTo: 'both',
        show: false,
      });
    },
    enable() {
      enabled = true;
      routes.show = true;
    },
    disable() {
      enabled = false;
      request?.abort();
      request = null;
      if (routes) routes.show = false;
    },
    update: load,
    getStats() {
      return { count, error };
    },
    getRowControls() {
      const chips = [];
      if (status.configured && !status.connected) {
        chips.push({
          id: 'connect',
          label: msg('CONNECT STRAVA'),
          onClick: connect,
        });
      }
      if (status.connected) {
        for (const [id, label] of RIDE_RANGES) {
          chips.push({
            id: `rides-${id}`,
            label,
            active: rideRange === id,
            onClick: () => {
              if (rideRange === id) return;
              rideRange = id;
              routes?.clear();
              count = 0;
              error = null;
              notify();
              void load();
            },
          });
        }
        chips.push({
          id: 'refresh',
          label: msg('REFRESH'),
          onClick: () => void load(),
        });
      }
      const athlete = status.athlete
        ? `${status.athlete.firstname} ${status.athlete.lastname}`.trim()
        : '';
      return {
        chips,
        info: error || (athlete ? `Connected as ${athlete}` : ''),
      };
    },
    destroy() {
      request?.abort();
      routes?.dispose();
      routes = null;
      panel = null;
      enabled = false;
    },
  };
}

export { createStravaSource } from './source.js';
