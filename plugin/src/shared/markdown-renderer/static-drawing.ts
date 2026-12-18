import { SVG_NAMESPACE } from '../dom/svg.ts';

// Rebuild a small set of drawing primitives. Never adopt parsed nodes, styles, IDs or links.
const shapes = new Set([
  'g',
  'path',
  'rect',
  'circle',
  'ellipse',
  'line',
  'polygon',
  'polyline',
  'text',
  'title',
  'desc',
]);
const dimensions = new Set([
  'viewBox',
  'width',
  'height',
  'x',
  'y',
  'x1',
  'y1',
  'x2',
  'y2',
  'cx',
  'cy',
  'r',
  'rx',
  'ry',
  'points',
  'stroke-width',
  'stroke-dasharray',
  'opacity',
  'fill-opacity',
  'stroke-opacity',
  'font-size',
]);
function validAttribute(key: string, value: string): boolean {
  if (dimensions.has(key)) return /^[0-9eE+.,%\s-]+$/.test(value);
  if (key === 'fill' || key === 'stroke') return /^(?:#[0-9a-f]{3,8}|[a-z]+)$/i.test(value);
  if (key === 'd') return /^[MmZzLlHhVvCcSsQqTtAa0-9eE+.,\s-]+$/.test(value);
  if (key === 'transform') return /^(?:(?:translate|scale|rotate|matrix)\([0-9eE+.,\s-]+\)\s*)+$/.test(value);
  return (
    ['stroke-linecap', 'stroke-linejoin', 'fill-rule', 'text-anchor', 'font-weight', 'font-family'].includes(key) &&
    /^[a-z0-9 -]+$/i.test(value)
  );
}

export function staticDrawing(doc: Document, source: string): HTMLElement | null {
  if (source.length > 64000 || /<!|<\?|&(?!(?:amp|lt|gt|quot|apos);)/.test(source)) return null;
  const root = new DOMParser().parseFromString(source, 'application/xml').documentElement;
  if (root.tagName !== 'svg' || root.getElementsByTagName('*').length > 512) return null;
  function copy(node: Element, depth: number): SVGElement | null {
    if (depth > 16 || (depth && !shapes.has(node.tagName))) return null;
    const target = doc.createElementNS(SVG_NAMESPACE, node.tagName);
    for (const attr of Array.from(node.attributes)) {
      if (!depth && attr.name === 'xmlns' && attr.value === SVG_NAMESPACE) continue;
      if (!validAttribute(attr.name, attr.value)) return null;
      target.setAttribute(attr.name, attr.value);
    }
    for (const child of Array.from(node.childNodes)) {
      if (child.nodeType === 3) target.append(child.textContent ?? '');
      else if (child.nodeType === 1) {
        const drawing = copy(child as Element, depth + 1);
        if (!drawing) return null;
        target.append(drawing);
      } else return null;
    }
    return target;
  }
  const drawing = copy(root, 0);
  if (!drawing || !drawing.children.length) return null;
  drawing.setAttribute('role', 'img');
  drawing.setAttribute('aria-label', drawing.querySelector('title')?.textContent || 'Generated drawing');
  const frame = doc.createElement('div');
  frame.className = 'lsai-drawing';
  frame.append(drawing);
  return frame;
}
