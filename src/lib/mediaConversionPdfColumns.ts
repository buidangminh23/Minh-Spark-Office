import type { PDFPageProxy } from 'pdfjs-dist/types/src/display/api';
import type { PdfTextSpan } from './mediaConversionPdfGlyphs';
import { spanSeams, textRuns, type TextRuns } from './mediaConversionPdfRules';

type Row = { y: number; height: number; spans: PdfTextSpan[] };
type Seam = ReturnType<typeof spanSeams>[number];

const MIN_GUTTER = 1.5;
const MIN_CELL_GAP = 0.8;
const LIST_LABEL = /[.):]$|^[^\p{L}\p{N}]+$/u;
const MAX_ROW_DISTANCE = 3;
const MAX_ROWS = 40;
const MIN_COLUMN_ROWS = 2;
const MIN_ALIGNED_ROWS = 3;
const ALIGNMENT = 1;

const rightOf = ({ line }: PdfTextSpan) => line.x + line.width;

function rowsOf(spans: PdfTextSpan[]): Row[] {
  const rows: Row[] = [];
  for (const span of spans.filter(({ line }) => !line.rotated).sort((a, b) => a.line.y - b.line.y)) {
    const last = rows.at(-1);
    if (last && span.line.y - last.y <= Math.min(last.height, span.line.height) * 0.3) last.spans.push(span);
    else rows.push({ y: span.line.y, height: span.line.height, spans: [span] });
  }
  for (const row of rows) row.spans.sort((a, b) => a.line.x - b.line.x);
  return rows;
}

const gutterAt = (row: Row, x: number) => {
  const next = row.spans.findIndex(({ line }) => line.x > x);
  return next > 0 && rightOf(row.spans[next - 1]) < x && row.spans[next].line.x - rightOf(row.spans[next - 1]) >= row.height * MIN_GUTTER;
};
const crosses = (row: Row, x: number) => row.spans.some((span) => span.line.x < x && rightOf(span) > x);

function* neighbours(rows: Row[], index: number): Generator<Row[]> {
  for (const step of [-1, 1]) {
    const block: Row[] = [];
    for (let next = index + step; next >= 0 && next < rows.length && block.length < MAX_ROWS && Math.abs(rows[next].y - rows[next - step].y) <= rows[index].height * MAX_ROW_DISTANCE; next += step) block.push(rows[next]);
    yield block;
  }
}

function mayJoinColumns(rows: Row[], index: number, span: PdfTextSpan): boolean {
  let columns = 0;
  for (const row of [...neighbours(rows, index)].flat()) {
    if (row.spans.some((other, position) => position && other.line.x - rightOf(row.spans[position - 1]) >= row.height * MIN_GUTTER
      && other.line.x > span.line.x && rightOf(row.spans[position - 1]) < rightOf(span))) columns += 1;
  }
  return columns >= MIN_COLUMN_ROWS;
}

const hasOtherCells = (row: Row) => row.spans.some((span, index) => index && span.line.x - rightOf(row.spans[index - 1]) >= row.height * MIN_CELL_GAP);

function drawnApart({ before, after }: Seam, runs: TextRuns): boolean {
  return runs.texts.some((text, index) => {
    const next = runs.texts[index + 1];
    return !!text && !!next && (before.endsWith(text) || text.endsWith(before)) && (after.startsWith(next) || next.startsWith(after));
  });
}

export async function splitAtColumns(page: PDFPageProxy, spans: PdfTextSpan[]): Promise<PdfTextSpan[]> {
  const rows = rowsOf(spans);
  const candidates = rows.flatMap((row, index) => !hasOtherCells(row) ? [] : row.spans.filter((span) => /\S\s+\S/u.test(span.item.str) && span.item.dir === 'ltr' && mayJoinColumns(rows, index, span)).map((span) => ({ span, index })));
  if (!candidates.length) return spans;
  const runs = await textRuns(page);
  const seams = new Map(candidates.map(({ span }) => [span, spanSeams(span, runs).filter((seam) => seam.right - seam.left >= 0.5 && drawnApart(seam, runs))]));
  const seamAt = (row: Row, x: number) => row.spans.flatMap((span) => seams.get(span) ?? []).find((seam) => seam.left <= x && seam.right >= x);
  const split = new Map<PdfTextSpan, PdfTextSpan[]>();
  for (const { span, index } of candidates) {
    const first = rows[index].spans[0] === span;
    const seam = seams.get(span)!.find(({ before, left, right }) => {
      if (first && LIST_LABEL.test(before)) return false;
      const x = (left + right) / 2;
      let columns = 0;
      let leftAligned = 1;
      let rightAligned = 1;
      for (const block of neighbours(rows, index)) {
        for (const row of block) {
          const other = seamAt(row, x);
          if (!other && crosses(row, x)) break;
          if (gutterAt(row, x)) columns += 1;
          if (Math.abs((other?.right ?? row.spans.find(({ line }) => line.x > x)?.line.x ?? Infinity) - right) <= ALIGNMENT) leftAligned += 1;
          const before = row.spans.findLast((entry) => rightOf(entry) < x);
          if (Math.abs((other?.left ?? (before ? rightOf(before) : Infinity)) - left) <= ALIGNMENT) rightAligned += 1;
        }
      }
      return columns >= MIN_COLUMN_ROWS && Math.max(leftAligned, rightAligned) >= MIN_ALIGNED_ROWS;
    });
    if (seam) split.set(span, [seam.parts[0], { ...seam.parts[1], line: { ...seam.parts[1].line, startsCell: true } }]);
  }
  return split.size ? spans.flatMap((span) => split.get(span) ?? [span]) : spans;
}
