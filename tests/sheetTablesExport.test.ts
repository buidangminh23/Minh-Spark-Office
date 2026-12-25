import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { test } from 'node:test';
import JSZip from 'jszip';
import { readSpreadsheet, writeWorkbookXlsx } from '../src/lib/xlsxCodec';
import { emptySheet } from '../src/lib/workbookBasics';
import { decodeXmlEntities } from '../src/lib/miniXml';
import { nearestTableStyle } from '../src/lib/sheetTableParts';
import { restoreTables, shiftTables, tableAfterFormat } from '../src/lib/sheetTables';
import type { CellValue, SheetNamedTable, WorkbookData } from '../src/lib/sheetTypes';
import { readRelationships, relsPathOf, resolveTarget, splitRoot } from '../src/lib/xlsxPreserve';
import { readAttribute } from '../src/lib/xlsxRewrite';
import { parseArea } from '../src/lib/xlsxFormula';
import { TABLE_THEMES } from '../src/editors/sheet/sheetUtils';
import { parseA1Range } from '../src/editors/sheet/sheetUtils';

type Grid = (string | number | CellValue | null)[][];

const cellOf = (value: string | number | CellValue): CellValue => (typeof value === 'object' ? value : { v: value, t: typeof value === 'number' ? 2 : 1 });

function workbookOf(grids: Grid[], tables: Omit<SheetNamedTable, 'sheetId'>[] | ((ids: string[]) => SheetNamedTable[]), filters: Record<number, object> = {}): WorkbookData {
  const sheets = grids.map((grid, index) => {
    const sheet = emptySheet(`Data ${index + 1}`, 100, 20);
    grid.forEach((row, r) => row.forEach((value, c) => { if (value !== null) (sheet.cellData[r] ??= {})[c] = cellOf(value); }));
    return sheet;
  });
  const ids = sheets.map((sheet) => sheet.id);
  const shown = Object.fromEntries(Object.entries(filters).map(([index, filter]) => [ids[Number(index)], filter]));
  return {
    id: 'wb', name: 'Book', appVersion: '1', locale: 'viVN', styles: {}, sheetOrder: ids, sheets: Object.fromEntries(sheets.map((sheet) => [sheet.id, sheet])),
    tables: typeof tables === 'function' ? tables(ids) : tables.map((table) => ({ ...table, sheetId: ids[0] })),
    ...(Object.keys(shown).length && { resources: [{ name: 'SHEET_FILTER_PLUGIN', data: JSON.stringify(shown) }] }),
  } as WorkbookData;
}

const gridRange = (startRow: number, endRow: number, startColumn: number, endColumn: number) => ({ startRow, endRow, startColumn, endColumn });
const areaBox = (ref: string) => {
  const area = parseArea(ref)!;
  return gridRange(area.start.row, area.end.row, area.start.column, area.end.column);
};
const stored = (text: string) => text.replace(/_x([0-9a-f]{4})_/gi, (_, code: string) => String.fromCharCode(parseInt(code, 16)));
const meets = (a: ReturnType<typeof gridRange>, b: ReturnType<typeof gridRange>) => a.startRow <= b.endRow && a.endRow >= b.startRow && a.startColumn <= b.endColumn && a.endColumn >= b.startColumn;

