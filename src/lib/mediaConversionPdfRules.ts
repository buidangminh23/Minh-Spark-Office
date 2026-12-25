import type { PDFPageProxy } from 'pdfjs-dist/types/src/display/api';
import type { PdfTextSpan } from './mediaConversionPdfGlyphs';
import type { PageRule } from './mediaConversionTables';

type Matrix = number[];
type RuleOps = Record<'save' | 'restore' | 'transform' | 'paintFormXObjectBegin' | 'paintFormXObjectEnd' | 'beginGroup' | 'endGroup' | 'constructPath' | 'setFillRGBColor' | 'setStrokeRGBColor'
  | 'stroke' | 'closeStroke' | 'fill' | 'eoFill' | 'fillStroke' | 'eoFillStroke' | 'closeFillStroke' | 'closeEOFillStroke', number>;
type Operations = { fnArray: number[]; argsArray: unknown[] };

const MOVE = 0, LINE = 1, CURVE = 2, QUADRATIC = 3, CLOSE = 4;
const MAX_THICKNESS = 3;
const MIN_LENGTH = 5;
const MAX_RULES = 20_000;
const WHITE = /^#f{6}$/i;

const multiply = (m: Matrix, n: Matrix): Matrix => [
  m[0] * n[0] + m[2] * n[1], m[1] * n[0] + m[3] * n[1],
  m[0] * n[2] + m[2] * n[3], m[1] * n[2] + m[3] * n[3],
  m[0] * n[4] + m[2] * n[5] + m[4], m[1] * n[4] + m[3] * n[5] + m[5],
];

function subpaths(path: ArrayLike<number>, matrix: Matrix): { points: number[][]; curved: boolean }[] {
  const paths: { points: number[][]; curved: boolean }[] = [];
  const point = (index: number) => [matrix[0] * path[index] + matrix[2] * path[index + 1] + matrix[4], matrix[1] * path[index] + matrix[3] * path[index + 1] + matrix[5]];
  for (let i = 0; i < path.length;) {
    const code = path[i++];
    if (code === MOVE) { paths.push({ points: [point(i)], curved: false }); i += 2; continue; }
    const current = paths.at(-1);
    if (!current) return paths;
    if (code === LINE) { current.points.push(point(i)); i += 2; }
    else if (code === CURVE || code === QUADRATIC) { i += code === CURVE ? 6 : 4; current.points.push(point(i - 2)); current.curved = true; }
    else if (code === CLOSE) current.points.push(current.points[0]);
    else return paths;
  }
  return paths;
}

const boxOf = (points: number[][]): PageRule => ({
  x0: Math.min(...points.map(([x]) => x)), y0: Math.min(...points.map(([, y]) => y)),
  x1: Math.max(...points.map(([x]) => x)), y1: Math.max(...points.map(([, y]) => y)),
});

export function pathRules(operations: Operations, ops: RuleOps, viewport: Matrix): PageRule[] {
  const rules: PageRule[] = [];
  const stroked = new Set([ops.stroke, ops.closeStroke, ops.fillStroke, ops.eoFillStroke, ops.closeFillStroke, ops.closeEOFillStroke]);
  const filled = new Set([ops.fill, ops.eoFill, ops.fillStroke, ops.eoFillStroke, ops.closeFillStroke, ops.closeEOFillStroke]);
  const add = (box: PageRule, thickness: number) => {
    const [short, long] = [box.x1 - box.x0, box.y1 - box.y0].sort((a, b) => a - b);
    if (short <= thickness && long >= MIN_LENGTH) rules.push(box);
  };
  let state = { matrix: viewport, fill: '', stroke: '' };
  const stack: (typeof state)[] = [];
  for (const [index, operation] of operations.fnArray.entries()) {
    const args = operations.argsArray[index] as unknown[] | null;
    if (operation === ops.save) stack.push({ ...state });
    else if (operation === ops.paintFormXObjectBegin || operation === ops.beginGroup) {
      stack.push({ ...state });
      const matrix = operation === ops.beginGroup ? (args?.[0] as { matrix?: Matrix } | undefined)?.matrix : args?.[0] as Matrix | null;
      if (matrix) state.matrix = multiply(state.matrix, matrix);
    } else if (operation === ops.restore || operation === ops.paintFormXObjectEnd || operation === ops.endGroup) state = stack.pop() ?? state;
    else if (operation === ops.transform) state.matrix = multiply(state.matrix, args as Matrix);
    else if (operation === ops.setFillRGBColor) state.fill = String(args?.[0]);
    else if (operation === ops.setStrokeRGBColor) state.stroke = String(args?.[0]);
    else if (operation === ops.constructPath) {
      const [paint, data] = args as [number, [ArrayLike<number> | null] | null];
      const stroke = stroked.has(paint) && !WHITE.test(state.stroke);
      const fill = filled.has(paint) && !WHITE.test(state.fill);
      if (!data?.[0]?.length || (!stroke && !fill)) continue;
      for (const { points, curved } of subpaths(data[0], state.matrix)) {
        if (fill && !curved && points.length > 2) add(boxOf(points), MAX_THICKNESS);
        if (stroke) for (let i = 1; i < points.length; i += 1) if (!curved) add(boxOf([points[i - 1], points[i]]), 0.5);
      }
      if (rules.length > MAX_RULES) return [];
    }
  }
  return rules;
}

