import assert from 'node:assert/strict';
import test from 'node:test';
import {
  getFlowOrigin,
  getGrabOffset,
  isMobilePortraitViewport,
  MOBILE_PORTRAIT_MAX_WIDTH,
  placeCard,
} from '../src/card-placement.ts';

test('free placement preserves arbitrary coordinates and clamps within narrow walls', () => {
  const point = { x: 137, y: 851 };
  assert.deepEqual(placeCard(point, 90), { x: 90, y: 851 });
  assert.deepEqual(placeCard(point, 510), point);
  assert.deepEqual(placeCard({ x: -10, y: -8 }, 0), { x: 0, y: 0 });
});

test('isMobilePortraitViewport toggles flow-only mode at the mobile portrait breakpoint', () => {
  assert.equal(isMobilePortraitViewport(360), true);
  assert.equal(isMobilePortraitViewport(390), true);
  assert.equal(isMobilePortraitViewport(MOBILE_PORTRAIT_MAX_WIDTH), true);
  assert.equal(isMobilePortraitViewport(MOBILE_PORTRAIT_MAX_WIDTH + 1), false);
  assert.equal(isMobilePortraitViewport(1280), false);
});

test('getGrabOffset maps pointer position proportionally onto preview card and clamps edges', () => {
  const slot = { left: 1000, top: 600, width: 132, height: 92 };
  const preview = { width: 228, height: 122 };

  assert.deepEqual(getGrabOffset({ x: 1066, y: 646 }, slot, preview), { x: 114, y: 61 });
  assert.deepEqual(getGrabOffset({ x: 1000, y: 600 }, slot, preview), { x: 34, y: 18 });
  assert.deepEqual(getGrabOffset({ x: 1132, y: 692 }, slot, preview), { x: 194, y: 104 });
  assert.deepEqual(getGrabOffset({ x: 50, y: 50 }, { left: 0, top: 0, width: 0, height: 0 }, preview), {
    x: 114,
    y: 61,
  });
});

test('getFlowOrigin derives natural grid origin from current offset and inline left/top without resetting layout', () => {
  assert.deepEqual(getFlowOrigin({ x: 300, y: 180 }, '', ''), { x: 300, y: 180 });
  assert.deepEqual(getFlowOrigin({ x: 342.5, y: 420 }, '42.5px', '240px'), { x: 300, y: 180 });
  assert.deepEqual(getFlowOrigin({ x: 180, y: 129.75 }, '-120px', '-50.25px'), { x: 300, y: 180 });
  assert.deepEqual(getFlowOrigin({ x: 300, y: 180 }, 'auto', ''), { x: 300, y: 180 });
});
