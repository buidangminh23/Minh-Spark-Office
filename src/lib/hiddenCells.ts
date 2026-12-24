import type { WorkBook, WorkSheet } from 'xlsx';

export type HiddenLines = { rows: ReadonlySet<number>; columns: ReadonlySet<number> };

const MAX_NAMED_RANGES = 20;
const COLUMN_LETTERS = 26;
const MAX_ROWS = 50_000;
const MAX_COLUMNS = 512;

const flagged = (lines: readonly ({ hidden?: boolean; width?: number; hpt?: number } | undefined)[] | undefined, size: 'width' | 'hpt') => {
  const indexes = new Set<number>();
  lines?.forEach((line, index) => { if (line && (line.hidden || line[size] === 0)) indexes.add(index); });
  return indexes;
};

export const hiddenLines = (sheet: WorkSheet): HiddenLines => ({ rows: flagged(sheet['!rows'], 'hpt'), columns: flagged(sheet['!cols'], 'width') });

const columnName = (index: number): string => (index < 0 ? '' : columnName(Math.floor(index / COLUMN_LETTERS) - 1) + String.fromCharCode(65 + (index % COLUMN_LETTERS)));

function ranges(indexes: Iterable<number>, name: (index: number) => string): string[] {
  const spans: [number, number][] = [];
  for (const index of [...indexes].sort((left, right) => left - right)) {
    const last = spans.at(-1);
    if (last && last[1] + 1 === index) last[1] = index;
    else spans.push([index, index]);
  }
  return spans.map(([from, to]) => `${name(from)}:${name(to)}`);
}

function usedLines(sheet: WorkSheet, hidden: HiddenLines): HiddenLines {
  const rows = new Set<number>();
  const columns = new Set<number>();
  if (!hidden.rows.size && !hidden.columns.size) return { rows, columns };
  for (const [address, cell] of Object.entries(sheet)) {
    const place = /^([A-Z]+)(\d+)$/.exec(address);
    if (!place || ((cell.v === undefined || cell.v === '') && !cell.f)) continue;
    const row = Number(place[2]) - 1;
    const column = [...place[1]].reduce((value, letter) => value * COLUMN_LETTERS + letter.charCodeAt(0) - 64, 0) - 1;
    if (hidden.rows.has(row)) rows.add(row);
    if (hidden.columns.has(column)) columns.add(column);
  }
  return { rows, columns };
}

export function hiddenCellsList(book: WorkBook): string {
  return book.SheetNames.flatMap((name) => {
    const used = usedLines(book.Sheets[name], hiddenLines(book.Sheets[name]));
    const found = [...ranges(used.rows, (index) => String(index + 1)), ...ranges(used.columns, columnName)];
    return found.length ? [`${name} (${found.slice(0, MAX_NAMED_RANGES).join(', ')}${found.length > MAX_NAMED_RANGES ? ', …' : ''})`] : [];
  }).join('; ');
}

const attributeOf = (tag: string, name: string) => new RegExp(`\\btable:${name}="([^"]*)"`).exec(tag)?.[1];

export function markOdsHiddenLines(content: string, book: WorkBook) {
  for (const [index, [table]] of [...content.matchAll(/<table:table\s[\s\S]*?<\/table:table>/g)].entries()) {
    const sheet = book.Sheets[book.SheetNames[index]];
    if (!sheet || !/table:visibility="(?:collapse|filter)"/.test(table)) continue;
    const mark = (tagName: string, repeat: string, limit: number, lines: { hidden?: boolean }[]) => {
      let at = 0;
      for (const [tag] of table.matchAll(new RegExp(`<table:${tagName}\\b[^>]*>`, 'g'))) {
        const count = Math.max(1, Number(attributeOf(tag, repeat)) || 1);
        if (/^(?:collapse|filter)$/.test(attributeOf(tag, 'visibility') ?? '')) for (let line = at; line < Math.min(limit, at + count); line += 1) lines[line] = { ...lines[line], hidden: true };
        at += count;
        if (at >= limit) break;
      }
      return lines;
    };
    sheet['!rows'] = mark('table-row', 'number-rows-repeated', MAX_ROWS, sheet['!rows'] ?? []);
    sheet['!cols'] = mark('table-column', 'number-columns-repeated', MAX_COLUMNS, sheet['!cols'] ?? []);
  }
}
