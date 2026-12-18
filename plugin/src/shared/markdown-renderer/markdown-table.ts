/** A small GFM table reader for model output. Pure: lines in, cells and alignments out. */

export type TableAlignment = 'left' | 'center' | 'right' | null;

const UNESCAPED_TRAILING_PIPE = /(^|[^\\])\|$/u;
/** A separator-row cell such as `:---:`; the groups capture the left and right alignment colons. */
const DIVIDER_CELL = /^(:)?-{3,}(:)?$/u;

/** Splits a GFM table row while leaving escaped pipes and inline-code pipes alone. */
export function tableCells(line: string): string[] | null {
  let source = line.trim();
  if (!source.includes('|')) return null;
  if (source.startsWith('|')) source = source.slice(1);
  if (UNESCAPED_TRAILING_PIPE.test(source)) source = source.slice(0, -1);

  const cells: string[] = [];
  let cell = '';
  let inCode = false;

  for (let index = 0; index < source.length; index += 1) {
    const character = source[index] as string;
    const following = source[index + 1];

    if (character === '\\' && following === '|') {
      cell += '|';
      index += 1;
    } else if (character === '`') {
      inCode = !inCode;
      cell += character;
    } else if (character === '|' && !inCode) {
      cells.push(cell.trim());
      cell = '';
    } else {
      cell += character;
    }
  }

  cells.push(cell.trim());
  return cells;
}

function tableAlignment(cell: string): TableAlignment {
  const match = DIVIDER_CELL.exec(cell.trim());
  if (!match) return null;

  const [, left, right] = match;
  if (left && right) return 'center';
  if (right) return 'right';

  return left ? 'left' : null;
}

export type ParsedTable = { headings: string[]; alignments: TableAlignment[]; rows: string[][]; end: number };

/** Body rows until the first line that is not a table row, each cut or padded to the heading count. */
function tableRows(lines: readonly string[], start: number, width: number): string[][] {
  const rows: string[][] = [];

  for (let row = tableCells(lines[start] ?? ''); row; row = tableCells(lines[start + rows.length] ?? '')) {
    rows.push([...row.slice(0, width), ...Array<string>(Math.max(0, width - row.length)).fill('')]);
  }

  return rows;
}

/**
 * A small GFM table reader. It intentionally needs the separator line, avoiding prose with a pipe.
 * `end` is the first line after the table.
 */
export function tableAt(lines: readonly string[], start: number): ParsedTable | null {
  const headings = tableCells(lines[start] ?? '');
  const divider = tableCells(lines[start + 1] ?? '');
  if (!headings || !divider || headings.length === 0 || headings.length !== divider.length) return null;
  if (!divider.every((cell) => DIVIDER_CELL.test(cell.trim()))) return null;

  const rows = tableRows(lines, start + 2, headings.length);
  return { headings, alignments: divider.map(tableAlignment), rows, end: start + 2 + rows.length };
}
