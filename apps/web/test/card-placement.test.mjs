import assert from 'node:assert/strict';
import test from 'node:test';
import { placeCard } from '../src/card-placement.ts';

test('free placement preserves arbitrary coordinates and clamps within narrow walls', () => {
  const point = { x: 137, y: 851 };
  assert.deepEqual(placeCard(point, 90), { x: 90, y: 851 });
  assert.deepEqual(placeCard(point, 510), point);
  assert.deepEqual(placeCard({ x: -10, y: -8 }, 0), { x: 0, y: 0 });
});
