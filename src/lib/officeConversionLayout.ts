import type { JSONContent } from '@tiptap/react';
import { bidiLevels, hasRtlText, isRtlParagraph, visualOrder } from './bidiText';
import { conversionNodeText, listMarker } from './officeConversionDocument';
import { withListMarkers } from './listFrames';
import { conversionTableGrid } from './officeConversionTables';
import { safeCssColor } from './xlsxShared';

export type FontFamily = 'sans' | 'serif' | 'mono';
export type TextStyle = { size: number; bold: boolean; italic: boolean; underline: boolean; strike: boolean; color: string; family: FontFamily; rise: number; highlight?: string; href?: string; rtl?: boolean };
export type TextOp = { kind: 'text'; x: number; y: number; width: number; text: string; style: TextStyle };
export type RectOp = { kind: 'rect'; x: number; y: number; width: number; height: number; fill?: string; stroke?: string };
export type ImageOp = { kind: 'image'; x: number; y: number; width: number; height: number; src: string };
export type LayoutOp = TextOp | RectOp | ImageOp;
export type MeasureText = (text: string, style: TextStyle) => number;
export type LayoutInput = { measure: MeasureText; imageSize: (src: string) => { width: number; height: number }; pageHeight: number };

export const PAGE_WIDTH = 794;
export const PAGE_HEIGHT = 1123;
export const PAGE_MARGIN = 64;
export const CONTENT_WIDTH = PAGE_WIDTH - PAGE_MARGIN * 2;
export const CONTENT_HEIGHT = PAGE_HEIGHT - PAGE_MARGIN * 2;

const INK = '#172033';
const MUTED = '#5c6577';
const LINK = '#0b57d0';
const RULE = '#ccd2dc';
const CODE_FILL = '#f3f5f8';
const HEADER_FILL = '#f3f5f8';
const LINE_HEIGHT = 1.45;
const MAX_BREAK_GAP = PAGE_HEIGHT / 4;
const BASELINE_SHIFT = 0.36;
const TAB_WIDTH = 48;
const LIST_INDENT = 28;
const QUOTE_INDENT = 28;
const CELL_PADDING = 6;
const TABLE_TEXT_SIZE = 12;
const MIN_TABLE_TEXT = 9;
const COLUMN_GROUP = 8;
const SAMPLED_ROWS = 200;
const MIN_COLUMN = 36;
const MAX_NATURAL_COLUMN = 420;
const PX_PER_POINT = 4 / 3;

type Alignment = 'left' | 'center' | 'right' | 'justify';
type Strip = { height: number; ops: LayoutOp[]; baseline?: number; gap?: boolean; keep?: boolean; pageBreak?: boolean };
type Piece = ({ text: string; style: TextStyle; width: number } | { image: ImageOp } | { tab: true }) & { level?: number };
type Unit = { pieces: Piece[]; space?: boolean };
type Context = LayoutInput & { notes: string[] };
type Cell = { node: JSONContent; row: number; column: number; rows: number; columns: number };

const baseStyle = (size: number, extra: Partial<TextStyle> = {}): TextStyle => ({ size, bold: false, italic: false, underline: false, strike: false, color: INK, family: 'sans', rise: 0, ...extra });

export function fontFamilyKind(name: unknown): FontFamily | undefined {
  if (typeof name !== 'string' || !name.trim()) return undefined;
  if (/mono|consol|courier|menlo/i.test(name)) return 'mono';
  if (/sans/i.test(name)) return 'sans';
  return /times|cambria|georgia|garamond|roman|palatino|antiqua|century|bodoni|serif|vntime/i.test(name) ? 'serif' : 'sans';
}

function pixelSize(value: unknown): number | undefined {
  const match = /^(\d+(?:\.\d+)?)(pt|px)?$/.exec(String(value ?? '').trim());
  if (!match) return undefined;
  return Math.max(5, Math.min(160, Number(match[1]) * (match[2] === 'pt' ? PX_PER_POINT : 1)));
}