async function inspect(buffer: ArrayBuffer, label?: string) {
  const folder = process.env.TABLE_OUTPUT;
  if (folder && label) {
    mkdirSync(folder, { recursive: true });
    writeFileSync(`${folder}/${label}.xlsx`, new Uint8Array(buffer));
  }
  const zip = await JSZip.loadAsync(buffer);
  const types = await zip.file('[Content_Types].xml')!.async('string');
  const workbook = await zip.file('xl/workbook.xml')!.async('string');
  const shared = [...(await zip.file('xl/sharedStrings.xml')?.async('string') ?? '').matchAll(/<si>([\s\S]*?)<\/si>/g)].map(([, body]) => [...body.matchAll(/<t\b[^>]*>([^<]*)<\/t>/g)].map((match) => decodeXmlEntities(match[1])).join(''));
  const names = new Set([...workbook.matchAll(/<definedName\b[^>]*>/g)].map(([tag]) => readAttribute(tag, 'name')!.toLowerCase()));
  const ids = new Set<string>();
  const found: { sheet: string; name: string; ref: string; xml: string; columns: string[]; sheetXml: string }[] = [];
  const targets = new Set<string>();
  for (const path of Object.keys(zip.files).filter((name) => /^xl\/worksheets\/[^/]+\.xml$/.test(name))) {
    const xml = await zip.file(path)!.async('string');
    const relationships = readRelationships(await zip.file(relsPathOf(path))?.async('string'));
    assert.equal(new Set(relationships.map((item) => item.id)).size, relationships.length);
    const linked = [...xml.matchAll(/<tablePart\b[^>]*>/g)].map(([tag]) => readAttribute(tag, 'r:id')!);
    const links = relationships.filter((item) => item.type.endsWith('/table'));
    assert.deepEqual([...linked].sort(), links.map((item) => item.id).sort());
    if (!linked.length) continue;
    const children = splitRoot(xml, 'worksheet')!.children.map((child) => child.name);
    assert.ok(children.slice(children.indexOf('tableParts') + 1).every((name) => name === 'extLst'));
    assert.equal(readAttribute(/<tableParts\b[^>]*>/.exec(xml)![0], 'count'), String(linked.length));
    const merges = [...xml.matchAll(/<mergeCell\b[^>]*>/g)].map(([tag]) => areaBox(readAttribute(tag, 'ref')!));
    const sheetFilter = readAttribute(/<autoFilter\b[^>]*>/.exec(xml)?.[0] ?? '', 'ref');
    const boxes: ReturnType<typeof gridRange>[] = [];
    for (const link of links) {
      const target = resolveTarget(path, link.target);
      assert.ok(!targets.has(target));
      targets.add(target);
      const table = await zip.file(target)!.async('string');
      assert.ok(types.includes(`PartName="/${target}" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.table+xml"`));
      const root = /<table\b[^>]*>/.exec(table)![0];
      const id = readAttribute(root, 'id')!;
      const name = readAttribute(root, 'displayName')!;
      assert.ok(Number(id) > 0 && !ids.has(id) && !names.has(name.toLowerCase()));
      ids.add(id);
      names.add(name.toLowerCase());
      const ref = readAttribute(root, 'ref')!;
      const box = areaBox(ref);
      const totals = Number(readAttribute(root, 'totalsRowCount') ?? 0);
      assert.ok(box.endRow - box.startRow >= 1 + totals);
      assert.ok(!merges.some((merge) => meets(merge, box)), 'merged cells inside the table');
      assert.ok(!boxes.some((other) => meets(other, box)), 'overlapping tables');
      assert.ok(!sheetFilter || !meets(areaBox(sheetFilter), box), 'sheet filter over the table');
      boxes.push(box);
      const filter = /<autoFilter\b[^>]*>/.exec(table)?.[0];
      if (filter) assert.deepEqual(areaBox(readAttribute(filter, 'ref')!), { ...box, endRow: box.endRow - totals });
      const tags = [...table.matchAll(/<tableColumn\b[^>]*>/g)].map(([tag]) => tag);
      const columns = tags.map((tag) => stored(readAttribute(tag, 'name')!));
      assert.equal(columns.length, box.endColumn - box.startColumn + 1);
      assert.equal(readAttribute(/<tableColumns\b[^>]*>/.exec(table)![0], 'count'), String(columns.length));
      assert.equal(new Set(columns.map((item) => item.toLowerCase())).size, columns.length);
      assert.equal(new Set(tags.map((tag) => readAttribute(tag, 'id'))).size, columns.length);
      columns.forEach((column, index) => {
        const address = `${String.fromCharCode(65 + box.startColumn + index)}${box.startRow + 1}`;
        const cell = new RegExp(`<c\\b[^>]*\\sr="${address}"[^>]*>([\\s\\S]*?)</c>`).exec(xml)!;
        assert.ok(!cell[1].includes('<f'), `${address} is a formula`);
        const value = decodeXmlEntities(/<v>([^<]*)<\/v>/.exec(cell[1])![1]);
        const type = readAttribute(cell[0], 't');
        assert.ok(type === 's' || type === 'str', `${address} is ${type}`);
        assert.equal(stored(type === 's' ? shared[Number(value)].replace(/\r\n?/g, '\n') : value), column);
      });
      found.push({ sheet: path, name, ref, xml: table, columns, sheetXml: xml });
    }
  }
  return { zip, workbook, tables: found };
}

