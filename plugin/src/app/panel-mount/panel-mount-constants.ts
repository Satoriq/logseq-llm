import { PANEL_ROOT_ID } from '../../shared/dom/panel-root-constants.ts';
import type { PanelSide } from '../../contracts/plugin-contracts';

export const PANEL_MOUNT_SELECTOR = {
  container: '#app-container',
} as const;

export const PANEL_MOUNT_ID = PANEL_ROOT_ID;

export const PANEL_MOUNT_CLASS = {
  resizeHandle: 'lsai-resize',
  hidden: 'lsai-hidden',
  openRight: 'lsai-open-right',
} as const;

export const PANEL_MOUNT_STYLE = {
  size: '--lsai-size',
  pageOffset: '--lsai-panel-size',
} as const;

export const PANEL_MOUNT_TEXT = {
  landmark: 'Logseq AI',
  resizeHandle: 'Drag to resize',
} as const;

export const PANEL_MOUNT_ROLE = { landmark: 'complementary' } as const;

export const PANEL_MOUNT_LAYOUT = {
  minimumSizePx: 260,
  sideMaximumFraction: 0.8,
  horizontalMaximumFraction: 0.85,
} as const;

export type PanelResizeOptions = {
  side: PanelSide;
  initialSize: number;
  initialX: number;
  initialY: number;
  currentX: number;
  currentY: number;
  viewportWidth: number;
  viewportHeight: number;
};

export function panelSideClass(side: PanelSide): string {
  return `lsai-side-${side}`;
}

function resizeDelta(side: PanelSide, horizontalDelta: number, verticalDelta: number): number {
  switch (side) {
    case 'right':
      return -horizontalDelta;
    case 'left':
      return horizontalDelta;
    case 'top':
      return verticalDelta;
    case 'bottom':
      return -verticalDelta;
  }
}

function panelMaximumSize(side: PanelSide, viewportWidth: number, viewportHeight: number): number {
  return side === 'left' || side === 'right'
    ? viewportWidth * PANEL_MOUNT_LAYOUT.sideMaximumFraction
    : viewportHeight * PANEL_MOUNT_LAYOUT.horizontalMaximumFraction;
}

/** Calculates the size from the panel's inner-edge drag direction and viewport bounds. */
export function panelResizeSize(options: PanelResizeOptions): number {
  const horizontalDelta = options.currentX - options.initialX;
  const verticalDelta = options.currentY - options.initialY;
  const delta = resizeDelta(options.side, horizontalDelta, verticalDelta);
  const maximum = panelMaximumSize(options.side, options.viewportWidth, options.viewportHeight);
  return Math.round(Math.max(PANEL_MOUNT_LAYOUT.minimumSizePx, Math.min(maximum, options.initialSize + delta)));
}
