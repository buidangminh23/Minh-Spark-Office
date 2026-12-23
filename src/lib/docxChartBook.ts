import JSZip from 'jszip';
import type { ObjectPart } from './docShapeBlocks';
import type { Cache } from './docxChart';
import { partPath } from './docxObjects';
import { localName } from './miniXml';
import { offsetFormula } from './xlsxFormula';
import { readRelationships, relsPathOf } from './xlsxPreserve';
import { applyPatches, escapeXml, parseSpans, part, partsOf, withAttribute, type Patch, type SpanNode } from './xmlSpans';

const WORKBOOK = 'xl/workbook.xml';
const MAX_NAME_DEPTH = 4;
const MAX_CELLS = 20_000;
const BEFORE_CALCULATION = new Set(['sheets', 'functionGroups', 'externalReferences', 'definedNames']);

const LINKED = 'Số liệu của biểu đồ này nằm trong tệp Excel liên kết hoặc tệp chưa ghi được, nên ở đây chỉ sửa được tiêu đề.';
const FORMULA = 'Số liệu của biểu đồ này được tính bằng công thức trong bảng Excel kèm theo. Muốn sửa số liệu, hãy đánh dấu ô “Thay công thức bằng số”.';
const RANGE = 'Vùng số liệu của biểu đồ này trong bảng Excel kèm theo chưa ghi được, nên ở đây chỉ sửa được tiêu đề.';
const SHARED = 'Một ô trong bảng Excel kèm theo được dùng ở nhiều chỗ của biểu đồ. Hãy nhập cùng một giá trị ở các chỗ đó.';
const HEADER = 'Tên chuỗi này là tên cột trong bảng Excel kèm theo nên không được để trống, trùng nhau hoặc đang dùng trong công thức.';

interface Sheet {
  path: string;
  xml: string;
  data?: SpanNode;
  arrays: Area[];
  tables: { path: string; xml: string }[];
}

export interface ChartBook {
  zip: JSZip;
  path: string;
  workbook: string;
  root: SpanNode;
  sheets: Map<string, Sheet>;
  names: Map<string, string>;
  formulas: boolean;
  structured: boolean;
  chain?: { path: string; removed: BookPlan };
}

export type CellEdit = { cache: Cache; next: string[] };
export type BookPlan = Map<string, string | null>;

type Area = { left: number; top: number; right: number; bottom: number };
type Cell = { sheet: string; column: number; row: number };
type WrittenCell = Cell & { value: string; numeric: boolean };

const prefixOf = (node: SpanNode) => node.name.slice(0, node.name.lastIndexOf(':') + 1);
const sheetKey = (name: string) => name.toLowerCase();
const cellKey = ({ sheet, column, row }: Cell) => `${column}:${row}:${sheet}`;
const columnNumber = (letters: string) => [...letters.toUpperCase()].reduce((sum, letter) => sum * 26 + letter.charCodeAt(0) - 64, 0);

function columnName(column: number): string {
  let [left, name] = [column, ''];
  while (left > 0) {
    name = String.fromCharCode(65 + ((left - 1) % 26)) + name;
    left = Math.floor((left - 1) / 26);
  }
  return name;
}

const AREA = /^\$?([A-Z]{1,3})\$?(\d{1,7})(?::\$?([A-Z]{1,3})\$?(\d{1,7}))?$/i;

function areaOf(reference: string): Area | undefined {
  const match = AREA.exec(reference);
  if (!match) return undefined;
  const [left, top] = [columnNumber(match[1]), Number(match[2])];
  return { left, top, right: match[3] ? columnNumber(match[3]) : left, bottom: match[4] ? Number(match[4]) : top };
}

const holds = (area: Area, column: number, row: number) => column >= area.left && column <= area.right && row >= area.top && row <= area.bottom;

const spansNamed = (node: SpanNode | undefined, name: string): SpanNode[] => (node ? [...(localName(node.name) === name ? [node] : []), ...node.children.flatMap((item) => spansNamed(item, name))] : []);

export async function openChartBook({ linked, part: item }: { linked: boolean; part?: ObjectPart }): Promise<ChartBook | null | undefined> {
  if (!linked) return undefined;
  if (!item) return null;
  try {
    return await readBook(await JSZip.loadAsync(item.data, { base64: true }));
  } catch {
    return null;
  }
}