const PLAIN: Grid = [['Mặt hàng', 'Số lượng', 'Đơn giá'], ['Dây điện', 5, 1000], ['Ổ cắm', 7, 2000], ['Bóng đèn', 9, 3000]];
const FULL = { ref: gridRange(0, 3, 0, 2) };

test('a table made with Format as Table is written as an Excel table with its filter', async () => {
  const { tables, workbook } = await inspect(await writeWorkbookXlsx(workbookOf([PLAIN], [{ name: 'BangGia', range: 'A1:C4', color: '#1d4ed8' }], { 0: FULL })), 'plain');
  assert.equal(tables.length, 1);
  assert.equal(tables[0].name, 'BangGia');
  assert.equal(tables[0].ref, 'A1:C4');
  assert.deepEqual(tables[0].columns, PLAIN[0]);
  assert.match(tables[0].xml, /<autoFilter ref="A1:C4"\/>/);
  assert.match(tables[0].xml, /totalsRowShown="0"/);
  assert.match(tables[0].xml, /<tableStyleInfo name="TableStyleMedium\d+"/);
  assert.doesNotMatch(workbook, /_FilterDatabase/);
});

test('filter criteria move into the table and the total row stays outside the filter', async () => {
  const grid: Grid = [...PLAIN, ['Tổng cộng', { f: '=SUM(B2:B4)', v: 21, t: 2 }, null]];
  const data = workbookOf([grid], [{ name: 'Table1', range: 'A1:C5', totals: true }], { 0: { ref: gridRange(0, 4, 0, 2), filterColumns: [{ colId: 1, filters: { filters: ['5'] } }], cachedFilteredOut: [2, 3] } });
  const { tables } = await inspect(await writeWorkbookXlsx(data), 'totals');
  assert.match(tables[0].xml, /totalsRowCount="1"/);
  assert.match(tables[0].xml, /<autoFilter ref="A1:C4"><filterColumn colId="1"><filters><filter val="5"\/>/);
  assert.match(tables[0].xml, /totalsRowLabel="Tổng cộng"/);
  assert.match(tables[0].xml, /totalsRowFunction="custom"><totalsRowFormula>SUM\(B2:B4\)<\/totalsRowFormula>/);
  assert.doesNotMatch(tables[0].sheetXml, /filterMode="1"/);
});

test('a total row holding typed numbers stays below the table', async () => {
  const { tables } = await inspect(await writeWorkbookXlsx(workbookOf([[...PLAIN, ['Tổng', 21, 6000]]], [{ name: 'Table1', range: 'A1:C5', totals: true }])), 'typedTotals');
  assert.equal(tables[0].ref, 'A1:C4');
});

test('headers that Excel refuses are turned into unique text', async () => {
  const grid: Grid = [
    ['Tên', 'tên', 'Cột', 2024, { f: '="Quý "&1', v: 'Quý 1', t: 1 }, 'Đơn\ngiá', ' Ghi chú ', 'A_x000a_B & "C" <D>', { v: 1, t: 3 }],
    ['a', 1, 2, 3, 4, 5, 6, 7, 8],
  ];
  const { tables } = await inspect(await writeWorkbookXlsx(workbookOf([grid], [{ name: 'Table1', range: 'A1:I2' }])), 'headers');
  assert.deepEqual(tables[0].columns, ['Tên', 'tên2', 'Cột', '2024', 'Quý 1', 'Đơn\ngiá', ' Ghi chú ', 'A_x000a_B & "C" <D>', 'TRUE']);
});

