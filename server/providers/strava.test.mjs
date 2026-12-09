import assert from 'node:assert/strict';
import test from 'node:test';
import { listRideRoutes } from './strava.js';

test('ride ranges skip other sports and continue past a short activity page', async () => {
  const map = { summary_polyline: '_p~iF~ps|U_ulLnnqC' };
  const pages = [
    [
      { id: 1, sport_type: 'Run', map },
      { id: 2, sport_type: 'Ride' },
    ],
    [{ id: 3, sport_type: 'GravelRide', map }],
    [{ id: 4, type: 'Ride', map }],
    [],
  ];
  const calls = [];
  const getPage = async (page) => {
    calls.push(page);
    return pages[page - 1];
  };
  const recent = await listRideRoutes(1, getPage);
  assert.deepEqual(calls, [1, 2]);
  assert.deepEqual(recent[0].points, [
    [38.5, -120.2],
    [40.7, -120.95],
  ]);
  calls.length = 0;
  const all = await listRideRoutes(Infinity, getPage);
  assert.deepEqual(calls, [1, 2, 3, 4]);
  assert.deepEqual(
    all.map(({ id }) => id),
    ['3', '4'],
  );
});