async function readBook(zip: JSZip): Promise<ChartBook | null> {
  const has = (path: string) => Boolean(zip.file(path));
  const read = async (path: string) => (await zip.file(path)?.async('string')) ?? '';
  const main = readRelationships(await read('_rels/.rels')).find((item) => /\/officeDocument$/.test(item.type));
  const path = main ? partPath('', main.target, has) : WORKBOOK;
  const workbook = await read(path);
  const root = parseSpans(workbook);
  if (!root) return null;
  const links = readRelationships(await read(relsPathOf(path)));
  const names = new Map(partsOf(part(root, 'definedNames'), 'definedName').filter((item) => item.attrs.localSheetId === undefined).map((item) => [sheetKey(item.attrs.name ?? ''), item.text]));
  const book: ChartBook = { zip, path, workbook, root, sheets: new Map(), names, formulas: false, structured: [...names.values()].some((text) => text.includes('[')) };
  for (const item of partsOf(part(root, 'sheets'), 'sheet')) {
    const id = Object.entries(item.attrs).find(([name]) => name.endsWith(':id'))?.[1];
    const target = links.find((link) => link.id === id && /\/worksheet$/.test(link.type))?.target;
    if (!target) continue;
    const own = partPath(path, target, has);
    const xml = await read(own);
    const data = part(parseSpans(xml), 'sheetData');
    const formulas = spansNamed(data, 'f');
    book.formulas ||= formulas.length > 0;
    book.structured ||= formulas.some((formula) => formula.text.includes('['));
    const tables = readRelationships(await read(relsPathOf(own))).filter((link) => /\/table$/.test(link.type)).map((link) => partPath(own, link.target, has));
    book.sheets.set(sheetKey(item.attrs.name ?? ''), {
      path: own, xml, data,
      arrays: formulas.flatMap((formula) => (/^(?:array|dataTable)$/.test(formula.attrs.t ?? '') ? areaOf(formula.attrs.ref ?? '') ?? [] : [])),
      tables: await Promise.all(tables.map(async (table) => ({ path: table, xml: await read(table) }))),
    });
  }
  book.chain = await calculationChain(zip, path);
  return book;
}

async function calculationChain(zip: JSZip, workbook: string): Promise<ChartBook['chain']> {
  const [rels, types] = [relsPathOf(workbook), '[Content_Types].xml'];
  const [relations, listed] = await Promise.all([rels, types].map(async (path) => (await zip.file(path)?.async('string')) ?? ''));
  const link = readRelationships(relations).find((item) => /\/calcChain$/.test(item.type));
  if (!link) return undefined;
  const path = partPath(workbook, link.target, (item) => Boolean(zip.file(item)));
  const without = (xml: string, drop: (item: SpanNode) => boolean) => applyPatches(xml, (parseSpans(xml)?.children ?? []).filter(drop).map(({ start, end }) => ({ start, end, text: '' })));
  return { path, removed: new Map([
    [path, null],
    [rels, without(relations, (item) => item.attrs.Id === link.id)],
    [types, without(listed, (item) => item.attrs.PartName?.replace(/^\//, '').toLowerCase() === path.toLowerCase())],
  ]) };
}

const UNION = /(?:'(?:[^']|'')*'|[^',])+/g;
const SHEET_AREA = /^(?:'((?:[^']|'')+)'|([^'!()[\],\s]+))!(.+)$/;

function cellsOf(formula: string, book: ChartBook, depth = 0): Cell[] | undefined {
  const written = formula.trim().replace(/^=/, '');
  const list = /^\((.*)\)$/s.exec(written)?.[1] ?? written;
  const pieces = list.match(UNION)?.map((item) => item.trim()) ?? [];
  const cells: Cell[] = [];
  for (const piece of pieces) {
    const match = SHEET_AREA.exec(piece);
    const area = match && areaOf(match[3]);
    if (!area) {
      const name = book.names.get(sheetKey(piece.replace(/^\[0\]!/, '').replace(/^.*!/, '')));
      const inner = name !== undefined && depth < MAX_NAME_DEPTH ? cellsOf(name, book, depth + 1) : undefined;
      if (!inner) return undefined;
      cells.push(...inner);
      continue;
    }
    const sheet = sheetKey(match[1]?.replace(/''/g, "'") ?? match[2]);
    const { left, top, right, bottom } = area;
    if (!book.sheets.has(sheet) || (left !== right && top !== bottom) || right < left || bottom < top || right - left + bottom - top >= MAX_CELLS) return undefined;
    for (let step = 0; step <= right - left + bottom - top; step += 1) cells.push({ sheet, column: left === right ? left : left + step, row: top === bottom ? top : top + step });
  }
  return cells.length ? cells : undefined;
}

