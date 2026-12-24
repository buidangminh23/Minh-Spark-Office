import type { JSONContent } from '@tiptap/react';
import type { CellObject, Range, WorkSheet } from 'xlsx';
import type { Font, Worksheet } from 'exceljs';
import { normalizeHexColor } from './xlsxShared';
import type { HiddenLines } from './hiddenCells';
import type { WorkbookFonts } from './xlsxExtras';
import { readColor, readFillColor, type FileColor } from './xlsxColors';
import { conversionNodeText } from './officeConversionDocument';

export type ConversionTable = { rows: string[][]; merges: Range[] };

export function conversionTableGrid(table: JSONContent, visitCell?: (node: JSONContent, row: number, column: number) => void, cellText = conversionNodeText): ConversionTable {
  const rows: string[][] = [];
  const merges: Range[] = [];
  const occupied = new Set<string>();
  let cells = 0;
  for (const [r, row] of (table.content ?? []).entries()) {
    rows[r] ??= [];
    let c = 0;
    for (const cell of row.content ?? []) {
      while (occupied.has(`${r}:${c}`)) c += 1;
      const width = Math.max(1, Math.min(100, Math.floor(Number(cell.attrs?.colspan) || 1)));
      const height = Math.max(1, Math.min(1000, Math.floor(Number(cell.attrs?.rowspan) || 1)));
      cells += width * height;
      if (cells > 250_000 || c + width > 512 || r + height > 50_000) throw new Error('Bảng quá lớn để chuyển đổi an toàn.');
      for (let rr = r; rr < r + height; rr += 1) {
        rows[rr] ??= [];
        for (let cc = c; cc < c + width; cc += 1) {
          if (occupied.has(`${rr}:${cc}`)) throw new Error('Bảng có vùng ô gộp chồng lấn.');
          occupied.add(`${rr}:${cc}`);
          rows[rr][cc] = '';
        }
      }
      rows[r][c] = cellText(cell);
      visitCell?.(cell, r, c);
      if (width > 1 || height > 1) merges.push({ s: { r, c }, e: { r: r + height - 1, c: c + width - 1 } });
      c += width;
    }
  }
  const width = Math.max(0, ...rows.map((row) => row.length));
  if (rows.length * width > 250_000) throw new Error('Bảng quá lớn để chuyển đổi an toàn.');
  return { rows: rows.map((row) => Array.from({ length: width }, (_, c) => row[c] ?? '')), merges };
}

function excelMarks(font: Partial<Font> | undefined, href?: string, theme?: readonly string[]): NonNullable<JSONContent['marks']> {
  const marks: NonNullable<JSONContent['marks']> = [];
  if (font) {
    for (const type of ['bold', 'italic', 'strike', 'underline'] as const) if (font[type] && font[type] !== 'none') marks.push({ type });
    if (font.vertAlign) marks.push({ type: font.vertAlign });
    const color = readColor(font.color as FileColor | undefined, theme);
    if (color || font.name || font.size) marks.push({ type: 'textStyle', attrs: { color, fontFamily: font.name, fontSize: font.size ? `${font.size}pt` : undefined } });
  }
  if (href && /^(https?:|mailto:|#)/i.test(href)) marks.push({ type: 'link', attrs: { href } });
  return marks;
}

const brokenLines = (text: string, marks: JSONContent['marks']): JSONContent[] => text.split(/\r\n|\r|\n/).flatMap((line, index) => [...(index ? [{ type: 'hardBreak' }] : []), ...(line ? [{ type: 'text', text: line, marks }] : [])]);

export function spreadsheetDocumentTable(sheet: WorkSheet, rows: number, columns: number, encode: (cell: { r: number; c: number }) => string, display: (cell: CellObject) => string, styles?: Worksheet, attachments?: Map<string, JSONContent[]>, fonts?: WorkbookFonts, hidden?: HiddenLines): JSONContent | null {
  const shown = (from: number, to: number, skipped: ReadonlySet<number> | undefined) => Array.from({ length: Math.max(0, to - from + 1) }, (_, offset) => from + offset).filter((index) => !skipped?.has(index));
  const shownRows = shown(0, rows - 1, hidden?.rows);
  const shownColumns = shown(0, columns - 1, hidden?.columns);
  if (!shownRows.length || !shownColumns.length) return null;
  const anchors = new Map<string, { start: Range['s']; rows: number; columns: number[] }>();
  const covered = new Set<string>();
  for (const merge of sheet['!merges'] ?? []) {
    const mergeRows = shown(merge.s.r, merge.e.r, hidden?.rows);
    const mergeColumns = shown(merge.s.c, merge.e.c, hidden?.columns);
    if (!mergeRows.length || !mergeColumns.length) continue;
    anchors.set(encode({ r: mergeRows[0], c: mergeColumns[0] }), { start: merge.s, rows: mergeRows.length, columns: mergeColumns });
    for (const r of mergeRows) for (const c of mergeColumns) if (r !== mergeRows[0] || c !== mergeColumns[0]) covered.add(encode({ r, c }));
  }
  return { type: 'table', content: shownRows.map((r) => ({
    type: 'tableRow', content: shownColumns.map((c): JSONContent | null => {
      const address = encode({ r, c });
      if (covered.has(address)) return null;
      const merge = anchors.get(address);
      const origin = merge?.start ?? { r, c };
      const cell = sheet[encode(origin)] as CellObject | undefined;
      const colspan = merge?.columns.length ?? 1;
      const rowspan = merge?.rows ?? 1;
      const widths = (merge?.columns ?? [c]).map((index) => {
        const column = sheet['!cols']?.[index];
        return Math.max(16, Math.min(2000, column?.wpx ?? (column?.wch === undefined ? 96 : column.wch * 7 + 5)));
      });
      const value = cell ? cell.f && cell.v == null ? `=${cell.f}` : display(cell) : '';
      const source = styles?.findRow(origin.r + 1)?.findCell(origin.c + 1);
      const rich = source?.value;
      const theme = fonts?.theme;
      const font: Partial<Font> | undefined = source?.font ?? fonts?.normal;
      const href = cell?.l?.Target;
      const runs = rich && typeof rich === 'object' && 'richText' in rich
        ? rich.richText.flatMap((part) => brokenLines(part.text, excelMarks({ ...font, ...part.font }, href, theme)))
        : brokenLines(value, excelMarks(font, href, theme));
      const fill = source?.fill;
      const backgroundColor = fill?.type === 'pattern' && fill.pattern === 'solid' ? readFillColor(fill.fgColor as FileColor | undefined, theme) : normalizeHexColor(cell?.s?.fgColor?.rgb);
      const paragraph = { type: 'paragraph', attrs: { textAlign: source?.alignment?.horizontal }, content: runs };
      return { type: 'tableCell', attrs: { colspan, rowspan, colwidth: widths, backgroundColor, vAlign: source?.alignment?.vertical }, content: [paragraph, ...(attachments?.get(address) ?? [])] };
    }).filter((cell): cell is JSONContent => cell !== null),
  })) };
}
