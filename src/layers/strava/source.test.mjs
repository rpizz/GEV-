import assert from 'node:assert/strict';
import test from 'node:test';
import { createStravaSource } from './source.js';

test('Strava source reads same-origin status and activity routes', async () => {
  const calls = [];
  const source = createStravaSource({
    fetchImpl: async (url, options) => {
      calls.push([url, options]);
      return new Response(
        JSON.stringify(
          url.endsWith('/status')
            ? { configured: true, connected: true }
            : {
                activities: [
                  {
                    id: '1',
                    points: [
                      [1, 2],
                      [3, 4],
                    ],
                  },
                ],
              },
        ),
      );
    },
  });
  const controller = new AbortController();
  assert.equal(
    (await source.getStatus({ signal: controller.signal })).connected,
    true,
  );
  assert.equal(
    (await source.getActivities({ signal: controller.signal })).activities
      .length,
    1,
  );
  assert.deepEqual(
    calls.map(([url]) => url),
    ['/api/strava/status', '/api/strava/activities'],
  );
  assert.equal(source.authorizeUrl, '/api/strava/authorize');
});

test('Strava source preserves server refusal details', async () => {
  const source = createStravaSource({
    fetchImpl: async () =>
      new Response(JSON.stringify({ error: 'not_connected' }), { status: 401 }),
  });
  await assert.rejects(source.getActivities(), (error) => {
    assert.equal(error.status, 401);
    assert.equal(error.code, 'not_connected');
    return true;
  });
});

