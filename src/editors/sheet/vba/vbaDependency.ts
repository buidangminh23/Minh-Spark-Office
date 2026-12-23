export type SheetRect = { sheetId: string; r0: number; c0: number; r1: number; c1: number };

type FormulaItem = { f?: string; x?: number; y?: number };
type FormulaRows = Record<number, Record<number, FormulaItem | null> | null>;
type Edge = { index: number; isAbsolute: boolean };
type Reference = { sheet: string | null; r0: Edge; c0: Edge; r1: Edge; c1: Edge };

const LAST_ROW = 1_048_575;
const LAST_COLUMN = 16_383;
const MAX_VISITED_FORMULAS = 20_000;
const REFERENCE =
  /(?<![\p{L}\p{N}_.$'!\]])(?:('(?:[^']|'')+'|[\p{L}_][\p{L}\p{N}_.]*)!)?(?:(\$?)([A-Z]{1,3})(\$?)([1-9]\d{0,6})(?::(\$?)([A-Z]{1,3})(\$?)([1-9]\d{0,6}))?|(\$?)([A-Z]{1,3}):(\$?)([A-Z]{1,3})|(\$?)([1-9]\d{0,6}):(\$?)([1-9]\d{0,6}))(?![\p{L}\p{N}_.(!:#])/giu;
const DYNAMIC_FUNCTION = /(?<![\p{L}\p{N}_.])(?:INDIRECT|OFFSET|GETPIVOTDATA|CELL|LET|LAMBDA)\s*\(/iu;
const STATIC_REMAINDER = /^[\s\d.+\-*/^&=<>(),;{}%]*$/;

const columnIndex = (letters: string): number => [...letters.toUpperCase()].reduce((total, letter) => total * 26 + letter.charCodeAt(0) - 64, 0) - 1;
const fixed = (index: number): Edge => ({ index, isAbsolute: true });

const parseReferences = (formula: string): Reference[] | null => {
  const source = formula.replace(/"(?:[^"]|"")*"/g, '0');
  if (DYNAMIC_FUNCTION.test(source)) return null;
  const references: Reference[] = [];
  const remainder = source.replace(REFERENCE, (...match) => {
    const [, sheetText, ca0, c0, ra0, r0, ca1, c1, ra1, r1, wa0, w0, wa1, w1, ha0, h0, ha1, h1] = match as (string | undefined)[];
    const sheet = sheetText?.startsWith("'") ? sheetText.slice(1, -1).replaceAll("''", "'") : (sheetText ?? null);
    const column = (mark: string | undefined, letters: string): Edge => ({ index: columnIndex(letters), isAbsolute: !!mark });
    const row = (mark: string | undefined, digits: string): Edge => ({ index: Number(digits) - 1, isAbsolute: !!mark });
    if (c0 && r0) {
      const start = { r: row(ra0, r0), c: column(ca0, c0) };
      references.push({ sheet, r0: start.r, c0: start.c, r1: r1 ? row(ra1, r1) : start.r, c1: c1 ? column(ca1, c1) : start.c });
    } else if (w0 && w1) references.push({ sheet, r0: fixed(0), r1: fixed(LAST_ROW), c0: column(wa0, w0), c1: column(wa1, w1) });
    else if (h0 && h1) references.push({ sheet, r0: row(ha0, h0), r1: row(ha1, h1), c0: fixed(0), c1: fixed(LAST_COLUMN) });
    return '0';
  });
  const rest = remainder.replace(/[\p{L}_][\p{L}\p{N}_.]*\s*\(/giu, '(').replace(/(?<![\p{L}\p{N}_.])(?:TRUE|FALSE)(?![\p{L}\p{N}_.])/giu, '0').replace(/(\d)E(?=[+-]?\d)/gi, '$1');
  return STATIC_REMAINDER.test(rest) ? references : null;
};

const overlaps = (a: SheetRect, b: SheetRect): boolean => a.sheetId === b.sheetId && a.r0 <= b.r1 && b.r0 <= a.r1 && a.c0 <= b.c1 && b.c0 <= a.c1;

export class DependencyProbe {
  private readonly parsed = new Map<string, Reference[] | null>();
  private readonly formulas: Record<string, FormulaRows | undefined>;
  private readonly sheetIdOf: (name: string) => string | undefined;

  constructor(formulas: Record<string, FormulaRows | undefined> | undefined, sheetIdOf: (name: string) => string | undefined) {
    this.formulas = formulas ?? {};
    this.sheetIdOf = sheetIdOf;
  }

  private precedentsOf(sheetId: string, item: FormulaItem): SheetRect[] | null {
    if (!item.f) return null;
    let references = this.parsed.get(item.f);
    if (references === undefined) {
      references = parseReferences(item.f);
      this.parsed.set(item.f, references);
    }
    if (!references) return null;
    const rects: SheetRect[] = [];
    for (const { sheet, r0, c0, r1, c1 } of references) {
      const target = sheet === null ? sheetId : this.sheetIdOf(sheet);
      if (!target) return null;
      const rows = [r0, r1].map((edge) => edge.index + (edge.isAbsolute ? 0 : (item.y ?? 0)));
      const columns = [c0, c1].map((edge) => edge.index + (edge.isAbsolute ? 0 : (item.x ?? 0)));
      rects.push({ sheetId: target, r0: Math.min(...rows), r1: Math.max(...rows), c0: Math.min(...columns), c1: Math.max(...columns) });
    }
    return rects;
  }

  private *formulasIn(rect: SheetRect): Generator<[number, number, FormulaItem]> {
    const formulas = this.formulas[rect.sheetId];
    if (!formulas) return;
    const rows = rect.r1 - rect.r0 < 64 ? Array.from({ length: rect.r1 - rect.r0 + 1 }, (_, index) => rect.r0 + index) : Object.keys(formulas).map(Number);
    for (const row of rows) {
      const cells = row >= rect.r0 && row <= rect.r1 ? formulas[row] : null;
      if (!cells) continue;
      if (rect.c0 === rect.c1) {
        const item = cells[rect.c0];
        if (item) yield [row, rect.c0, item];
        continue;
      }
      for (const [key, item] of Object.entries(cells)) if (item && Number(key) >= rect.c0 && Number(key) <= rect.c1) yield [row, Number(key), item];
    }
  }

  dependsOn(sheetId: string, row: number, column: number, changed: SheetRect[]): boolean {
    const origin = this.formulas[sheetId]?.[row]?.[column];
    if (!origin) return true;
    const visited = new Set<string>([`${sheetId}!${row}!${column}`]);
    const expanded = new Set<string>();
    const queue: Array<{ sheetId: string; item: FormulaItem }> = [{ sheetId, item: origin }];
    for (let next = queue.pop(); next; next = queue.pop()) {
      const precedents = this.precedentsOf(next.sheetId, next.item);
      if (!precedents || precedents.some((rect) => changed.some((change) => overlaps(rect, change)))) return true;
      for (const rect of precedents) {
        const area = `${rect.sheetId}!${rect.r0}!${rect.c0}!${rect.r1}!${rect.c1}`;
        if (expanded.has(area)) continue;
        expanded.add(area);
        for (const [r, c, item] of this.formulasIn(rect)) {
          const key = `${rect.sheetId}!${r}!${c}`;
          if (visited.has(key)) continue;
          if (visited.size >= MAX_VISITED_FORMULAS) return true;
          visited.add(key);
          queue.push({ sheetId: rect.sheetId, item });
        }
      }
    }
    return false;
  }
}

export const addRect = (rects: SheetRect[], rect: SheetRect): void => {
  const last = rects[rects.length - 1];
  if (last && last.sheetId === rect.sheetId) {
    if (last.r0 <= rect.r0 && last.r1 >= rect.r1 && last.c0 <= rect.c0 && last.c1 >= rect.c1) return;
    if (last.c0 === rect.c0 && last.c1 === rect.c1 && rect.r0 <= last.r1 + 1 && rect.r1 >= last.r0 - 1) {
      last.r0 = Math.min(last.r0, rect.r0);
      last.r1 = Math.max(last.r1, rect.r1);
      return;
    }
  }
  rects.push({ ...rect });
};

type CellRows = Record<string, Record<string, { f?: unknown; si?: unknown } | null> | null>;

export const plainWriteRect = (sheetId: string, cellValue: CellRows | null | undefined): SheetRect | null => {
  const rect: SheetRect = { sheetId, r0: Infinity, c0: Infinity, r1: -1, c1: -1 };
  for (const [rowKey, row] of Object.entries(cellValue ?? {})) {
    for (const [columnKey, cell] of Object.entries(row ?? {})) {
      if (cell?.f || cell?.si) return null;
      const r = Number(rowKey);
      const c = Number(columnKey);
      if (r < rect.r0) rect.r0 = r;
      if (r > rect.r1) rect.r1 = r;
      if (c < rect.c0) rect.c0 = c;
      if (c > rect.c1) rect.c1 = c;
    }
  }
  return rect.r1 < 0 ? null : rect;
};