test('merged cells, overlaps and header-only ranges never produce a broken table', async () => {
  const titled = workbookOf([[['BẢNG KÊ', null, null], ...PLAIN, ['Tổng cộng', null, 6000]]], [{ name: 'Table1', range: 'A1:C6' }], { 0: { ref: gridRange(0, 5, 0, 2) } });
  titled.sheets[titled.sheetOrder[0]].mergeData = [gridRange(0, 0, 0, 2), gridRange(5, 5, 0, 1)];
  assert.equal((await inspect(await writeWorkbookXlsx(titled), 'titled')).tables[0].ref, 'A2:C5');

  const merged = workbookOf([PLAIN], [{ name: 'Table1', range: 'A1:C4' }], { 0: FULL });
  merged.sheets[merged.sheetOrder[0]].mergeData = [gridRange(0, 1, 0, 0), gridRange(2, 2, 1, 2)];
  const kept = await inspect(await writeWorkbookXlsx(merged), 'merged');
  assert.equal(kept.tables.length, 0);
  assert.match(await kept.zip.file('xl/worksheets/sheet1.xml')!.async('string'), /<mergeCells count="2">[\s\S]*/);

  const crossing = await inspect(await writeWorkbookXlsx(workbookOf([PLAIN], [{ name: 'Table1', range: 'A1:B4' }, { name: 'Table2', range: 'B2:C4' }])), 'crossing');
  assert.deepEqual(crossing.tables.map((table) => table.name), ['Table1']);

  const lone = await inspect(await writeWorkbookXlsx(workbookOf([[['Tên', 'Số']]], [{ name: 'Table1', range: 'A1:B1' }])), 'headerOnly');
  assert.equal(lone.tables[0].ref, 'A1:B2');
});

test('names and ids stay unique across sheets and defined names, and deleted sheets drop their tables', async () => {
  const data = workbookOf([PLAIN, PLAIN.map((row) => [...row, null, 'E', 'F'])], (ids) => [
    { name: 'Table1', sheetId: ids[0], range: 'A1:C4' }, { name: 'Table1', sheetId: ids[1], range: 'A1:C4' },
    { name: 'Q1', sheetId: ids[1], range: 'E1:F3' }, { name: 'Gone', sheetId: 'deleted', range: 'A1:B2' },
  ]);
  data.resources = [{ name: 'SHEET_DEFINED_NAME_PLUGIN', data: JSON.stringify({ a: { id: 'a', name: 'Table1', formulaOrRefString: "'Data 1'!$A$1" } }) }];
  const { tables } = await inspect(await writeWorkbookXlsx(data), 'names');
  assert.deepEqual(tables.map((table) => table.name).sort(), ['Table1_1', 'Table1_2', '_Q1']);
});

test('two tables on one sheet both carry filter buttons, and a removed filter stays removed', async () => {
  const grid = PLAIN.map((row) => [...row, null, ...row]);
  const both = await inspect(await writeWorkbookXlsx(workbookOf([grid], [{ name: 'Left', range: 'A1:C4' }, { name: 'Right', range: 'E1:G4' }], { 0: { ref: gridRange(0, 3, 4, 6) } })), 'pair');
  assert.deepEqual(both.tables.map((table) => /<autoFilter ref="([^"]*)"/.exec(table.xml)?.[1]), ['A1:C4', 'E1:G4']);
  const none = await inspect(await writeWorkbookXlsx(workbookOf([PLAIN], [{ name: 'Left', range: 'A1:C4' }])), 'noFilter');
  assert.doesNotMatch(none.tables[0].xml, /<autoFilter/);
});

const reopened = async (data: WorkbookData) => readSpreadsheet(await writeWorkbookXlsx(data), 'book.xlsx');

function spliceRows(data: WorkbookData, at: number, delta: number) {
  const id = data.sheetOrder[0];
  const sheet = data.sheets[id];
  const moved = <T>(entries: Record<number, T>) => Object.fromEntries(Object.entries(entries).flatMap(([key, value]) => {
    const row = Number(key);
    if (delta < 0 && row >= at && row < at - delta) return [];
    return [[row >= at ? row + delta : row, value]];
  })) as Record<number, T>;
  sheet.cellData = moved(sheet.cellData);
  sheet.rowData = moved(sheet.rowData);
  sheet.rowCount += delta;
  data.tables = shiftTables(data.tables ?? [], id, 'rows', at, delta);
}

function spliceColumns(data: WorkbookData, at: number, delta: number) {
  const id = data.sheetOrder[0];
  const sheet = data.sheets[id];
  const moved = <T>(entries: Record<number, T>) => Object.fromEntries(Object.entries(entries ?? {}).flatMap(([key, value]) => {
    const column = Number(key);
    if (delta < 0 && column >= at && column < at - delta) return [];
    return [[column >= at ? column + delta : column, value]];
  })) as Record<number, T>;
  for (const row of Object.keys(sheet.cellData)) sheet.cellData[Number(row)] = moved(sheet.cellData[Number(row)]);
  sheet.columnData = moved(sheet.columnData);
  sheet.columnCount += delta;
  data.tables = shiftTables(data.tables ?? [], id, 'cols', at, delta);
}

