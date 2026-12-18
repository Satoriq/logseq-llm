import assert from 'node:assert/strict';
import { test } from 'node:test';
import { panelResizeSize } from '../src/app/panel-mount/panel-mount-constants.ts';

const BASE_RESIZE = {
  initialSize: 400,
  initialX: 100,
  initialY: 200,
  viewportWidth: 1_000,
  viewportHeight: 800,
} as const;

test('panel resize follows the dragged inner edge for every panel side', () => {
  assert.equal(panelResizeSize({ ...BASE_RESIZE, side: 'right', currentX: 160, currentY: 200 }), 340);
  assert.equal(panelResizeSize({ ...BASE_RESIZE, side: 'left', currentX: 160, currentY: 200 }), 460);
  assert.equal(panelResizeSize({ ...BASE_RESIZE, side: 'top', currentX: 100, currentY: 250 }), 450);
  assert.equal(panelResizeSize({ ...BASE_RESIZE, side: 'bottom', currentX: 100, currentY: 150 }), 450);
});

test('panel resize stays within the existing minimum and viewport-relative maximum', () => {
  assert.equal(panelResizeSize({ ...BASE_RESIZE, side: 'left', currentX: -200, currentY: 200 }), 260);
  assert.equal(panelResizeSize({ ...BASE_RESIZE, side: 'top', initialSize: 1_000, currentX: 100, currentY: 200 }), 680);
});
