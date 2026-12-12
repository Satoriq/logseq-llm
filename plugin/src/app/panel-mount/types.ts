import type { PanelSide } from '../../contracts/plugin-contracts';

export type Mount = {
  root: HTMLElement;
  setSide: (side: PanelSide, size: number) => void;
  setVisible: (visible: boolean) => void;
  destroy: () => void;
};

export type PanelMountOptions = { side: PanelSide; size: number; onResize: (size: number) => void };