test('an exported table survives reopening, renaming, inserted and deleted rows and columns', async () => {
  const data = await reopened(workbookOf([PLAIN, PLAIN], (ids) => [{ name: 'Table1', sheetId: ids[0], range: 'A1:C4', color: '#107c41' }, { name: 'Table2', sheetId: ids[1], range: 'A1:C4' }]));
  assert.deepEqual(data.tables!.map(({ name, source, range }) => ({ name, source, range })), [{ name: 'Table1', source: 'Table1', range: 'A1:C4' }, { name: 'Table2', source: 'Table2', range: 'A1:C4' }]);
  data.tables![0].name = 'KhoHang';
  spliceRows(data, 0, 2);
  spliceRows(data, 4, 1);
  spliceColumns(data, 1, 1);
  spliceColumns(data, 3, -1);
  const first = await inspect(await writeWorkbookXlsx(data), 'edited');
  assert.deepEqual(first.tables.map(({ name, ref }) => ({ name, ref })), [{ name: 'KhoHang', ref: 'A3:C7' }, { name: 'Table2', ref: 'A1:C4' }]);
  assert.equal(data.tables![0].range, 'A3:C7');
  assert.deepEqual(first.tables[0].columns, ['Mặt hàng', 'Cột2', 'Số lượng']);
  data.sheetOrder.pop();
  const last = await inspect(await writeWorkbookXlsx(data), 'sheetDeleted');
  assert.deepEqual(last.tables.map((table) => table.name), ['KhoHang']);
});

test('a new table joins an imported one without sharing its name or id', async () => {
  const data = await reopened(workbookOf([PLAIN], [{ name: 'Table1', range: 'A1:C4' }]));
  const sheet = data.sheets[data.sheetOrder[0]];
  PLAIN.forEach((row, r) => row.forEach((value, c) => { sheet.cellData[r][c + 5] = cellOf(value as string); }));
  data.tables = tableAfterFormat(data.tables!, sheet.id, 'F1:H4', parseA1Range, { color: '#b45309' });
  const { tables } = await inspect(await writeWorkbookXlsx(data), 'joined');
  assert.deepEqual(tables.map(({ name, ref }) => ({ name, ref })), [{ name: 'Table1', ref: 'A1:C4' }, { name: 'Table2', ref: 'F1:H4' }]);
});

test('formatting an imported table over a larger range rewrites it in place', async () => {
  const data = await reopened(workbookOf([PLAIN], [{ name: 'Table1', range: 'A1:B3' }], { 0: { ref: gridRange(0, 2, 0, 1) } }));
  data.tables![0].name = 'Gia';
  data.tables = tableAfterFormat(data.tables!, data.sheetOrder[0], 'A1:C4', parseA1Range, { color: '#1d4ed8' });
  data.resources = [{ name: 'SHEET_FILTER_PLUGIN', data: JSON.stringify({ [data.sheetOrder[0]]: FULL }) }];
  const { tables } = await inspect(await writeWorkbookXlsx(data), 'resized');
  assert.deepEqual(tables.map(({ name, ref, columns }) => ({ name, ref, columns })), [{ name: 'Gia', ref: 'A1:C4', columns: PLAIN[0] }]);
  assert.match(tables[0].xml, /<autoFilter ref="A1:C4"/);
});

test('table ranges follow row and column changes, and undo brings a removed header back', () => {
  const tables: SheetNamedTable[] = [{ name: 'T', sheetId: 's', range: 'B2:D6', totals: true }];
  const range = (axis: 'rows' | 'cols', at: number, delta: number) => shiftTables(tables, 's', axis, at, delta)[0]?.range;
  assert.equal(range('rows', 1, 2), 'B4:D8');
  assert.equal(range('rows', 5, 1), 'B2:D7');
  assert.equal(range('rows', 6, 1), 'B2:D6');
  assert.equal(range('rows', 4, -2), 'B2:D4');
  assert.equal(shiftTables(tables, 's', 'rows', 5, -1)[0].totals, undefined);
  assert.equal(shiftTables(tables, 's', 'rows', 3, -1)[0].totals, true);
  assert.equal(range('rows', 0, -2), undefined);
  assert.equal(range('cols', 1, -1), 'B2:C6');
  assert.equal(range('cols', 0, 1), 'C2:E6');
  assert.equal(range('cols', 1, -3), undefined);
  assert.equal(shiftTables(tables, 'other', 'rows', 0, 5)[0], tables[0]);
  for (const [axis, at, count] of [['rows', 0, 2], ['rows', 5, 1], ['cols', 3, 1], ['cols', 1, 3]] as const) {
    const after = shiftTables(tables, 's', axis, at, -count);
    assert.deepEqual(restoreTables(shiftTables(after, 's', axis, at, count), after, { before: tables, after }), tables);
  }
});