export type TextRuns = { widths: Map<string, Map<string, number>>; texts: string[] };
const compact = (text: string) => text.replace(/\s+/gu, '');

function runsOf(operations: Operations, ops: { setFont: number; showText: number; save: number; restore: number }): TextRuns {
  const widths: TextRuns['widths'] = new Map();
  const texts: string[] = [];
  const stack: string[] = [];
  let font = '';
  for (const [index, operation] of operations.fnArray.entries()) {
    const args = operations.argsArray[index] as unknown[];
    if (operation === ops.save) stack.push(font);
    else if (operation === ops.restore) font = stack.pop() ?? font;
    else if (operation === ops.setFont) font = String(args[0]);
    else if (operation === ops.showText && Array.isArray(args[0])) {
      const known = widths.get(font) ?? new Map<string, number>();
      widths.set(font, known);
      let text = '';
      for (const glyph of args[0] as ({ unicode?: string; width?: number } | number | null)[]) {
        if (!glyph || typeof glyph !== 'object' || typeof glyph.unicode !== 'string' || typeof glyph.width !== 'number') continue;
        known.set(glyph.unicode, glyph.width / 1000);
        text += glyph.unicode;
      }
      texts.push(compact(text));
    }
  }
  return { widths, texts };
}

type Seam = { before: string; after: string; left: number; right: number; parts: [PdfTextSpan, PdfTextSpan] };

export function spanSeams(span: PdfTextSpan, runs: TextRuns): Seam[] {
  const { item, line } = span;
  const widths = runs.widths.get(item.fontName);
  const scale = Math.hypot(item.transform[0], item.transform[1]);
  const characters = [...item.str];
  if (!widths || characters.some((character) => character.trim() && !widths.has(character))) return [];
  const advance = (text: string) => [...text].reduce((sum, character) => sum + (widths.get(character) ?? 0.25) * scale, 0);
  const spaced = characters.some((character) => !character.trim());
  return characters.flatMap((character, index): Seam[] => {
    if (!index || (character.trim() && characters[index - 1].trim() && spaced)) return [];
    const before = characters.slice(0, index).join('').trim();
    const after = characters.slice(index).join('').trim();
    if (!before || !after) return [];
    const left = line.x + advance(before);
    const right = line.x + line.width - advance(after);
    const width = line.x + line.width - right;
    return [{ before: compact(before), after: compact(after), left, right, parts: [
      { item, line: { ...line, text: before, width: left - line.x } },
      { item: { ...item, str: after, width }, line: { ...line, text: after, x: right, width } },
    ] }];
  });
}

function splitSpan(span: PdfTextSpan, edges: number[], runs: TextRuns): PdfTextSpan[] {
  const seams = spanSeams(span, runs);
  for (const edge of edges) {
    const seam = seams.find(({ before, after, left, right }) => left <= edge + 1.5 && right >= edge - 1.5 && right - left >= 0.5
      && !runs.texts.some((text) => text.includes(`${before.slice(-6)}${after.slice(0, 6)}`)));
    if (seam) return [seam.parts[0], ...splitSpan(seam.parts[1], edges.filter((other) => other > seam.right), runs)];
  }
  return [span];
}

export async function textRuns(page: PDFPageProxy): Promise<TextRuns> {
  const [operations, { OPS }] = await Promise.all([page.getOperatorList(), import('pdfjs-dist/legacy/build/pdf.mjs')]);
  return runsOf(operations, OPS);
}

export async function splitAtRules(page: PDFPageProxy, spans: PdfTextSpan[], rules: PageRule[]): Promise<PdfTextSpan[]> {
  const vertical = rules.filter((rule) => rule.y1 - rule.y0 > rule.x1 - rule.x0);
  if (!vertical.length) return spans;
  const crossed = new Map<PdfTextSpan, number[]>();
  for (const span of spans) {
    const { x, y, width, height, rotated } = span.line;
    if (rotated || span.item.dir !== 'ltr') continue;
    const middle = y + height / 2;
    const edges = vertical.filter((rule) => rule.y0 <= middle && rule.y1 >= middle).map((rule) => (rule.x0 + rule.x1) / 2).filter((edge) => edge > x + 1 && edge < x + width - 1).sort((a, b) => a - b);
    if (edges.length) crossed.set(span, edges);
  }
  if (!crossed.size) return spans;
  const runs = await textRuns(page);
  return spans.flatMap((span) => crossed.has(span) ? splitSpan(span, crossed.get(span)!, runs) : [span]);
}

export async function pageRules(page: PDFPageProxy, viewport: Matrix): Promise<PageRule[]> {
  const [operations, { OPS }] = await Promise.all([page.getOperatorList(), import('pdfjs-dist/legacy/build/pdf.mjs')]);
  return pathRules(operations, OPS as unknown as RuleOps, viewport);
}
