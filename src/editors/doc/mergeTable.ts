import type { CellValue, WorkbookData } from '../../lib/sheetTypes';

type Records = { headers: string[]; rows: Record<string, string>[] };

export function recordsFromRows(table: string[][]): Records {
  const [head = [], ...body] = table.map((row) => Array.from(row, (cell) => String(cell ?? '').trim())).filter((row) => row.some(Boolean));
  const width = Math.max(head.length, ...body.map((row) => row.length));
  const names: string[] = [];
  const columns = Array.from({ length: width }, (_, index) => index).filter((index) => head[index] || body.some((row) => row[index]));
  for (const index of columns) {
    const name = head[index] || `Cột ${index + 1}`;
    let unique = name;
    for (let copy = 2; names.includes(unique); copy += 1) unique = `${name} (${copy})`;
    names.push(unique);
  }
  return { headers: names, rows: body.map((row) => Object.fromEntries(names.map((name, at) => [name, row[columns[at]] ?? '']))) };
}

function cellText(workbook: WorkbookData, cell: CellValue | undefined, format: (workbook: WorkbookData, cell: CellValue) => string) {
  if (!cell) return '';
  const style = typeof cell.s === 'string' ? workbook.styles?.[cell.s] : cell.s;
  const pattern = style?.n?.pattern;
  const plain = typeof cell.v === 'number' && cell.t !== 3 && (!pattern || pattern === '@' || pattern === 'General');
  return plain ? String(cell.v) : format(workbook, cell);
}

export function workbookRows(workbook: WorkbookData, format: (workbook: WorkbookData, cell: CellValue) => string): string[][] {
  const sheets = workbook.sheetOrder.flatMap((id) => workbook.sheets[id] ?? []);
  const cells = (sheets.find((sheet) => !sheet.hidden) ?? sheets[0])?.cellData ?? {};
  const rows = Object.keys(cells).map(Number).sort((a, b) => a - b);
  const width = rows.reduce((most, row) => Object.keys(cells[row]).reduce((widest, column) => Math.max(widest, Number(column) + 1), most), 0);
  return rows.map((row) => Array.from({ length: width }, (_, column) => cellText(workbook, cells[row][column], format)));
}