test('each theme maps to the closest table style', () => {
  const office2007 = ['', '', '', '', '4F81BD', 'C0504D', '9BBB59', '8064A2', '4BACC6', 'F79646'];
  const office2013 = ['', '', '', '', '4472C4', 'ED7D31', 'A5A5A5', 'FFC000', '5B9BD5', '70AD47'];
  const styles = (theme: string[]) => Object.fromEntries(TABLE_THEMES.map((item) => [item.id, Number(nearestTableStyle(item.headerBg, theme).replace('TableStyleMedium', ''))]));
  assert.deepEqual(styles(office2007), { emerald: 4, ocean: 2, indigo: 2, teal: 6, amber: 7, slate: 1 });
  assert.deepEqual(styles(office2013), { emerald: 7, ocean: 2, indigo: 2, teal: 7, amber: 3, slate: 1 });
});

test('a table whose header cells are blank is left out and the blank cells stay blank', async () => {
  const blank: Grid = [[null, null, null], [null, null, null], [null, null, null], ['Khác', 1, 2]];
  const partly: Grid = [['Tên', null, 'Giá'], ['a', 1, 2]];
  const { tables, zip } = await inspect(await writeWorkbookXlsx(workbookOf([blank, partly], (ids) => [{ name: 'Table1', sheetId: ids[0], range: 'A1:C3' }, { name: 'Table2', sheetId: ids[1], range: 'A1:C2' }])), 'blankHeaders');
  assert.deepEqual(tables, []);
  for (const path of ['xl/worksheets/sheet1.xml', 'xl/worksheets/sheet2.xml']) assert.doesNotMatch(await zip.file(path)!.async('string'), /Cột/);
});

test('an imported table that was cut and pasted moves with its cells, also to another sheet', async () => {
  for (const target of [0, 1]) {
    const data = await reopened(workbookOf([PLAIN, [['Khác']]], [{ name: 'Table1', range: 'A1:C4' }]));
    const from = data.sheets[data.sheetOrder[0]];
    const to = data.sheets[data.sheetOrder[target]];
    const cells = from.cellData;
    from.cellData = {};
    for (const [row, line] of Object.entries(cells)) to.cellData[Number(row) + 9] = Object.fromEntries(Object.entries(line).map(([column, cell]) => [Number(column) + 5, cell]));
    data.tables = [{ ...data.tables![0], sheetId: to.id, range: 'F10:H13', resized: true }];
    const { tables, zip } = await inspect(await writeWorkbookXlsx(data), `moved${target}`);
    assert.deepEqual(tables.map(({ sheet, name, ref, columns }) => ({ sheet, name, ref, columns })), [{ sheet: `xl/worksheets/sheet${target + 1}.xml`, name: 'Table1', ref: 'F10:H13', columns: PLAIN[0] }]);
    assert.doesNotMatch(await zip.file('xl/worksheets/sheet1.xml')!.async('string'), /Cột/);
  }
});

const clearCells = (data: WorkbookData, sheet: number, rows: number, columns: number[]) => {
  const cells = data.sheets[data.sheetOrder[sheet]].cellData;
  for (let row = 0; row < rows; row += 1) for (const column of columns) if (cells[row]) delete cells[row][column];
};

async function withParts(data: WorkbookData, edit: (zip: JSZip) => Promise<void>) {
  const zip = await JSZip.loadAsync(await writeWorkbookXlsx(data));
  await edit(zip);
  return readSpreadsheet(await zip.generateAsync({ type: 'arraybuffer' }), 'book.xlsx');
}

