import { createStravaLayer } from '../../layers/strava/index.js';

export function createApplicationStrava({ source }) {
  return createStravaLayer({ source });
}
