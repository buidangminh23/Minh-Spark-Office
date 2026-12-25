import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { IUniverInstanceService } from '@univerjs/core';
import { FormulaDataModel, ISheetClipboardService } from '@univerjs/preset-sheets-core';
import { currentSheetCopy, pasteSheetCopy, transposedCopy, transposedText } from '../src/editors/sheet/sheetClipboard';
import { transposeFormulaReferences } from '../src/editors/sheet/formulaShift';

after(() => void setTimeout(() => process.exit(process.exitCode ?? 0), 50).unref());

const values = [['a', 8, 16], ['b', 9, 18]];
const formulas: Record<string, string> = { '6:3': '=C7*2', '7:3': '=C8+$C$4' };
const worksheet = {
  getLastRowWithContent: () => 7,
  getLastColumnWithContent: () => 3,
  getCellRaw: (row: number, column: number) => ({ v: values[row - 6]?.[column - 1], t: 1, s: column === 1 ? 'bold' : undefined }),
};
const workbook = { getSheetBySheetId: () => worksheet, getStyles: () => ({ get: (id?: string) => (id === 'bold' ? { bl: 1 } : undefined) }) };

const setup = (copyType: 'COPY' | 'CUT') => {
  const cache = new Map<string, any>([['id1', { unitId: 'u', subUnitId: 's', copyType, matrix: {}, range: { rows: [6, 7, 8, 9], cols: [1, 2, 3, 4] } }]]);
  const pasted: unknown[] = [];
  const clipboard = {
    copyContentCache: () => ({ get: (id: string) => cache.get(id), set: (id: string, data: object) => cache.set(id, data), getLastCopyId: () => 'id1' }),
    pasteByCopyId: async (...args: unknown[]) => { pasted.push([...args, cache.get('id1').copyType]); return true; },
  };
  const services = new Map<unknown, unknown>([[ISheetClipboardService, clipboard], [IUniverInstanceService, { getUnit: () => workbook }], [FormulaDataModel, { getFormulaStringByCell: (row: number, column: number) => formulas[`${row}:${column}`] ?? null }]]);
  return { univer: { __getInjector: () => ({ get: (id: unknown) => services.get(id) }) } as never, cache, pasted };
};

const system = (content: Record<string, string> | null) => {
  const item = content && { types: Object.keys(content), getType: async (type: string) => new Blob([content[type]]) };
  const refuse = async () => { throw new Error('denied'); };
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { clipboard: { read: item ? async () => [item] : refuse, readText: refuse } } });
};

test('a keyboard or ribbon copy is recognised until the system clipboard holds something else', async () => {
  const { univer, cache } = setup('COPY');
  system({ 'text/plain': 'a\t8', 'text/html': '<table data-copy-id="id1" x="1"></table>' });
  assert.deepEqual(await currentSheetCopy(univer), { copyId: 'id1', systemText: 'a\t8' });
  system({ 'text/plain': 'a\t8' });
  assert.deepEqual(await currentSheetCopy(univer), { copyId: null, systemText: 'a\t8' });
  system({ 'text/plain': 'x', 'text/html': '<table data-copy-id="other"></table>' });
  assert.deepEqual(await currentSheetCopy(univer), { copyId: null, systemText: 'x' });
  system(null);
  assert.deepEqual(await currentSheetCopy(univer), { copyId: 'id1', systemText: null });
  cache.get('id1').matrix = null;
  assert.deepEqual(await currentSheetCopy(univer), { copyId: null, systemText: null });
});

test('each paste mode uses its own paste type and only a full paste moves cut cells', async () => {
  const { univer, pasted } = setup('CUT');
  assert.deepEqual(await pasteSheetCopy(univer, 'id1', 'all'), { isPasted: true, keptCut: false });
  assert.deepEqual(await pasteSheetCopy(univer, 'id1', 'values'), { isPasted: true, keptCut: true });
  await pasteSheetCopy(univer, 'id1', 'formulas');
  await pasteSheetCopy(univer, 'id1', 'formats');
  assert.deepEqual(pasted, [['id1', 'default-paste', 'CUT'], ['id1', 'special-paste-value', 'COPY'], ['id1', 'special-paste-formula', 'COPY'], ['id1', 'special-paste-format', 'COPY']]);
});

test('transposing swaps rows and columns with formats, and formulas point at the swapped cells', () => {
  const copied = transposedCopy(setup('COPY').univer, 'id1', { row: 2, column: 5 })!;
  assert.deepEqual(copied.cells.map((row) => row.map((cell) => cell.f ?? cell.v)), [['a', 'b'], [8, 9], ['=F4*2', '=G4+$C$4']]);
  assert.deepEqual(copied.cells[0][0].s, { bl: 1 });
  assert.deepEqual(copied.source, { sheetId: 's', rows: [6, 7], columns: [1, 2, 3], isCut: false });
  const cut = transposedCopy(setup('CUT').univer, 'id1', { row: 2, column: 5 })!;
  assert.equal(cut.cells[2][0].f, '=C7*2');
  assert.deepEqual(transposedText([['x1', 'y1'], ['x2', 'y2']]), [['x1', 'x2'], ['y1', 'y2']]);
});

test('transposed references leave absolute and quoted parts alone', () => {
  const at = (row: number, column: number) => ({ row, column });
  assert.equal(transposeFormulaReferences('=SUM(A1:A3)&"A1"', at(3, 0), at(0, 3)), '=SUM(A1:C1)&"A1"');
  assert.equal(transposeFormulaReferences('=B2+$B$2', at(1, 2), at(0, 0)), '=#REF!+$B$2');
});