const LINKED_NAMES = '<definedNames><definedName name="TongSo">SUM(Table1[Số lượng])</definedName><definedName name="Khac">SUM(Table2[Số lượng])</definedName><definedName name="Ngoai">\'Data 1\'!$A$1</definedName></definedNames>';

test('an imported table whose cells were all cleared leaves the file with every part that depends on it', async () => {
  const wide: Grid = PLAIN.map((row) => [...row, null, ...row]);
  const data = await withParts(workbookOf([wide, [['x']]], [{ name: 'Table1', range: 'A1:C4' }, { name: 'Table2', range: 'E1:G4' }]), async (zip) => {
    const workbook = (await zip.file('xl/workbook.xml')!.async('string')).replace(/<definedNames>[\s\S]*?<\/definedNames>/, '');
    zip.file('xl/workbook.xml', workbook.replace('</sheets>', `</sheets>${LINKED_NAMES}`));
    const second = await zip.file('xl/worksheets/sheet2.xml')!.async('string');
    zip.file('xl/worksheets/sheet2.xml', second.replace(/<sheetData>[\s\S]*<\/sheetData>/, '<sheetData><row r="1"><c r="A1"><f>SUM(Table1[Số lượng])</f><v>6</v></c><c r="B1"><f>SUM(Table2[Số lượng])&amp;"Table1[x]"</f><v>6</v></c></row></sheetData>'));
  });
  assert.equal(data.tables?.length, 2);
  clearCells(data, 0, 4, [0, 1, 2]);
  const { tables, zip } = await inspect(await writeWorkbookXlsx(data), 'oneCleared');
  assert.deepEqual(tables.map(({ name, ref, columns }) => ({ name, ref, columns })), [{ name: 'Table2', ref: 'E1:G4', columns: PLAIN[0] }]);
  assert.equal(Object.keys(zip.files).filter((path) => /^xl\/tables\/./.test(path)).length, 1);
  assert.equal((await zip.file('[Content_Types].xml')!.async('string')).match(/spreadsheetml\.table\+xml/g)?.length, 1);
  assert.doesNotMatch(await zip.file('xl/worksheets/sheet1.xml')!.async('string'), /Cột/);
  const workbook = await zip.file('xl/workbook.xml')!.async('string');
  assert.doesNotMatch(workbook, /TongSo/);
  assert.match(workbook, /name="Khac"/);
  assert.match(workbook, /name="Ngoai"/);
  const formulas = [...(await zip.file('xl/worksheets/sheet2.xml')!.async('string')).matchAll(/<f>([^<]*)<\/f>/g)].map((match) => decodeXmlEntities(match[1]));
  assert.deepEqual(formulas, ['SUM(#REF!)', 'SUM(Table2[Số lượng])&"Table1[x]"']);
  const again = await reopened(data);
  assert.deepEqual(again.tables?.map((table) => table.name), ['Table2']);
  clearCells(data, 0, 4, [4, 5, 6]);
  const none = await inspect(await writeWorkbookXlsx(data), 'allCleared');
  assert.deepEqual(none.tables, []);
  assert.doesNotMatch(await none.zip.file('[Content_Types].xml')!.async('string'), /spreadsheetml\.table\+xml/);
  assert.doesNotMatch(await none.zip.file('xl/worksheets/sheet1.xml')!.async('string'), /tablePart|Cột/);
});

test('an imported table with only some blank headers keeps generated names', async () => {
  const data = await reopened(workbookOf([PLAIN], [{ name: 'Table1', range: 'A1:C4' }]));
  delete data.sheets[data.sheetOrder[0]].cellData[0][1];
  const { tables } = await inspect(await writeWorkbookXlsx(data), 'partlyCleared');
  assert.deepEqual(tables.map(({ name, columns }) => ({ name, columns })), [{ name: 'Table1', columns: [PLAIN[0][0], 'Cột2', PLAIN[0][2]] }]);
});

test('an imported table that was deleted does not come back over the cells that moved into its place', async () => {
  const data = await reopened(workbookOf([[...PLAIN, ['p', 'q', 'r']]], [{ name: 'Table1', range: 'A1:C4' }]));
  const sheet = data.sheets[data.sheetOrder[0]];
  sheet.cellData = { 0: sheet.cellData[4] };
  data.tables = [];
  const { tables } = await inspect(await writeWorkbookXlsx(data), 'deleted');
  assert.deepEqual(tables, []);
});

