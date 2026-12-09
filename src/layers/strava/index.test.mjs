import assert from 'node:assert/strict';
import test from 'node:test';
import { createStravaLayer } from './index.js';
import { bindFakeDraw } from '../../testSupport/fakeDrawPort.mjs';

function viewerFixture() {
  const viewer = {};
  bindFakeDraw(viewer);
  return viewer;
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

test('a connected layer draws a ride through the application renderer', async () => {
  const viewer = viewerFixture();
  const layer = createStravaLayer({
    source: {
      getStatus: async () => ({ configured: true, connected: true }),
      getActivities: async ({ rides }) => {
        assert.equal(rides, '10');
        return {
          activities: [
            {
              id: '1',
              points: [
                [40, -120],
                [41, -121],
              ],
            },
          ],
        };
      },
    },
  });
  layer.init(viewer);
  layer.enable();
  assert.equal(await layer.update(), true);
  assert.equal(layer.getStats().count, 1);
  assert.deepEqual(
    layer.getRowControls().chips.map(({ id }) => id),
    ['rides-1', 'rides-10', 'rides-100', 'rides-all', 'refresh'],
  );
  layer.destroy();
});