const cellAt = (node: SpanNode) => areaOf(node.attrs.r ?? '');
const isArray = (formula: SpanNode | undefined) => /^(?:array|dataTable)$/.test(formula?.attrs.t ?? '');

function withValues(sheet: Sheet, charted: Cell[]): Sheet {
  const own = new Set(charted.map(({ column, row }) => `${column}:${row}`));
  const patches: Patch[] = [];
  const masters = new Map<string, { at: Area; text: string }>();
  const followers: { at: Area; formula: SpanNode; group: string }[] = [];
  for (const cell of partsOf(sheet.data, 'row').flatMap((row) => partsOf(row, 'c'))) {
    const formula = part(cell, 'f');
    const at = cellAt(cell);
    if (!formula || !at) continue;
    const covered = isArray(formula) ? areaOf(formula.attrs.ref ?? '') ?? at : at;
    const frozen = own.has(`${at.left}:${at.top}`) || (isArray(formula) && charted.some(({ column, row }) => holds(covered, column, row)));
    const group = formula.attrs.t === 'shared' ? formula.attrs.si ?? '' : undefined;
    if (frozen) {
      patches.push({ start: cell.start, end: cell.inner, text: ['cm', 'vm'].reduce((tag, name) => withAttribute(tag, name, undefined), sheet.xml.slice(cell.start, cell.inner)) }, { start: formula.start, end: formula.end, text: '' });
      if (group !== undefined && formula.text) masters.set(group, { at, text: formula.text });
    } else if (group !== undefined && !formula.text) followers.push({ at, formula, group });
  }
  for (const { at, formula, group } of followers) {
    const master = masters.get(group);
    if (master) patches.push({ start: formula.start, end: formula.end, text: `<${formula.name}>${escapeXml(offsetFormula(master.text, at.top - master.at.top, at.left - master.at.left))}</${formula.name}>` });
  }
  if (!patches.length) return sheet;
  const xml = applyPatches(sheet.xml, patches);
  return { ...sheet, xml, data: part(parseSpans(xml), 'sheetData'), arrays: sheet.arrays.filter((area) => !charted.some(({ column, row }) => holds(area, column, row))) };
}

function hasTotal(xml: string, charted: Cell[]): boolean {
  const table = parseSpans(xml);
  const area = areaOf(table?.attrs.ref ?? '');
  return !!area && Number(table?.attrs.totalsRowCount) > 0 && charted.some(({ column, row }) => row === area.bottom && holds(area, column, row));
}

const hasValue = ({ data }: Sheet, { column, row }: Cell) => {
  const cell = partsOf(partsOf(data, 'row').find((item) => Number(item.attrs.r) === row), 'c').find((item) => item.attrs.r === `${columnName(column)}${row}`);
  return !cell || !part(cell, 'f') || Boolean(part(cell, 'v'));
};

export function countsByFormula(edits: CellEdit[], book: ChartBook | null | undefined): boolean {
  if (!book) return false;
  const cells = edits.flatMap(({ cache }) => (cache.range ? cellsOf(cache.formula, book) ?? [] : []));
  return [...new Set(cells.map(({ sheet }) => sheet))].some((name) => {
    const { data, arrays } = book.sheets.get(name)!;
    const own = cells.filter(({ sheet }) => sheet === name);
    const keys = new Set(own.map(({ column, row }) => `${columnName(column)}${row}`));
    return arrays.some((area) => own.some(({ column, row }) => holds(area, column, row))) || partsOf(data, 'row').some((row) => partsOf(row, 'c').some((cell) => part(cell, 'f') && keys.has(cell.attrs.r ?? '')));
  });
}