test('formulas keep their columns when an imported table moves', async () => {
  const data = await withParts(workbookOf([PLAIN, [['x']]], [{ name: 'Table1', range: 'A1:C4' }]), async (zip) => {
    zip.file('xl/workbook.xml', (await zip.file('xl/workbook.xml')!.async('string')).replace(/<definedNames>[\s\S]*?<\/definedNames>/, '').replace('</sheets>', '</sheets><definedNames><definedName name="TongSo">SUM(Table1[Số lượng])</definedName></definedNames>'));
  });
  const sheet = data.sheets[data.sheetOrder[0]];
  sheet.cellData = Object.fromEntries(Object.entries(sheet.cellData).map(([row, line]) => [Number(row) + 9, line]));
  data.tables = [{ ...data.tables![0], range: 'A10:C13', resized: true }];
  const { tables, zip } = await inspect(await writeWorkbookXlsx(data), 'movedNames');
  assert.deepEqual(tables.map(({ ref, columns }) => ({ ref, columns })), [{ ref: 'A10:C13', columns: PLAIN[0] }]);
  assert.match(await zip.file('xl/workbook.xml')!.async('string'), />SUM\(Table1\[Số lượng\]\)</);
});

test('a slicer for a cleared table goes with it while the slicer of another table stays', async () => {
  const cache = (name: string, id: number) => `<slicerCacheDefinition xmlns="http://schemas.microsoft.com/office/spreadsheetml/2009/9/main" name="${name}" sourceName="x"><extLst><ext uri="{2F2917AC-EB37-4324-AD4E-5DD8C200BD13}" xmlns:x15="http://schemas.microsoft.com/office/spreadsheetml/2010/11/main"><x15:tableSlicerCache tableId="${id}" column="1"/></ext></extLst></slicerCacheDefinition>`;
  const relation = 'http://schemas.microsoft.com/office/2007/relationships/slicerCache';
  const wide: Grid = PLAIN.map((row) => [...row, null, ...row]);
  const data = await withParts(workbookOf([wide], [{ name: 'Table1', range: 'A1:C4' }, { name: 'Table2', range: 'E1:G4' }]), async (zip) => {
    for (const index of [1, 2]) zip.file(`xl/slicerCaches/slicerCache${index}.xml`, cache(`Slicer_${index}`, index));
    const edit = async (path: string, before: string, after: string) => zip.file(path, (await zip.file(path)!.async('string')).replace(before, () => after + before));
    await edit('xl/_rels/workbook.xml.rels', '</Relationships>', [1, 2].map((index) => `<Relationship Id="rId7${index}" Type="${relation}" Target="slicerCaches/slicerCache${index}.xml"/>`).join(''));
    await edit('[Content_Types].xml', '</Types>', [1, 2].map((index) => `<Override PartName="/xl/slicerCaches/slicerCache${index}.xml" ContentType="application/vnd.ms-excel.slicerCache+xml"/>`).join(''));
    await edit('xl/workbook.xml', '</workbook>', '<extLst><ext uri="{46BE6895-7355-4a93-B00E-2C351335B9C9}" xmlns:x15="http://schemas.microsoft.com/office/spreadsheetml/2010/11/main"><x15:slicerCaches xmlns:x14="http://schemas.microsoft.com/office/spreadsheetml/2009/9/main"><x14:slicerCache r:id="rId71"/><x14:slicerCache r:id="rId72"/></x15:slicerCaches></ext></extLst>');
  });
  const caches = async () => {
    const zip = await JSZip.loadAsync(await writeWorkbookXlsx(data));
    const files = Object.keys(zip.files).filter((path) => /^xl\/slicerCaches\/./.test(path));
    return [await Promise.all(files.map(async (path) => /name="([^"]*)"/.exec(await zip.file(path)!.async('string'))![1])), (await zip.file('xl/workbook.xml')!.async('string')).match(/<x14:slicerCache\b/g)?.length];
  };
  assert.deepEqual(await caches(), [['Slicer_1', 'Slicer_2'], 2]);
  clearCells(data, 0, 4, [0, 1, 2]);
  assert.deepEqual(await caches(), [['Slicer_2'], 1]);
});
