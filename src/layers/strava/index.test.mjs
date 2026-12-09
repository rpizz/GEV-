import assert from 'node:assert/strict';
import test from 'node:test';
import { createStravaLayer } from './index.js';

function viewerFixture() {
  return {
    dataSources: {
      add() {},
      remove() {},
    },
  };
}

test('an authorized-but-disconnected Strava layer enables cleanly and offers OAuth', async () => {
  const layer = createStravaLayer({
    source: {
      authorizeUrl: '/api/strava/authorize',
      getStatus: async () => ({ configured: true, connected: false }),
      getActivities: async () => {
        throw new Error('activities must wait for OAuth');
      },
    },
  });
  const viewer = viewerFixture();
  layer.init(viewer);
  layer.enable(viewer);
  assert.equal(await layer.update(viewer), true);
  assert.match(layer.getStats().error, /Connect your Strava account/);
  assert.deepEqual(
    layer.getRowControls().chips.map(({ id }) => id),
    ['connect'],
  );
  layer.destroy(viewer);
});

test('a transient Strava refusal stays enabled with a retryable error', async () => {
  const layer = createStravaLayer({
    source: {
      authorizeUrl: '/api/strava/authorize',
      getStatus: async () => ({ configured: true, connected: true }),
      getActivities: async () => {
        throw new Error('Strava HTTP 503');
      },
    },
  });
  const viewer = viewerFixture();
  layer.init(viewer);
  layer.enable(viewer);
  assert.equal(await layer.update(viewer), true);
  assert.equal(layer.getStats().error, 'Strava HTTP 503');
  layer.destroy(viewer);
});