export function planCells(chart: SpanNode, edits: CellEdit[], book: ChartBook | null | undefined, freeze = false): BookPlan | string {
  const plan: BookPlan = new Map();
  const changed = edits.some(({ cache, next }) => cache.range && next.some((value, index) => value !== cache.values[index]));
  if (!changed || book === undefined) return plan;
  if (!book) return LINKED;

  const wanted = new Map<string, WrittenCell>();
  const places: { cell: Cell; value: string }[] = [];
  for (const { cache, next } of edits) {
    if (!cache.range) continue;
    const cells = cellsOf(cache.formula, book);
    if (!cells || cells.length !== next.length) return RANGE;
    cells.forEach((cell, index) => {
      places.push({ cell, value: next[index] });
      if (next[index] !== cache.values[index] || (freeze && next[index] && !hasValue(book.sheets.get(cell.sheet)!, cell))) wanted.set(cellKey(cell), { ...cell, value: next[index], numeric: cache.numeric });
    });
  }
  if (places.some(({ cell, value }) => (wanted.get(cellKey(cell))?.value ?? value) !== value)) return SHARED;
  const own = new Set(edits.map(({ cache }) => cache.range));
  if (spansNamed(chart, 'f').some((item) => !own.has(item) && cellsOf(item.text, book)?.some((cell) => wanted.has(cellKey(cell))))) return RANGE;

  for (const sheet of new Set(places.map(({ cell }) => cell.sheet))) {
    const source = book.sheets.get(sheet)!;
    const charted = places.flatMap(({ cell }) => (cell.sheet === sheet ? [cell] : []));
    const target = freeze ? withValues(source, charted) : source;
    if (target !== source) for (const [path, xml] of book.chain?.removed ?? []) plan.set(path, xml);
    const written = writeCells(target, charted, [...wanted.values()].filter((cell) => cell.sheet === sheet));
    if (typeof written !== 'string') return written.problem;
    if (written !== source.xml) plan.set(target.path, written);
    for (const table of target.tables) {
      if (target !== source && hasTotal(table.xml, charted)) return RANGE;
      const renamed = renamedTable(table.xml, [...wanted.values()].filter((cell) => cell.sheet === sheet), book.structured);
      if (renamed === undefined) return HEADER;
      if (renamed !== table.xml) plan.set(table.path, renamed);
    }
  }
  if (book.formulas) plan.set(book.path, recalculated(book));
  return plan;
}

const isNumber = (value: string) => value !== '' && String(Number(value)) === value;

function cellXml(prefix: string, { column, row, value, numeric }: WrittenCell, known: SpanNode | undefined): string {
  const style = known?.attrs.s;
  const head = `<${prefix}c r="${columnName(column)}${row}"${style ? ` s="${escapeXml(style)}"` : ''}`;
  if (!value) return `${head}/>`;
  const counted = numeric || (isNumber(value) && /^n?$/.test(known?.attrs.t ?? '') && Boolean(part(known, 'v')));
  return counted ? `${head}><${prefix}v>${escapeXml(value)}</${prefix}v></${prefix}c>` : `${head} t="inlineStr"><${prefix}is><${prefix}t xml:space="preserve">${escapeXml(value)}</${prefix}t></${prefix}is></${prefix}c>`;
}

