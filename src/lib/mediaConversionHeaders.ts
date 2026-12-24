import type { PositionedCell } from './mediaConversionCells';

type Row = PositionedCell[];
type BodyColumn = { from: number; to: number; cells: PositionedCell[] };

const AMOUNT = /^[-+(]?\d[\d.,\s]*\)?\s*%?$/;
const TWO_VALUES = /^[-+(]?\d[\d.,]*\)?\s+\S/;
const YEAR = /^(?:19|20)\d{2}$/;
const INDEX_CELL = /^\(?(?:\d{1,2}|\p{L})\)?(?:\s*=.*)?$/u;
const MAX_HEADER_ROWS = 3;
const SAME_EDGE = 5;
const TOUCHING = 1;

const isAmount = (text: string) => AMOUNT.test(text.trim()) && !YEAR.test(text.trim());
const overlap = (cell: PositionedCell, column: BodyColumn) => Math.min(cell.right, column.to) - Math.max(cell.x, column.from);
const distance = (cell: PositionedCell, column: BodyColumn) => Math.max(column.from - cell.right, cell.x - column.to, 0);

function rightAligned({ cells }: BodyColumn): boolean {
  const amounts = cells.filter((cell) => isAmount(cell.text));
  const edge = Math.max(...amounts.map((cell) => cell.right));
  return amounts.length > 1 && amounts.length * 2 > cells.length && amounts.every((cell) => edge - cell.right <= SAME_EDGE);
}

function numbersColumns(row: Row): boolean {
  const numbers = row.map((cell) => Number(/\d+/.exec(cell.text)?.[0] ?? NaN)).filter((value) => !Number.isNaN(value));
  return row.length > 2 && numbers.length > 1 && row.every((cell) => INDEX_CELL.test(cell.text.trim())) && numbers.every((value, index) => !index || value === numbers[index - 1] + 1);
}

const isHeading = (row: Row) => row.length > 1 && (numbersColumns(row) || !row.some((cell) => isAmount(cell.text)));
const isData = (row: Row) => row.length > 1 && !isHeading(row);

function tablesOf(rows: Row[]): { header: Row[]; body: Row[] }[] {
  const tables: { header: Row[]; body: Row[] }[] = [];
  let index = 0;
  while (index < rows.length) {
    const first = rows.findIndex((row, position) => position >= index && isData(row));
    if (first < 0) break;
    let above = first - 1;
    while (above >= index && rows[above].length === 1) above -= 1;
    const header: Row[] = [];
    const start = above + 1;
    while (above >= index && header.length < MAX_HEADER_ROWS && isHeading(rows[above])) header.unshift(rows[above--]);
    const cells = Math.max(3, ...header.map((row) => row.length));
    const next = rows.findIndex((row, position) => position > first && row.length >= cells && isHeading(row));
    const body = rows.slice(header.length ? start : first, next < 0 ? rows.length : next);
    if (header.length) tables.push({ header, body: body.slice(0, body.findLastIndex(isData) + 1) });
    index = next < 0 ? rows.length : next;
  }
  return tables;
}

function bodyColumns(body: Row[]): BodyColumn[] {
  const columns: BodyColumn[] = [];
  const cells = body.filter((row) => row.length > 1 || isAmount(row[0].text)).sort((a, b) => b.length - a.length).flat();
  const joined = cells.filter((cell) => TWO_VALUES.test(cell.text));
  for (const cell of [...cells.filter((entry) => !joined.includes(entry)), ...joined]) {
    const shared = columns.filter((column) => overlap(cell, column) > TOUCHING);
    if (shared.length > 1) continue;
    if (!shared.length) columns.push({ from: cell.x, to: cell.right, cells: [cell] });
    else {
      if (!joined.includes(cell)) {
        shared[0].from = Math.min(shared[0].from, cell.x);
        shared[0].to = Math.max(shared[0].to, cell.right);
      }
      shared[0].cells.push(cell);
    }
  }
  return columns.sort((a, b) => a.from - b.from);
}

function alignRightEdges(column: BodyColumn): void {
  const amounts = column.cells.filter((cell) => isAmount(cell.text));
  const edge = Math.max(...amounts.map((cell) => cell.right));
  const starting = column.cells.filter((cell) => cell.x < edge && (isAmount(cell.text) || TWO_VALUES.test(cell.text)));
  if (starting.length < 2 || amounts.some((cell) => edge - cell.right > SAME_EDGE)) return;
  const left = Math.min(...starting.map((cell) => cell.x));
  for (const cell of starting) cell.x = left;
}

function commonStart(column: BodyColumn): number {
  const counts = new Map<number, number>();
  for (const { x } of column.cells) counts.set(x, (counts.get(x) ?? 0) + 1);
  return [...counts].sort((a, b) => b[1] - a[1] || a[0] - b[0])[0][0];
}

type Seating = { count: number; cost: number; seats: (number | undefined)[] };

function nearestInOrder(cells: Row, columns: BodyColumn[]): (number | undefined)[] {
  const limits = columns.map((column) => rightAligned(column) ? column.to : Infinity);
  const better = (a: Seating, b: Seating) => a.count > b.count || (a.count === b.count && a.cost <= b.cost) ? a : b;
  let best: Seating[] = Array.from({ length: columns.length + 1 }, () => ({ count: 0, cost: 0, seats: [] }));
  for (const cell of cells) {
    const next: Seating[] = [];
    for (let used = 0; used <= columns.length; used += 1) {
      const skipped = { ...best[used], seats: [...best[used].seats, undefined] };
      if (!used) { next.push(skipped); continue; }
      const before = best[used - 1];
      const placed = { count: before.count + 1, cost: before.cost + distance(cell, columns[used - 1]), seats: [...before.seats, used - 1] };
      const allowed = cell.x <= limits[used - 1] ? better(placed, skipped) : skipped;
      next.push(better(allowed, next[used - 1]));
    }
    best = next;
  }
  return best[columns.length].seats;
}

function seats(row: Row, columns: BodyColumn[]): (number | undefined)[] {
  const touched = row.map((cell) => columns.flatMap((column, index) => overlap(cell, column) > TOUCHING ? [index] : []));
  if (row.length === columns.length && touched.every((found, index) => !found.length || found.includes(index))) return row.map((_, index) => index);
  const taken = touched.map((found) => found.length === 1 ? found[0] : undefined);
  for (const [index, column] of taken.entries()) if (column !== undefined && taken.indexOf(column) !== index) taken[index] = undefined;
  let first = 0;
  while (first < row.length) {
    if (taken[first] !== undefined || touched[first].length) { first += 1; continue; }
    let end = first;
    while (end < row.length && taken[end] === undefined && !touched[end].length) end += 1;
    const from = (taken.slice(0, first).findLast((column) => column !== undefined) ?? -1) + 1;
    const to = taken.slice(end).find((column) => column !== undefined) ?? columns.length;
    for (const [offset, column] of nearestInOrder(row.slice(first, end), columns.slice(from, to)).entries()) if (column !== undefined) taken[first + offset] = from + column;
    first = end;
  }
  return taken;
}

export function seatHeaders(rows: Row[]): void {
  for (const { header, body } of tablesOf(rows)) {
    const columns = bodyColumns(body);
    if (body.length < 2 && !header.some((row) => row.length === columns.length)) continue;
    const seated = header.map((row) => seats(row, columns));
    columns.forEach(alignRightEdges);
    for (const [index, row] of header.entries()) for (const [position, cell] of row.entries()) {
      const column = seated[index][position];
      if (column !== undefined) cell.x = commonStart(columns[column]);
    }
  }
}