export function markedStyle(base: TextStyle, marks: JSONContent['marks'] = []): TextStyle {
  const style = { ...base };
  let script: 'superscript' | 'subscript' | undefined;
  let color: string | undefined;
  for (const mark of marks) {
    switch (mark.type) {
      case 'bold': style.bold = true; break;
      case 'italic': style.italic = true; break;
      case 'underline': style.underline = true; break;
      case 'strike': style.strike = true; break;
      case 'code': style.family = 'mono'; style.highlight ??= CODE_FILL; break;
      case 'highlight': style.highlight = safeCssColor(mark.attrs?.color) ?? '#fff3a3'; break;
      case 'superscript': case 'subscript': script = mark.type; break;
      case 'link': {
        const href = String(mark.attrs?.href ?? '');
        if (/^(https?:|mailto:|tel:|#)/i.test(href)) { style.href = href; style.underline = true; }
        break;
      }
      case 'textStyle':
        color = safeCssColor(mark.attrs?.color) ?? color;
        style.size = pixelSize(mark.attrs?.fontSize) ?? style.size;
        style.family = fontFamilyKind(mark.attrs?.fontFamily) ?? style.family;
        break;
    }
  }
  style.color = color ?? (style.href ? LINK : style.color);
  if (script) {
    style.rise += style.size * (script === 'superscript' ? 0.34 : -0.14);
    style.size *= 0.68;
  }
  return style;
}

const sameStyle = (a: TextStyle, b: TextStyle) => a === b || (Object.keys({ ...a, ...b }) as (keyof TextStyle)[]).every((key) => a[key] === b[key]);

function pictureSize(node: JSONContent, width: number, context: Context) {
  const src = String(node.attrs?.src ?? '');
  const natural = context.imageSize(src);
  const wide = Number(node.attrs?.width) || 0;
  const high = Number(node.attrs?.height) || 0;
  const shownWidth = wide || (high ? natural.width * high / natural.height : natural.width);
  const shownHeight = high || (wide ? natural.height * wide / natural.width : natural.height);
  const ratio = Math.min(width / shownWidth, (context.pageHeight - 8) / shownHeight, 1);
  return { src, width: shownWidth * ratio, height: shownHeight * ratio };
}

function inlineUnits(node: JSONContent, base: TextStyle, width: number, context: Context): (Unit | 'break')[] {
  const units: (Unit | 'break')[] = [];
  let joinable = false;
  const push = (piece: Piece, space = false, join = true) => {
    const last = units.at(-1);
    if (join && joinable && !space && last && last !== 'break') last.pieces.push(piece);
    else units.push({ pieces: [piece], space });
    joinable = join && !space;
  };
  const text = (value: string, style: TextStyle) => {
    for (const part of value.normalize('NFC').replace(/\r\n?/g, '\n').match(/\n|\t|[\u2e80-\u9fff\uac00-\ud7af\uff00-\uffef]|[^\S\n\t]+|[^\s\u2e80-\u9fff\uac00-\ud7af\uff00-\uffef]+/gu) ?? []) {
      if (part === '\n') { units.push('break'); joinable = false; }
      else if (part === '\t') push({ tab: true }, true);
      else push({ text: part, style, width: context.measure(part, style) }, !part.trim(), !/^[\u2e80-\u9fff\uac00-\ud7af\uff00-\uffef]$/u.test(part));
    }
  };
  const visit = (item: JSONContent) => {
    const style = markedStyle(base, item.marks);
    if (item.type === 'hardBreak') { units.push('break'); joinable = false; }
    else if (item.type === 'text') text(item.text ?? '', style);
    else if (item.type === 'image') push({ image: { kind: 'image', x: 0, y: 0, ...pictureSize(item, width, context) } }, false, false);
    else if (item.type === 'footnote') {
      context.notes.push(String(item.attrs?.text ?? ''));
      text(String(context.notes.length), markedStyle(base, [{ type: 'superscript' }]));
    } else if (item.type === 'equation' || item.type === 'mergeField') text(conversionNodeText(item), { ...style, italic: item.type === 'equation' || style.italic });
    else for (const child of item.content ?? []) visit(child);
  };
  for (const child of node.content ?? []) visit(child);
  return units;
}

const pieceWidth = (piece: Piece, x: number) => 'tab' in piece ? (Math.floor(x / TAB_WIDTH + 1e-6) + 1) * TAB_WIDTH - x : 'image' in piece ? piece.image.width : piece.width;

function withDirections(units: (Unit | 'break')[], context: Context): { units: (Unit | 'break')[]; rtl: boolean } {
  const characters = units.flatMap((unit) => unit === 'break' ? ['\n'] : unit.pieces.flatMap((piece) => 'text' in piece ? [...piece.text] : ['tab' in piece ? '\t' : '\ufffc']));
  const text = characters.join('');
  if (!hasRtlText(text)) return { units, rtl: false };
  const rtl = isRtlParagraph(text);
  const levels = bidiLevels(characters, rtl);
  let position = 0;
  return { rtl, units: units.map((unit) => {
    if (unit === 'break') { position += 1; return unit; }
    return { ...unit, pieces: unit.pieces.flatMap((piece): Piece[] => {
      if (!('text' in piece)) return [{ ...piece, level: levels[position++] }];
      const parts: { text: string; level: number }[] = [];
      for (const character of piece.text) {
        const level = levels[position++];
        const last = parts.at(-1);
        if (last?.level === level) last.text += character;
        else parts.push({ text: character, level });
      }
      return parts.map(({ text: part, level }) => {
        const style = level % 2 ? { ...piece.style, rtl: true } : piece.style;
        return { text: part, level, style, width: context.measure(part, style) };
      });
    }) };
  }) };
}

const graphemes = new Intl.Segmenter('vi', { granularity: 'grapheme' });
const clusters = (text: string) => /[\p{M}\u200d]/u.test(text) ? Array.from(graphemes.segment(text), (part) => part.segment) : [...text];

function brokenUnit(unit: Unit, width: number, context: Context): Unit[] {
  return unit.pieces.flatMap((piece): Unit[] => {
    if (!('text' in piece)) return [{ pieces: [piece] }];
    const parts: Unit[] = [];
    let text = '';
    let used = 0;
    for (const character of clusters(piece.text)) {
      const advance = context.measure(character, piece.style);
      if (text && used + advance > width) { parts.push({ pieces: [{ ...piece, text, width: used }] }); text = ''; used = 0; }
      text += character;
      used += advance;
    }
    if (text) parts.push({ pieces: [{ ...piece, text, width: used }] });
    return parts;
  });
}

function wrapUnits(units: (Unit | 'break')[], width: number, context: Context): { pieces: Piece[]; last: boolean }[] {
  const lines: { pieces: Piece[]; last: boolean }[] = [];
  let line: Unit[] = [];
  let x = 0;
  const finish = (last: boolean) => {
    while (line.length > 1 && line.at(-1)!.space && !line.at(-1)!.pieces.some((piece) => 'tab' in piece)) line.pop();
    lines.push({ pieces: line.flatMap((unit) => unit.pieces), last });
    line = [];
    x = 0;
  };
  const queue = [...units].reverse();
  while (queue.length) {
    const unit = queue.pop()!;
    if (unit === 'break') { finish(true); continue; }
    const advance = unit.pieces.reduce((sum, piece) => sum + pieceWidth(piece, x + sum), 0);
    if (x + advance <= width + 0.01) { line.push(unit); x += advance; continue; }
    if (unit.space) { if (line.length) finish(false); continue; }
    if (line.some((item) => !item.space)) { finish(false); queue.push(unit); continue; }
    const parts = brokenUnit(unit, Math.max(1, width - x), context);
    if (parts.length === 1) { line.push(unit); x += advance; }
    else for (const part of parts.reverse()) queue.push(part);
  }
  if (line.length || !lines.length || units.at(-1) === 'break') finish(true);
  return lines;
}

function orderedPieces(pieces: Piece[], rtl: boolean, stretched: boolean, context: Context): (Piece & { order: number })[] {
  const base = Number(rtl);
  const placed = pieces.map((piece) => ({ ...piece, level: piece.level ?? base }));
  for (let index = placed.length - 1; index >= 0; index -= 1) {
    const piece = placed[index];
    if (!('text' in piece) || piece.text.trim()) break;
    piece.level = base;
  }
  const merged: ((typeof placed)[number])[] = [];
  for (const piece of placed) {
    const last = merged.at(-1);
    const joins = last && 'text' in last && 'text' in piece && last.level === piece.level && sameStyle(last.style, piece.style) && !(stretched && (!last.text.trim() || !piece.text.trim()));
    if (!joins) { merged.push(piece); continue; }
    last.text += piece.text;
    last.width = context.measure(last.text, last.style);
  }
  return visualOrder(merged.map((piece, order) => ({ ...piece, order })));
}

function lineStrip(source: { pieces: Piece[]; last: boolean }, base: TextStyle, width: number, alignment: Alignment, context: Context, rtl = false): Strip {
  const directed = source.pieces.some((piece) => piece.level);
  const spread = alignment === 'justify' && !source.last && !source.pieces.some((piece) => 'tab' in piece);
  const line = directed ? { ...source, pieces: orderedPieces(source.pieces, rtl, spread, context) } : source;
  const sizes = line.pieces.map((piece) => 'text' in piece ? piece.style.size : 0);
  const size = Math.max(line.pieces.some((piece) => 'text' in piece) ? 0 : base.size, ...sizes);
  const picture = Math.max(0, ...line.pieces.map((piece) => 'image' in piece ? piece.image.height + 4 : 0));
  const textHeight = size * LINE_HEIGHT;
  const above = Math.max(textHeight / 2 + size * BASELINE_SHIFT, picture);
  const height = above + textHeight / 2 - size * BASELINE_SHIFT;
  const used = line.pieces.reduce((sum, piece) => sum + pieceWidth(piece, sum), 0);
  const spaces = line.pieces.filter((piece) => 'text' in piece && !piece.text.trim()).length;
  const stretched = spread && spaces > 0;
  const extra = stretched ? Math.max(0, width - used) / spaces : 0;
  let x = alignment === 'center' ? Math.max(0, (width - used) / 2) : alignment === 'right' ? Math.max(0, width - used) : 0;
  const start = x;
  const ops: LayoutOp[] = [];
  let afterTab = false;
  for (const piece of line.pieces) {
    const advance = pieceWidth(piece, x - start);
    if ('tab' in piece) afterTab = true;
    if ('image' in piece) ops.push({ ...piece.image, x, y: above - piece.image.height });
    if ('text' in piece) {
      const last = ops.at(-1);
      const blank = !piece.text.trim();
      if (!directed && !afterTab && last?.kind === 'text' && sameStyle(last.style, piece.style) && (!extra || blank || last.text.at(-1) !== ' ')) {
        last.text += piece.text;
        last.width += advance;
      } else ops.push({ kind: 'text', x, y: above - piece.style.rise, width: advance, text: piece.text, style: piece.style });
      afterTab = false;
      if (blank) x += extra;
    }
    x += advance;
  }
  if (directed) {
    const orders = new Map(line.pieces.filter((piece) => !('tab' in piece)).map((piece, index) => [ops[index], 'order' in piece ? Number(piece.order) : index]));
    ops.sort((a, b) => orders.get(a)! - orders.get(b)!);
  }
  return { height, ops, baseline: above };
}

function paragraphStrips(node: JSONContent, base: TextStyle, width: number, context: Context): Strip[] {
  const requested = String(node.attrs?.textAlign ?? 'left');
  const { units, rtl } = withDirections(inlineUnits(node, base, width, context), context);
  const alignment = (['center', 'right', 'justify'].includes(requested) ? requested : rtl && !node.attrs?.textAlign ? 'right' : 'left') as Alignment;
  return wrapUnits(units, width, context).map((line) => lineStrip(line, base, width, alignment, context, rtl));
}

const gap = (height: number, keep = false): Strip => ({ height, ops: [], gap: true, keep });
const moveOp = <T extends LayoutOp>(op: T, x: number, y: number): T => ({ ...op, x: op.x + x, y: op.y + y });
const indented = (strip: Strip, x: number): Strip => ({ ...strip, ops: strip.ops.map((op) => moveOp(op, x, 0)) });

function* listStrips(node: JSONContent, base: TextStyle, width: number, context: Context): Generator<Strip> {
  for (const [index, item] of (node.content ?? []).entries()) {
    const marker = node.type === 'orderedList' ? listMarker(node, index) : node.type === 'taskList' ? item.attrs?.checked ? '☑' : '☐' : '•';
    const markerWidth = context.measure(marker, base);
    const indent = Math.max(LIST_INDENT, markerWidth + 8);
    let marked = false;
    for (const strip of blockStrips(item.content?.length ? item.content : [{ type: 'paragraph' }], base, width - indent, context)) {
      const shifted = indented(strip, indent);
      if (marker && !marked && strip.baseline !== undefined) {
        shifted.ops.unshift({ kind: 'text', x: indent - 8 - markerWidth, y: strip.baseline, width: markerWidth, text: marker, style: base });
        marked = true;
      }
      yield shifted.gap && shifted.height > 3 ? { ...shifted, height: 3 } : shifted;
    }
  }
  yield gap(base.size * 0.4);
}

function stackStrips(strips: Iterable<Strip>): { height: number; ops: LayoutOp[]; baseline?: number } {
  let height = 0;
  let trailing = 0;
  let baseline: number | undefined;
  const ops: LayoutOp[] = [];
  for (const strip of strips) {
    if (strip.pageBreak) continue;
    if (strip.gap && !height) continue;
    baseline ??= strip.baseline;
    for (const op of strip.ops) ops.push(moveOp(op, 0, height));
    height += strip.height;
    trailing = strip.gap ? trailing + strip.height : 0;
  }
  return { height: height - trailing, ops, baseline };
}

const cellStyle = (cell: Cell) => baseStyle(TABLE_TEXT_SIZE, { bold: cell.node.type === 'tableHeader' });

function largestSize(node: JSONContent, base: TextStyle): number {
  if (node.type === 'text') return markedStyle(base, node.marks).size;
  return Math.max(0, ...(node.content ?? []).map((child) => largestSize(child, base)));
}

function longestWord(cell: Cell, context: Context): number {
  const style = cellStyle(cell);
  const size = largestSize(cell.node, style);
  const measured = { ...style, size: size || style.size, bold: style.bold || JSON.stringify(cell.node.content ?? []).includes('"bold"') };
  return conversionNodeText(cell.node).split(/\s+/).reduce((widest, part) => Math.max(widest, context.measure(part.slice(0, 24), measured)), 0) + CELL_PADDING * 2 + 2;
}

function shrunkText(node: JSONContent, ratio: number): JSONContent {
  if (node.content) return { ...node, content: node.content.map((child) => shrunkText(child, ratio)) };
  if (!node.marks?.some((mark) => mark.attrs?.fontSize)) return node;
  return { ...node, marks: node.marks.map((mark) => {
    const size = pixelSize(mark.attrs?.fontSize);
    return size ? { ...mark, attrs: { ...mark.attrs, fontSize: `${Math.min(size, Math.max(MIN_TABLE_TEXT, size * ratio))}px` } } : mark;
  }) };
}

function fittedCells(cells: Cell[], count: number, width: number, context: Context): Cell[] {
  const words = Array<number>(count).fill(MIN_COLUMN);
  for (const cell of cells) if (cell.columns === 1 && cell.row < SAMPLED_ROWS) words[cell.column] = Math.max(words[cell.column], longestWord(cell, context));
  const needed = words.reduce((sum, value) => sum + value, 0);
  return needed > width ? cells.map((cell) => ({ ...cell, node: shrunkText(cell.node, width / needed) })) : cells;
}

function columnWidths(cells: Cell[], count: number, width: number, context: Context): number[] {
  const declared = Array<number>(count).fill(0);
  const natural = Array<number>(count).fill(MIN_COLUMN);
  const words = Array<number>(count).fill(MIN_COLUMN);
  for (const cell of cells) {
    const given = cell.node.attrs?.colwidth as number[] | null | undefined;
    for (let offset = 0; offset < cell.columns; offset += 1) if (Number(given?.[offset]) > 0) declared[cell.column + offset] ||= Number(given![offset]);
    if (cell.columns > 1 || cell.row >= SAMPLED_ROWS) continue;
    const style = cellStyle(cell);
    style.size = largestSize(cell.node, style) || style.size;
    const text = conversionNodeText(cell.node);
    const longest = text.split('\n').reduce((widest, line) => Math.max(widest, context.measure(line.slice(0, 80), style)), 0);
    words[cell.column] = Math.max(words[cell.column], longestWord(cell, context));
    natural[cell.column] = Math.max(natural[cell.column], Math.min(MAX_NATURAL_COLUMN, longest + CELL_PADDING * 2 + 2));
  }
  const source = declared.every(Boolean) ? declared : natural;
  const total = source.reduce((sum, value) => sum + value, 0);
  const needed = words.reduce((sum, value) => sum + value, 0);
  const floors = words.map((value) => needed > width ? value * width / needed : value);
  const scaled = source.map((value, index) => Math.max(floors[index], value * width / total));
  const over = scaled.reduce((sum, value) => sum + value, 0) - width;
  const room = scaled.reduce((sum, value, index) => sum + value - floors[index], 0);
  return over > 0 && room > 0 ? scaled.map((value, index) => value - (value - floors[index]) * over / room) : scaled;
}

function readableInk(fill: string | undefined): string {
  const channels = fill?.startsWith('#') ? [1, 3, 5].map((index) => parseInt(fill.slice(index, index + 2), 16)) : fill?.match(/[\d.]+/g)?.slice(0, 3).map(Number);
  return channels && channels[0] * 0.299 + channels[1] * 0.587 + channels[2] * 0.114 < 120 ? '#ffffff' : INK;
}

function columnGroups(cells: Cell[], count: number): Cell[][] {
  const groups = Array.from({ length: Math.ceil(count / COLUMN_GROUP) }, (): Cell[] => []);
  for (const cell of cells) {
    for (let index = Math.floor(cell.column / COLUMN_GROUP); index * COLUMN_GROUP < cell.column + cell.columns; index += 1) {
      const from = index * COLUMN_GROUP;
      const column = Math.max(cell.column, from);
      const end = Math.min(cell.column + cell.columns, from + COLUMN_GROUP);
      const colwidth = (cell.node.attrs?.colwidth as number[] | null | undefined)?.slice(column - cell.column, end - cell.column);
      groups[index].push({ ...cell, node: { ...cell.node, attrs: { ...cell.node.attrs, colwidth }, content: column === cell.column ? cell.node.content : [] }, column: column - from, columns: end - column });
    }
  }
  return groups;
}

function runningTotals(values: number[]): number[] {
  const totals = [0];
  for (const value of values) totals.push(totals[totals.length - 1] + value);
  return totals;
}

function rowGroupStrip(cells: Cell[], first: number, last: number, widths: number[], context: Context): Strip {
  const edges = runningTotals(widths);
  const drawn = cells.map((cell) => {
    const width = edges[cell.column + cell.columns] - edges[cell.column];
    const base = baseStyle(TABLE_TEXT_SIZE, { bold: cell.node.type === 'tableHeader', color: readableInk(safeCssColor(cell.node.attrs?.backgroundColor)) });
    return { cell, width, ...stackStrips(blockStrips(cell.node.content ?? [], base, Math.max(8, width - CELL_PADDING * 2), context)) };
  });
  const heights = Array<number>(last - first + 1).fill(TABLE_TEXT_SIZE * LINE_HEIGHT + CELL_PADDING * 2);
  for (const { cell, height } of [...drawn].sort((a, b) => a.cell.rows - b.cell.rows)) {
    const start = cell.row - first;
    const end = Math.min(heights.length, start + cell.rows);
    const missing = height + CELL_PADDING * 2 - heights.slice(start, end).reduce((sum, value) => sum + value, 0);
    if (missing > 0) heights[end - 1] += missing;
  }
  const tops = runningTotals(heights);
  const ops: LayoutOp[] = [];
  for (const { cell, width, height, ops: content } of drawn) {
    const top = tops[cell.row - first];
    const bottom = tops[Math.min(heights.length, cell.row - first + cell.rows)];
    const vertical = String(cell.node.attrs?.vAlign ?? 'top');
    const room = Math.max(0, bottom - top - height - CELL_PADDING * 2);
    const offset = vertical === 'bottom' ? room : vertical === 'middle' || vertical === 'center' ? room / 2 : 0;
    ops.push({ kind: 'rect', x: edges[cell.column], y: top, width, height: bottom - top, fill: safeCssColor(cell.node.attrs?.backgroundColor) ?? (cell.node.type === 'tableHeader' ? HEADER_FILL : undefined), stroke: RULE });
    for (const op of content) ops.push(moveOp(op, edges[cell.column] + CELL_PADDING, top + CELL_PADDING + offset));
  }
  return { height: tops.at(-1)!, ops };
}

function* tableStrips(node: JSONContent, width: number, context: Context): Generator<Strip> {
  const cells: Cell[] = [];
  const { rows, merges } = conversionTableGrid(node, (cell, row, column) => cells.push({ node: cell, row, column, rows: 1, columns: 1 }), () => '');
  const spans = new Map(merges.map((merge) => [`${merge.s.r}:${merge.s.c}`, merge]));
  for (const cell of cells) {
    const merge = spans.get(`${cell.row}:${cell.column}`);
    if (merge) { cell.rows = merge.e.r - merge.s.r + 1; cell.columns = merge.e.c - merge.s.c + 1; }
  }
  const count = rows.reduce((most, row) => Math.max(most, row.length), 1);
  for (const [index, column] of columnGroups(cells, count).entries()) {
    const from = index * COLUMN_GROUP;
    const to = Math.min(count, from + COLUMN_GROUP);
    if (count > COLUMN_GROUP) {
      yield* paragraphStrips({ type: 'paragraph', content: [{ type: 'text', text: to - from > 1 ? `Cột ${from + 1}–${to}` : `Cột ${to}` }] }, baseStyle(14, { bold: true }), width, context).map((strip) => ({ ...strip, keep: true }));
      yield gap(4, true);
    }
    const group = fittedCells(column, to - from, width, context);
    const widths = columnWidths(group, to - from, width, context);
    const byRow = new Map<number, Cell[]>();
    for (const cell of group) {
      const row = byRow.get(cell.row);
      if (row) row.push(cell);
      else byRow.set(cell.row, [cell]);
    }
    for (let row = 0; row < rows.length;) {
      let last = row;
      const members: Cell[] = [];
      for (let current = row; current <= last; current += 1) for (const cell of byRow.get(current) ?? []) {
        members.push(cell);
        last = Math.min(rows.length - 1, Math.max(last, cell.row + cell.rows - 1));
      }
      yield rowGroupStrip(members, row, last, widths, context);
      row = last + 1;
    }
    yield gap(16);
  }
}

function* codeStrips(node: JSONContent, base: TextStyle, width: number, context: Context): Generator<Strip> {
  const style = { ...base, size: Math.min(13, base.size), family: 'mono' as const };
  const pad = 10;
  const edge = (): Strip => ({ height: 6, ops: [{ kind: 'rect', x: 0, y: 0, width, height: 6, fill: CODE_FILL }] });
  yield edge();
  for (const strip of paragraphStrips({ content: [{ type: 'text', text: conversionNodeText(node).replace(/\t/g, '    ') }] }, style, width - pad * 2, context)) {
    const shifted = indented(strip, pad);
    yield { ...shifted, ops: [{ kind: 'rect', x: 0, y: 0, width, height: strip.height + 0.5, fill: CODE_FILL }, ...shifted.ops] };
  }
  yield edge();
  yield gap(base.size * 0.5);
}

function* blockStrips(nodes: JSONContent[], base: TextStyle, width: number, context: Context): Generator<Strip> {
  for (const node of nodes) {
    switch (node.type) {
      case 'pageBreak': yield { height: 0, ops: [], pageBreak: true }; break;
      case 'horizontalRule': yield { height: 24, ops: [{ kind: 'rect', x: 0, y: 12, width, height: 0.75, fill: RULE }] }; break;
      case 'image': yield* paragraphStrips({ content: [node], attrs: node.attrs }, base, width, context); yield gap(8); break;
      case 'table': yield* tableStrips(node, width, context); break;
      case 'codeBlock': yield* codeStrips(node, base, width, context); break;
      case 'bulletList': case 'orderedList': case 'taskList': yield* listStrips(node, base, width, context); break;
      case 'blockquote':
        for (const strip of blockStrips(node.content ?? [], { ...base, color: MUTED }, width - QUOTE_INDENT * 2, context)) yield indented(strip, QUOTE_INDENT);
        break;
      case 'heading': {
        const size = base.size < 16 ? base.size + 2 : Math.max(18, 30 - (Number(node.attrs?.level) || 1) * 3);
        yield gap(size * 0.4);
        for (const strip of paragraphStrips(node, { ...base, size, bold: true }, width, context)) yield { ...strip, keep: true };
        yield gap(size * 0.3, true);
        break;
      }
      case 'paragraph':
        yield* paragraphStrips(node, base, width, context);
        yield gap(base.size * 0.5);
        break;
      default:
        if (node.content?.length) yield* blockStrips(node.content, base, width, context);
    }
  }
}

const opTop = (op: LayoutOp) => op.kind === 'text' ? op.y - op.style.size : op.y;
const opBottom = (op: LayoutOp) => op.kind === 'text' ? op.y + op.style.size * 0.3 : op.y + op.height;

function tallStrip(strip: Strip) {
  const entries = strip.ops.map((op, index) => ({ op, index, top: opTop(op) })).sort((a, b) => a.top - b.top || a.index - b.index);
  let open: typeof entries = [];
  let next = 0;
  let start = 0;
  return {
    remaining: () => strip.height - start,
    take(room: number): Strip {
      const limit = start + room;
      const candidates = open;
      while (next < entries.length && entries[next].top < limit) candidates.push(entries[next++]);
      let cut = limit;
      for (let moved = true; moved;) {
        moved = false;
        for (const { op, top } of candidates) if (op.kind !== 'rect' && top < cut - 0.01 && opBottom(op) > cut + 0.01) { cut = top; moved = true; }
      }
      const hanging = candidates.filter(({ op, top }) => op.kind !== 'rect' && top < limit - 0.01 && opBottom(op) > limit + 0.01);
      const deferred = (cut <= start || limit - cut > MAX_BREAK_GAP) && hanging.every(({ op, top }) => op.kind === 'text' && top > start + 0.01 && opBottom(op) - limit <= PAGE_MARGIN / 2);
      if (cut <= start || deferred) cut = limit;
      const resume = deferred ? Math.min(cut, ...hanging.map(({ top }) => top)) : cut;
      const waiting = new Set(deferred ? hanging : []);
      const shown: typeof entries = [];
      open = [];
      for (const entry of candidates) {
        const { op, top } = entry;
        if (op.kind !== 'rect') (top < cut - 0.01 && !waiting.has(entry) ? shown : open).push(entry);
        else {
          const from = Math.max(op.y, start);
          if (from < cut) shown.push({ ...entry, op: { ...op, y: from, height: Math.min(op.y + op.height, cut) - from } });
          if (op.y + op.height > cut) open.push(entry);
        }
      }
      const offset = start;
      start = resume;
      return { height: cut - offset, ops: shown.sort((a, b) => a.index - b.index).map(({ op }) => moveOp(op, 0, -offset)) };
    },
  };
}

function* documentStrips(json: JSONContent, context: Context): Generator<Strip> {
  yield* blockStrips(json.type === 'doc' ? json.content ?? [] : [json], baseStyle(16), CONTENT_WIDTH, context);
  if (!context.notes.length) return;
  yield { height: 24, ops: [{ kind: 'rect', x: 0, y: 12, width: CONTENT_WIDTH / 3, height: 0.75, fill: RULE }], keep: true };
  yield* blockStrips([{ type: 'orderedList', content: context.notes.map((text) => ({ type: 'listItem', content: [{ type: 'paragraph', content: text ? [{ type: 'text', text }] : [] }] })) }], baseStyle(13), CONTENT_WIDTH, context);
}

export function* layoutConversionPages(json: JSONContent, input: LayoutInput): Generator<LayoutOp[]> {
  const context: Context = { ...input, notes: [] };
  let page: LayoutOp[] = [];
  let y = 0;
  let produced = false;
  const finish = () => {
    produced = true;
    const done = page;
    page = [];
    y = 0;
    return done;
  };
  const add = (strip: Strip) => {
    for (const op of strip.ops) page.push(moveOp(op, PAGE_MARGIN, PAGE_MARGIN + y));
    y += strip.height;
  };
  let held: Strip[] = [];
  function* place(group: Strip[]): Generator<LayoutOp[]> {
    const height = group.reduce((sum, strip) => sum + strip.height, 0);
    if (y && height <= input.pageHeight && y + height > input.pageHeight) yield finish();
    for (const strip of group) {
      if (strip.gap) { if (y) y += strip.height; continue; }
      if (y && y + strip.height > input.pageHeight && strip.height <= input.pageHeight) yield finish();
      if (y + strip.height <= input.pageHeight + 0.01) { add(strip); continue; }
      const tall = tallStrip(strip);
      while (y + tall.remaining() > input.pageHeight + 0.01) {
        add(tall.take(input.pageHeight - y));
        yield finish();
      }
      const height = tall.remaining();
      add({ ...tall.take(Infinity), height });
    }
  }
  for (const strip of documentStrips(withListMarkers(json), context)) {
    if (strip.pageBreak) {
      yield* place(held);
      held = [];
      if (page.length) yield finish();
      continue;
    }
    if (strip.gap && !strip.keep && !held.length) { if (y) y += strip.height; continue; }
    held.push(strip);
    if (strip.keep || strip.gap) continue;
    const current = held;
    held = [];
    yield* place(current);
  }
  yield* place(held);
  if (page.length || !produced) yield finish();
}
