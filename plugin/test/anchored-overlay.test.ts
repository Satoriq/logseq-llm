import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  anchoredOverlayMaximumHeight,
  anchoredOverlayPosition,
  type AnchoredOverlayBounds,
} from '../src/shared/dom/anchored-overlay.ts';

const HOST_BOUNDS: AnchoredOverlayBounds = { top: 100, bottom: 500, left: 20, width: 400 };

test('an anchored overlay sits above when it has room and aligns with its anchor', () => {
  assert.deepEqual(
    anchoredOverlayPosition({
      hostBounds: HOST_BOUNDS,
      anchorBounds: { top: 350, bottom: 380, left: 120, width: 40 },
      overlaySize: { width: 160, height: 180 },
    }),
    { top: 64, left: 100 },
  );
});

test('an anchored overlay falls below and clamps to the host edge when it cannot fit above', () => {
  assert.deepEqual(
    anchoredOverlayPosition({
      hostBounds: HOST_BOUNDS,
      anchorBounds: { top: 120, bottom: 150, left: 0, width: 40 },
      overlaySize: { width: 200, height: 200 },
    }),
    { top: 56, left: 6 },
  );
});

test('an anchored overlay height reserves matching clearance above and below its anchor', () => {
  assert.equal(
    anchoredOverlayMaximumHeight({
      hostBounds: HOST_BOUNDS,
      anchorBounds: { top: 120, bottom: 150, left: 0, width: 40 },
    }),
    338,
  );
});
