export type TextPiece = { text: string; x: number; y: number; width: number; height: number };
export type TextLine = { y: number; height: number; pieces: TextPiece[] };
export type TextCell = { x: number; text: string };

const LINE_TOLERANCE = 0.5;
const SPACE_GAP_RATIO = 0.18;
const CELL_GAP_RATIO = 1.6;
const COLUMN_TOLERANCE = 12;

export function groupLines(pieces: TextPiece[]): TextLine[] {
  const sorted = pieces.filter((piece) => piece.text.trim()).sort((a, b) => a.y - b.y || a.x - b.x);
  const lines: TextLine[] = [];
  for (const piece of sorted) {
    const line = lines.find((item) => Math.abs(item.y - piece.y) <= Math.max(item.height, piece.height) * LINE_TOLERANCE);
    if (line) {
      line.pieces.push(piece);
      line.height = Math.max(line.height, piece.height);
    } else {
      lines.push({ y: piece.y, height: piece.height, pieces: [piece] });
    }
  }
  lines.forEach((line) => line.pieces.sort((a, b) => a.x - b.x));
  return lines.sort((a, b) => a.y - b.y);
}

export function lineCells(line: TextLine): TextCell[] {
  const cells: TextCell[] = [];
  let current: { x: number; end: number; text: string } | null = null;
  for (const piece of line.pieces) {
    const gap = current ? piece.x - current.end : 0;
    if (current && gap <= line.height * CELL_GAP_RATIO) {
      current.text += gap > line.height * SPACE_GAP_RATIO && !current.text.endsWith(' ') && !piece.text.startsWith(' ') ? ` ${piece.text}` : piece.text;
      current.end = Math.max(current.end, piece.x + piece.width);
    } else {
      if (current) cells.push({ x: current.x, text: current.text.trim() });
      current = { x: piece.x, end: piece.x + piece.width, text: piece.text };
    }
  }
  if (current) cells.push({ x: current.x, text: current.text.trim() });
  return cells.filter((cell) => cell.text);
}

export function lineText(line: TextLine): string {
  return lineCells(line).map((cell) => cell.text).join('\t');
}

export function tableRows(lines: TextLine[]): string[][] {
  const rows = lines.map(lineCells);
  const starts: number[] = [];
  for (const cell of rows.flat()) {
    if (!starts.some((x) => Math.abs(x - cell.x) <= COLUMN_TOLERANCE)) starts.push(cell.x);
  }
  starts.sort((a, b) => a - b);
  const columnOf = (x: number) => {
    let best = 0;
    starts.forEach((start, index) => { if (Math.abs(start - x) < Math.abs(starts[best] - x)) best = index; });
    return best;
  };
  return rows.map((cells) => {
    const row: string[] = [];
    for (const cell of cells) {
      let column = columnOf(cell.x);
      while (row[column] !== undefined) column++;
      row[column] = cell.text;
    }
    return Array.from({ length: row.length }, (_, i) => row[i] ?? '');
  });
}

export function parseCellValue(text: string): string | number {
  const value = text.trim();
  if (!/^-?[\d.,\s]+%?$/.test(value) || !/\d/.test(value)) return text;
  const percent = value.endsWith('%');
  let body = value.replace(/[%\s]/g, '');
  const lastComma = body.lastIndexOf(',');
  const lastDot = body.lastIndexOf('.');
  if (lastComma > lastDot) body = body.replace(/\./g, '').replace(',', '.');
  else if (lastDot > lastComma && /\.\d{3}$/.test(body) && body.split('.').length > 2) body = body.replace(/\./g, '');
  else if (lastDot > lastComma && /,\d{3}/.test(body)) body = body.replace(/,/g, '');
  else if (lastComma === -1 && /^-?\d{1,3}(\.\d{3})+$/.test(body)) body = body.replace(/\./g, '');
  const number = Number(body);
  if (!Number.isFinite(number)) return text;
  return percent ? number / 100 : number;
}
