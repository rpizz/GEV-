import * as Cesium from 'cesium';

// Portable layer: English data is translated at the presentation boundary.
const msg = (text) => text;
const STRAVA_ORANGE = Cesium.Color.fromCssColorString('#fc4c02');
const escapeHtml = (value) =>
  String(value).replace(
    /[&<>"']/g,
    (character) =>
      ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[
        character
      ],
  );

export function createStravaLayer({ source } = {}) {
  if (
    typeof source?.getActivities !== 'function' ||
    typeof source?.getStatus !== 'function'
  )
    throw new TypeError('Strava requires an activity source');
  let dataSource = null;
  let enabled = false;
  let request = null;
  let count = 0;
  let error = null;
  let status = { configured: false, connected: false, athlete: null };
  let panel = null;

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
    if (!enabled || !dataSource) return false;
    request?.abort();
    const current = new AbortController();
    request = current;
    try {
      status = await source.getStatus({ signal: current.signal });
      if (!status.connected) {
        dataSource.entities.removeAll();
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
      const payload = await source.getActivities({ signal: current.signal });
      if (current.signal.aborted || request !== current || !enabled)
        return false;
      dataSource.entities.removeAll();
      for (const activity of payload.activities || []) {
        const positions = activity.points.map(([lat, lon]) =>
          Cesium.Cartesian3.fromDegrees(Number(lon), Number(lat)),
        );
        if (positions.length < 2) continue;
        dataSource.entities.add({
          id: `strava:${activity.id}`,
          name: activity.name,
          description: `<p>${escapeHtml(activity.type)}</p><p><a href="${escapeHtml(activity.url)}" target="_blank" rel="noopener noreferrer">View on Strava</a></p>`,
          polyline: {
            positions,
            width: 4,
            material: new Cesium.PolylineGlowMaterialProperty({
              color: STRAVA_ORANGE.withAlpha(0.95),
              glowPower: 0.2,
            }),
            clampToGround: true,
          },
          properties: {
            type: activity.type,
            distance: activity.distance,
            elapsedTime: activity.elapsedTime,
            startDate: activity.startDate,
            stravaUrl: activity.url,
          },
        });
      }
      count = dataSource.entities.values.length;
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
      dataSource = new Cesium.CustomDataSource('strava-activities');
      dataSource.show = false;
      viewer.dataSources.add(dataSource);
    },
    enable() {
      enabled = true;
      dataSource.show = true;
    },
    disable() {
      enabled = false;
      request?.abort();
      request = null;
      if (dataSource) dataSource.show = false;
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
      if (status.connected)
        chips.push({
          id: 'refresh',
          label: msg('REFRESH'),
          onClick: () => void load(),
        });
      const athlete = status.athlete
        ? `${status.athlete.firstname} ${status.athlete.lastname}`.trim()
        : '';
      return {
        chips,
        info: athlete ? `Connected as ${athlete} · last 10 activities` : error,
      };
    },
    destroy(viewer) {
      request?.abort();
      if (dataSource) viewer.dataSources.remove(dataSource, true);
      dataSource = null;
      panel = null;
      enabled = false;
    },
  };
}

export { createStravaSource } from './source.js';
