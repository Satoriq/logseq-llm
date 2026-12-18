import { createSvgElement, SVG_ATTRIBUTE } from '../dom/svg.ts';
import type { IconName } from './types';

const ICON_VIEW_BOX = '0 0 24 24';
const ICON_DEFAULT_SIZE_PX = 16;
const ICON_STROKE_WIDTH = 1.8;

export type { IconName } from './types';

/** Line icons on a 24×24 grid. Fixed strings: nothing from a note or a model ever gets here. */
const PATHS = {
  sidebar: 'M3 6a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2zM9 4v16',
  plus: 'M12 5v14M5 12h14',
  search: 'M21 21l-4.3-4.3M11 18a7 7 0 1 1 0-14 7 7 0 0 1 0 14z',
  customize: 'M4 7h9M17 7h3M4 17h3M11 17h9M15 5v4M9 15v4',
  settings:
    'M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z',
  chat: 'M21 11.5a8.4 8.4 0 0 1-12.3 7.4L3 20.5l1.6-5.4A8.4 8.4 0 1 1 21 11.5z',
  close: 'M6 6l12 12M18 6L6 18',
  chevron: 'M7 10l5 5 5-5',
  up: 'M12 19V5M6 11l6-6 6 6',
  stop: 'M7 7h10v10H7z',
  page: 'M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8zM14 3v5h5',
  globe:
    'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM3 12h18M12 3c2.5 2.6 3.8 5.7 3.8 9s-1.3 6.4-3.8 9c-2.5-2.6-3.8-5.7-3.8-9s1.3-6.4 3.8-9z',
  save: 'M12 4v11M7 11l5 5 5-5M5 20h14',
  bolt: 'M13 3 5 13.5h6L10 21l8-10.5h-6z',
  gauge: 'M12 14l3.5-3.5M4.5 18a9 9 0 1 1 15 0',
  copy: 'M9 9h10a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H9a1 1 0 0 1-1-1V10a1 1 0 0 1 1-1zM5 15H4a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v1',
  check: 'M5 12.5l4.5 4.5L19 7.5',
  link: 'M10 13a5 5 0 0 0 7.1.1l2-2a5 5 0 0 0-7.1-7.1l-1.1 1.1M14 11a5 5 0 0 0-7.1-.1l-2 2A5 5 0 0 0 12 20l1.1-1.1M8 12h8',
  list: 'M8 6h12M8 12h12M8 18h12M4 6h.01M4 12h.01M4 18h.01',
  pencil: 'M4 20l1-4L16 5a2 2 0 0 1 3 3L8 19zM14 7l3 3',
  trash: 'M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13',
  mic: 'M12 3a3 3 0 0 0-3 3v6a3 3 0 0 0 6 0V6a3 3 0 0 0-3-3zM19 11a7 7 0 0 1-14 0M12 18v3M8 21h8',
} as const satisfies Record<IconName, string>;

/** A line icon. Decorative: the button or label around it carries the accessible name. */
export function icon(doc: Document, name: IconName, size: number = ICON_DEFAULT_SIZE_PX): SVGSVGElement {
  return createSvgElement(doc, 'svg', {
    attributes: {
      [SVG_ATTRIBUTE.viewBox]: ICON_VIEW_BOX,
      [SVG_ATTRIBUTE.width]: size,
      [SVG_ATTRIBUTE.height]: size,
      [SVG_ATTRIBUTE.fill]: 'none',
      [SVG_ATTRIBUTE.stroke]: 'currentColor',
      [SVG_ATTRIBUTE.strokeWidth]: ICON_STROKE_WIDTH,
      [SVG_ATTRIBUTE.strokeLinecap]: 'round',
      [SVG_ATTRIBUTE.strokeLinejoin]: 'round',
      [SVG_ATTRIBUTE.ariaHidden]: 'true',
    },
    children: [createSvgElement(doc, 'path', { attributes: { [SVG_ATTRIBUTE.d]: PATHS[name] } })],
  });
}