function writeCells({ xml, data, arrays }: Sheet, charted: Cell[], cells: WrittenCell[]): string | { problem: string } {
  if (!data) return { problem: RANGE };
  const rows = new Map(partsOf(data, 'row').map((row) => [Number(row.attrs.r), { row, cells: new Map(partsOf(row, 'c').map((cell) => [columnNumber(/^[A-Z]+/i.exec(cell.attrs.r ?? '')?.[0] ?? ''), cell])) }]));
  if (partsOf(data, 'row').some((row) => !row.attrs.r || partsOf(row, 'c').some((cell) => !cell.attrs.r))) return { problem: RANGE };
  if (charted.some(({ column, row }) => part(rows.get(row)?.cells.get(column), 'f') || arrays.some((area) => holds(area, column, row)))) return { problem: FORMULA };

  const prefix = prefixOf(data);
  const patches: Patch[] = [];
  const added = new Map<number, string>();
  const order = [...rows.keys()].sort((left, right) => left - right);
  const groups = new Map<number, WrittenCell[]>();
  for (const cell of cells) groups.set(cell.row, [...(groups.get(cell.row) ?? []), cell]);
  for (const [number, list] of [...groups].sort(([left], [right]) => left - right)) {
    list.sort((left, right) => left.column - right.column);
    const known = rows.get(number);
    if (!known) {
      const next = order.find((item) => item > number);
      const at = next === undefined ? data.close : rows.get(next)!.row.start;
      added.set(at, `${added.get(at) ?? ''}<${prefix}row r="${number}">${list.map((cell) => cellXml(prefix, cell, undefined)).join('')}</${prefix}row>`);
      continue;
    }
    const { row, cells: own } = known;
    if (row.close === row.end) {
      patches.push({ start: row.start, end: row.end, text: `${xml.slice(row.start, row.end).replace(/\s*\/>$/, '>')}${list.map((cell) => cellXml(prefix, cell, undefined)).join('')}</${row.name}>` });
      continue;
    }
    const columns = [...own.keys()].sort((left, right) => left - right);
    for (const cell of list) {
      const old = own.get(cell.column);
      const next = columns.find((item) => item > cell.column);
      const at = next === undefined ? row.close : own.get(next)!.start;
      if (old) patches.push({ start: old.start, end: old.end, text: cellXml(prefix, cell, old) });
      else added.set(at, `${added.get(at) ?? ''}${cellXml(prefix, cell, undefined)}`);
    }
  }
  if (added.size && data.close === data.end) return applyPatches(xml, [{ start: data.start, end: data.end, text: `${xml.slice(data.start, data.end).replace(/\s*\/>$/, '>')}${[...added.values()].join('')}</${data.name}>` }]);
  return applyPatches(xml, [...patches, ...[...added].map(([at, text]) => ({ start: at, end: at, text }))]);
}

function renamedTable(xml: string, cells: WrittenCell[], structured: boolean): string | undefined {
  const table = parseSpans(xml);
  const area = areaOf(table?.attrs.ref ?? '');
  if (!table || !area) return undefined;
  const inside = cells.filter((cell) => holds(area, cell.column, cell.row));
  if (Number(table.attrs.totalsRowCount) > 0 && inside.some((cell) => cell.row === area.bottom)) return undefined;
  const headers = table.attrs.headerRowCount === '0' ? [] : inside.filter((cell) => cell.row === area.top);
  if (!headers.length) return xml;
  const columns = partsOf(part(table, 'tableColumns'), 'tableColumn');
  const names = columns.map((item) => item.attrs.name ?? '');
  for (const cell of headers) names[cell.column - area.left] = cell.value;
  const taken = new Set(names.map((name) => name.toLowerCase()));
  if (structured || columns.length !== area.right - area.left + 1 || names.some((name) => !name) || taken.size !== names.length || columns.some((item) => part(item, 'calculatedColumnFormula') || part(item, 'totalsRowFormula'))) return undefined;
  return applyPatches(xml, headers.map((cell) => {
    const column = columns[cell.column - area.left];
    return { start: column.start, end: column.inner, text: withAttribute(xml.slice(column.start, column.inner), 'name', cell.value) };
  }));
}

function recalculated({ workbook, root }: ChartBook): string {
  const known = part(root, 'calcPr');
  if (known) return applyPatches(workbook, [{ start: known.start, end: known.inner, text: withAttribute(workbook.slice(known.start, known.inner), 'fullCalcOnLoad', '1') }]);
  const at = root.children.filter((item) => BEFORE_CALCULATION.has(localName(item.name))).at(-1)?.end;
  return at === undefined ? workbook : applyPatches(workbook, [{ start: at, end: at, text: `<${prefixOf(root)}calcPr fullCalcOnLoad="1"/>` }]);
}

export async function saveBook({ zip }: ChartBook, plan: BookPlan): Promise<string> {
  const copy = await JSZip.loadAsync(await zip.generateAsync({ type: 'uint8array' }));
  for (const [path, xml] of plan) {
    if (xml === null) copy.remove(path);
    else copy.file(path, xml);
  }
  return copy.generateAsync({ type: 'base64', compression: 'DEFLATE' });
}
