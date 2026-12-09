export function createStravaSource({
  fetchImpl = (...args) => globalThis.fetch(...args),
} = {}) {
  async function request(path, options) {
    const response = await fetchImpl(`/api/strava${path}`, options);
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) {
      const error = new Error(
        payload.error || `Strava HTTP ${response.status}`,
      );
      error.status = response.status;
      error.code = payload.error;
      throw error;
    }
    return payload;
  }
  return Object.freeze({
    getStatus: ({ signal } = {}) => request('/status', { signal }),
    getActivities: ({ signal, rides } = {}) =>
      request(
        rides
          ? `/activities?rides=${encodeURIComponent(rides)}`
          : '/activities',
        { signal },
      ),
    authorizeUrl: '/api/strava/authorize',
  });
}
