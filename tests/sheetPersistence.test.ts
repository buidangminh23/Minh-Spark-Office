import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
import { transformSync } from 'esbuild';

const require = createRequire(import.meta.url);
const source = readFileSync(resolve('src/editors/sheet/SheetEditor.tsx'), 'utf8');
type Node = { type?: unknown; props?: Record<string, any> };

function nodes(tree: unknown): Node[] {
  if (Array.isArray(tree)) return tree.flatMap(nodes);
  if (!tree || typeof tree !== 'object') return [];
  const node = tree as Node;
  return [node, ...nodes(node.props?.children)];
}

function createEditor(code = source, failBoot = false) {
  let index = 0;
  const values: any[] = [];
  const effects: Array<() => unknown> = [];
  const pointers: Array<(event: object) => void> = [];
  const timers: Array<{ fn: () => void; ms: number }> = [];
  const workbook = { id: 'workbook', sheetOrder: ['sheet'], sheets: { sheet: { id: 'sheet', name: 'Sheet1', cellData: {} as Record<string, Record<string, { v: unknown }>> } } };
  const state = { row: 0, column: 0, available: true, endRow: -1, endColumn: -1, sheet: 'sheet', failCommit: false, editing: false, canEndEditing: true, ended: [] as boolean[], typed: null as unknown, commands: [] as Array<{ id: string; params: any }>, release: () => {}, beforeUnload: null as null | ((event: object) => void), saved: [] as any[], navigations: 0, toasts: [] as string[] };
  let closer!: (close: boolean) => Promise<boolean>;
  let selectionChanged = () => {};
  const listeners = new Map<string, Array<(event: object) => void>>();
  const fire = (name: string, event: object) => (listeners.get(name) ?? []).forEach((fn) => fn(event));
  const range = (row: number, column: number, endRow = row, endColumn = column) => ({
    getRange: () => ({ startRow: row, endRow, startColumn: column, endColumn }),
    activate: () => { Object.assign(state, { row, column, endRow: -1, endColumn: -1 }); selectionChanged(); },
    getValue: () => workbook.sheets.sheet.cellData[row]?.[column]?.v ?? '',
    getRawValue: () => workbook.sheets.sheet.cellData[row]?.[column]?.v ?? '',
    getFormula: () => '',
    getDisplayValue: () => String(workbook.sheets.sheet.cellData[row]?.[column]?.v ?? ''),
    getCellStyleData: () => ({}),
    getNumberFormat: () => 'General',
    getHorizontalAlignment: () => 'general',
    getVerticalAlignment: () => 'middle',
    getWrap: () => false,
    isMerged: () => false,
    isPartOfMerge: () => false,
    setValue: (value: unknown) => {
      if (state.failCommit) throw new Error('Cell write rejected');
      workbook.sheets.sheet.cellData[row] ??= {};
      workbook.sheets.sheet.cellData[row][column] = value && typeof value === 'object' ? (value as { v: unknown }) : { v: value };
    },
  });
  const worksheet = {
    getRange: range,
    getSheet: () => ({ getSheetId: () => 'sheet', getCell: (row: number, column: number) => workbook.sheets.sheet.cellData[row]?.[column], getCellRaw: () => null, getRowVisible: () => true }),
    getLastColumn: () => -1,
    getSelection: () => ({ getActiveRange: () => range(state.row, state.column, Math.max(state.row, state.endRow), Math.max(state.column, state.endColumn)), getActiveRangeList: () => [range(state.row, state.column)] }),
    getMaxRows: () => 1000,
    getMaxColumns: () => 26,
    getSheetId: () => 'sheet',
    getSheetName: () => 'Sheet1',
    getLastRow: () => -1,
    getColumnWidth: () => 1000,
  };
  const disposable = () => ({ dispose() {} });
  const fWorkbook = {
    getId: () => 'workbook',
    getWorkbook: () => ({ getUnitId: () => 'workbook', getSnapshot: () => workbook }),
    getActiveSheet: () => (state.sheet === 'sheet' ? worksheet : { ...worksheet, getSheetId: () => state.sheet, getSheetName: () => state.sheet }),
    setActiveSheet: (sheet: { getSheetId: () => string }) => { state.sheet = sheet.getSheetId(); },
    getSheets: () => [],
    getDefinedNames: () => [],
    onSelectionChange: (fn: () => void) => { selectionChanged = fn; return disposable(); },
    onCommandExecuted: disposable,
    isCellEditing: () => state.editing,
    endEditingAsync: async (confirm: boolean) => {
      state.ended.push(confirm);
      if (!state.canEndEditing) return false;
      state.editing = false;
      if (confirm && state.typed) workbook.sheets.sheet.cellData[state.row] = { ...workbook.sheets.sheet.cellData[state.row], [state.column]: state.typed as { v: unknown } };
      fire('BeforeSheetEditEnd', { isConfirm: confirm, value: { toPlainText: () => '' } });
      fire('SheetEditEnded', { isConfirm: false });
      return true;
    },
    save: () => structuredClone(workbook),
  };
  const api = { executeCommand: async (id: string, params: unknown) => { state.commands.push({ id, params }); return true; }, getActiveWorkbook: () => state.available ? fWorkbook : null, getFormula: () => null, addEvent: (name: string, fn: (event: object) => void) => { listeners.set(name, [...(listeners.get(name) ?? []), fn]); return disposable(); }, Event: new Proxy({}, { get: (_, key) => key }) };
  const services = {
    writeCellInterceptor: { intercept: disposable, fetchThroughInterceptors: () => (cell: unknown) => cell },
    intercept: disposable,
    onWriteCell: (_workbook: unknown, _worksheet: unknown, _row: number, _column: number, cell: { v: unknown }) => ({ v: cell.v !== '' && Number.isFinite(Number(cell.v)) ? Number(cell.v) : cell.v }),
    addClipboardHook: disposable,
    registerCompareFn: disposable,
    registerCommand: disposable,
    registerShortcut: disposable,
    beginUndoRedoGroup: disposable,
    getAllShortcuts: () => [],
    focus() {},
  };
  const hooks = {
    useState(initial: any) {
      const slot = index++;
      if (!(slot in values)) values[slot] = typeof initial === 'function' ? initial() : initial;
      return [values[slot], (next: any) => { values[slot] = typeof next === 'function' ? next(values[slot]) : next; }];
    },
    useRef(initial: any) {
      const slot = index++;
      if (!(slot in values)) values[slot] = { current: initial };
      return values[slot];
    },
    useEffect(fn: () => unknown) { effects.push(fn); },
    useCallback: (fn: any) => fn,
    useMemo: (fn: any) => fn(),
  };
  const jsx = (type: unknown, props: Record<string, any>) => ({ type, props });
  const module = { exports: {} as { default: (props: any) => Node } };
  const stub = new Proxy({}, { get: (_, key) => key === '__esModule' ? true : () => ({}) });
  runInNewContext(transformSync(code, { loader: 'tsx', format: 'cjs', jsx: 'automatic' }).code, {
    module, exports: module.exports, console, Date,
    localStorage: { getItem: () => null },
    document: { addEventListener() {}, createElement: () => ({ style: {}, remove() {} }) },
    setTimeout: (fn: () => void, ms: number) => { const timer = { fn, ms }; timers.push(timer); return timer; },
    clearTimeout(timer?: { fn: () => void }) { if (timer) timer.fn = () => {}; },
    queueMicrotask,
    window: { clearTimeout() {}, setTimeout: () => 0, addEventListener: (name: string, fn: (event: object) => void) => { if (name === 'pointerdown') pointers.push(fn); if (name === 'pointerup') state.release = () => { fn({}); timers.splice(0).filter(({ ms }) => ms === 300).forEach((timer) => timer.fn()); }; if (name === 'beforeunload') state.beforeUnload = fn; }, removeEventListener() {} },
    require(name: string) {
      if (name === 'react') return hooks;
      if (name === 'react/jsx-runtime') return { jsx, jsxs: jsx };
      if (name === 'lucide-react') return new Proxy({}, { get: (_, key) => key });
      if (name === '@univerjs/presets') return { ...stub, createUniver: () => { if (failBoot) throw new Error('Spreadsheet engine failed to start'); return { univer: { createUnit() {}, __getInjector: () => ({ get: () => services }) }, univerAPI: api }; }, LocaleType: {}, UniverInstanceType: {}, CellValueType: { STRING: 1, NUMBER: 2, BOOLEAN: 3, FORCE_STRING: 4 }, CommandType: {}, Direction: { LEFT: 'left', RIGHT: 'right' }, InterceptorEffectEnum: {}, mergeLocales: () => ({}) };
      if (name.startsWith('@univerjs/')) return stub;
      if (name.endsWith('/Authentication')) return { useAccount: () => ({ user: { uid: 'fixture-account' }, login: async () => null }) };
      if (name.endsWith('/storage')) return { useWorkspace: () => ({}) };
      if (name.endsWith('/ui')) return { useUi: () => ({ toast(message: string) { state.toasts.push(message); } }) };
      if (name.endsWith('/documentCloser')) return { useDocumentCloser: (fn: typeof closer) => { closer = fn; } };
      if (name.endsWith('/extraFunctions')) return { ...stub, EXTRA_FUNCTIONS: [], FUNCTION_OVERRIDES: [] };
      if (name === '../../lib/editTracker') return require(resolve('src/lib/editTracker'));
      if (['./sheetUtils', './sheetPro', './sheetAutomation', './autoFitColumn', './sheetUiHelpers', './excelParity'].includes(name)) return require(resolve('src/editors/sheet', name));
      return stub;
    },
  });
  const props = {
    meta: { id: 'sheet-document', name: 'fixture.xlsx' },
    content: { kind: 'sheet', workbook },
    onSave: async (_meta: unknown, content: unknown) => { state.saved.push(structuredClone(content)); return true; },
    onBack: () => { state.navigations++; },
    onRename() {},
  };
  const render = () => { index = 0; effects.length = 0; return module.exports.default(props); };
  const initial = render();
  const host = nodes(initial).find((node) => node.props?.ref && node.type === 'div' && node.props.ref.current === null);
  assert.ok(host, 'Missing spreadsheet mount');
  host.props!.ref.current = { appendChild() {}, closest: () => null, contains: () => true };
  const initialize = effects.find((fn) => fn.toString().includes('createUniver'));
  assert.ok(initialize, 'Missing Univer initialization');
  initialize();
  effects.find((fn) => fn.toString().includes('trackPointer'))?.();
  effects.find((fn) => fn.toString().includes('beforeunload'))?.();
  effects.find((fn) => fn.toString().includes('finishRef.current = finish'))?.();
  const pointer = (tagName: string, inside = '') => pointers.forEach((fn) => fn({ button: 0, target: { tagName, closest: (selector: string) => (inside && selector.includes(inside) ? {} : null) } }));
  const input = () => {
    const node = nodes(render()).find((node) => node.type === 'input' && node.props?.className === 'sheet-fx-input');
    assert.ok(node, 'Missing formula input');
    return node.props!;
  };
  const type = (text: string) => {
    state.editing = true;
    fire('SheetEditStarted', { worksheet, row: state.row, column: state.column });
    fire('SheetEditChanging', { worksheet, row: state.row, column: state.column, value: { toPlainText: () => `${text}\r\n` } });
  };
  const point = (row: number, column: number, endRow = row, endColumn = column, sheet = 'sheet') => {
    pointer('CANVAS');
    Object.assign(state, { row, column, endRow, endColumn, sheet });
    selectionChanged();
  };
  const press = (key: string, shiftKey = false) => input().onKeyDown({ key, shiftKey, preventDefault() {}, currentTarget: { blur() {} } });
  const write = (text: string, caret = text.length) => {
    input().onFocus({ currentTarget: {} });
    press('a');
    input().onChange({ target: { value: text, selectionStart: caret } });
    input().onBlur();
  };
  const cell = (row: number, column: number) => workbook.sheets.sheet.cellData[row]?.[column]?.v;
  const save = async () => {
    const button = nodes(render()).find((node) => node.props?.title === 'Lưu chính thức (Ctrl+S)');
    assert.ok(button, 'Missing save button');
    button.props!.onClick();
    await new Promise((done) => setImmediate(done));
  };
  const pause = () => timers.splice(0).filter(({ ms }) => ms === 700).forEach(({ fn }) => fn());
  const autosave = async () => {
    render();
    const effect = effects.find((fn) => fn.toString().includes('persistWorkbook(false)') && fn.toString().includes('setTimeout'));
    assert.ok(effect, 'Missing autosave effect');
    timers.length = 0;
    effect();
    timers.splice(0).forEach(({ fn }) => fn());
    await new Promise((done) => setImmediate(done));
  };
  return { state, pointer, pause, autosave, render, input, type, cell, save, point, press, write, command: (id: string, options?: object, unitId = 'workbook') => fire('CommandExecuted', { id, options, params: { unitId } }), close: (navigate = false) => closer(navigate), select(row: number, column: number) { Object.assign(state, { row, column, endRow: -1, endColumn: -1 }); selectionChanged(); } };
}

test('closing saves formula-bar typing without Enter or a blur event', async () => {
  const editor = createEditor();
  editor.input().onFocus();
  editor.input().onChange({ target: { value: '123' } });
  assert.equal(await editor.close(), true);
  assert.equal(editor.state.saved[0].workbook.sheets.sheet.cellData[0]?.[0]?.v, 123);
  assert.equal(editor.state.navigations, 0);
});

test('closing commits pending formula text to its original cell without Enter', async () => {
  const editor = createEditor();
  editor.select(2, 1);
  editor.input().onFocus();
  editor.input().onChange({ target: { value: '=SUM(A1:A2)' } });
  editor.input().onBlur();
  editor.select(4, 3);
  assert.equal(editor.input().value, '');
  assert.equal(await editor.close(), true);
  assert.equal(editor.state.saved[0].workbook.sheets.sheet.cellData[2][1].v, '=SUM(A1:A2)');
  assert.equal(editor.state.saved[0].workbook.sheets.sheet.cellData[4], undefined);
  assert.equal(editor.state.navigations, 0);
});

test('Escape and the cancel button discard pending formula text before closing', async () => {
  for (const cancel of ['escape', 'button']) {
    const editor = createEditor();
    editor.input().onChange({ target: { value: 'Cancelled value' } });
    if (cancel === 'escape') editor.input().onKeyDown({ key: 'Escape', preventDefault() {}, currentTarget: { blur() {} } });
    else {
      const button = nodes(editor.render()).find((node) => node.type === 'button' && node.props?.title === 'Huỷ chỉnh sửa (Esc)');
      assert.ok(button);
      button.props!.onClick();
    }
    assert.equal(await editor.close(true), true);
    assert.deepEqual(editor.state.saved, []);
    assert.equal(editor.state.navigations, 1);
  }
});

test('a failed formula commit refuses exit and preserves the pending value for retry', async () => {
  const editor = createEditor();
  editor.input().onChange({ target: { value: 'Pending value' } });
  editor.state.failCommit = true;
  await assert.rejects(editor.close(true), /Cell write rejected/);
  assert.equal(editor.state.saved.length, 0);
  assert.equal(editor.state.navigations, 0);
  editor.state.failCommit = false;
  assert.equal(await editor.close(true), true);
  assert.equal(editor.state.saved[0].workbook.sheets.sheet.cellData[0][0].v, 'Pending value');
  assert.equal(editor.state.navigations, 1);
});

test('missing edit context and an unconfirmed Univer edit prevent close', async () => {
  const missing = createEditor();
  missing.state.available = false;
  missing.input().onChange({ target: { value: 'Keep pending' } });
  assert.equal(await missing.close(true), false);
  assert.equal(missing.state.saved.length, 0);
  assert.equal(missing.state.navigations, 0);
  const activeCell = createEditor();
  activeCell.state.editing = true;
  activeCell.state.canEndEditing = false;
  assert.equal(await activeCell.close(true), false);
  assert.equal(activeCell.state.saved.length, 0);
  assert.equal(activeCell.state.navigations, 0);
});

test('a spreadsheet that fails to start shows an error and never saves the untouched original as if it were edited', async () => {
  const editor = createEditor(source, true);
  assert.ok(nodes(editor.render()).some((node) => node.props?.role === 'alert'), 'Missing start-up error panel');
  assert.ok(editor.state.toasts.some((message) => message.includes('Không mở được bảng tính')));
  assert.equal(await editor.close(true), true);
  assert.deepEqual(editor.state.saved, []);
  assert.equal(editor.state.navigations, 1);
  const healthy = createEditor();
  assert.equal(nodes(healthy.render()).some((node) => node.props?.role === 'alert'), false);
});

test('closing an untouched spreadsheet writes nothing, even after the engine recalculated and laid it out', async () => {
  const editor = createEditor();
  editor.command('sheet.mutation.set-range-values', { onlyLocal: true, fromFormula: true });
  editor.command('sheet.mutation.set-row-data', { onlyLocal: true });
  editor.command('sheet.mutation.set-worksheet-row-auto-height');
  editor.command('sheet.mutation.set-range-values', undefined, 'another-workbook');
  assert.equal(await editor.close(true), true);
  assert.deepEqual(editor.state.saved, []);
  assert.equal(editor.state.navigations, 1);
});

test('an edited spreadsheet is saved once and closing again writes nothing more', async () => {
  const editor = createEditor();
  editor.command('sheet.mutation.set-range-values', {});
  assert.equal(await editor.close(), true);
  assert.equal(editor.state.saved.length, 1);
  assert.equal(await editor.close(), true);
  assert.equal(editor.state.saved.length, 1);
  editor.command('sheet.mutation.set-range-values', { onlyLocal: true, fromFormula: true });
  assert.equal(await editor.close(), true);
  assert.equal(editor.state.saved.length, 2);
});

test('the back button keeps formula-bar typing that was not confirmed', async () => {
  const editor = createEditor();
  editor.input().onChange({ target: { value: '55' } });
  const back = nodes(editor.render()).find((node) => node.props?.title === 'Quay về danh sách tệp');
  assert.ok(back);
  back.props!.onClick();
  await new Promise((done) => setImmediate(done));
  assert.equal(editor.state.saved[0].workbook.sheets.sheet.cellData[0][0].v, 55);
  assert.equal(editor.state.navigations, 1);
});

test('text still being typed into a cell is added to the saved workbook without touching the original', async () => {
  const { withTypedCell } = await import('../src/editors/sheet/sheetUiHelpers.ts');
  const book = { sheets: { a: { cellData: { 1: { 2: { v: 'old', s: 'x' }, 3: { v: 9 } } } } } } as never;
  const cells = (text: string, sheetId = 'a') => (withTypedCell(book, { sheetId, row: 1, column: 2, text }) as unknown as { sheets: { a: { cellData: Record<number, Record<number, unknown>> } } }).sheets.a.cellData[1];
  assert.deepEqual(cells('new'), { 2: { v: 'new', s: 'x', t: 1 }, 3: { v: 9 } });
  assert.deepEqual(cells('12')[2], { v: 12, s: 'x', t: 2 });
  assert.deepEqual(cells('007')[2], { v: '007', s: 'x', t: 1 });
  assert.deepEqual(cells('')[2], { s: 'x' });
  assert.equal(withTypedCell(book, null), book);
  assert.equal(withTypedCell(book, { sheetId: 'gone', row: 0, column: 0, text: 'x' }), book);
  assert.deepEqual(cells('new')[3], { v: 9 });
});

test('saving explicitly commits the cell being edited so the file and the grid agree', async () => {
  const editor = createEditor();
  editor.type('=1+2');
  editor.state.typed = { f: '=1+2', v: 3 };
  await editor.save();
  assert.deepEqual(editor.state.ended, [true]);
  assert.equal(editor.state.saved.length, 1);
  assert.deepEqual(editor.state.saved[0].workbook.sheets.sheet.cellData[0][0], { f: '=1+2', v: 3 });
});

test('Escape right after an explicit save cannot leave the file different from the grid', async () => {
  const editor = createEditor();
  editor.type('SAI');
  editor.state.typed = { v: 'SAI', t: 1 };
  await editor.save();
  assert.equal(editor.state.editing, false);
  assert.equal(editor.cell(0, 0), 'SAI');
  assert.equal(editor.state.saved[0].workbook.sheets.sheet.cellData[0][0].v, 'SAI');
});

test('an explicit save waits for a valid cell instead of storing half typed text', async () => {
  const editor = createEditor();
  editor.type('SAI');
  editor.state.canEndEditing = false;
  await editor.save();
  assert.deepEqual(editor.state.saved, []);
  assert.ok(editor.state.toasts.some((message) => message.includes('chưa hợp lệ')));
});

test('selecting another cell commits the formula bar to its original cell and the bar follows', () => {
  const editor = createEditor();
  editor.select(0, 1);
  editor.input().onFocus();
  editor.input().onChange({ target: { value: '55' } });
  editor.input().onBlur();
  editor.select(5, 1);
  assert.equal(editor.cell(0, 1), 55);
  assert.equal(editor.cell(5, 1), undefined);
  assert.equal(editor.input().value, '');
  editor.select(0, 1);
  assert.equal(editor.input().value, '55');
});

test('switching sheets while a formula still expects a reference keeps the formula open', async () => {
  const editor = createEditor();
  editor.select(0, 1);
  editor.input().onChange({ target: { value: '=SUM(' } });
  editor.input().onBlur();
  editor.pointer('SPAN', 'slide-tab-item');
  editor.state.sheet = 'other';
  editor.select(5, 1);
  assert.equal(editor.cell(0, 1), undefined);
  assert.equal(editor.input().value, '=SUM(');
  editor.input().onChange({ target: { value: '=SUM(C1:C2)' } });
  editor.input().onKeyDown({ key: 'Enter', preventDefault() {}, currentTarget: { blur() {} } });
  assert.equal(editor.cell(0, 1), '=SUM(C1:C2)');
});

test('moving to the formula bar in the middle of a cell edit carries the text over', async () => {
  const editor = createEditor();
  const target = { value: '', focus() {}, setSelectionRange() {}, blur() {} };
  editor.type('dau');
  editor.input().onFocus({ currentTarget: target });
  await new Promise((done) => setImmediate(done));
  assert.deepEqual(editor.state.ended, [false]);
  assert.equal(editor.input().value, 'dau');
  editor.input().onChange({ target: { value: 'dauXX' } });
  editor.input().onKeyDown({ key: 'Enter', preventDefault() {}, currentTarget: target });
  editor.select(0, 1);
  assert.equal(editor.cell(0, 0), 'dauXX');
  assert.equal(editor.input().value, '');
});

test('a paused draft holding a formula is stored as a formula', async () => {
  const { withTypedCell, awaitsReference } = await import('../src/editors/sheet/sheetUiHelpers.ts');
  const book = { sheets: { a: { cellData: { 0: { 0: { v: 'old', s: 'x', t: 1 } } } } } } as never;
  const cell = (text: string) => withTypedCell(book, { sheetId: 'a', row: 0, column: 0, text }).sheets.a.cellData[0][0];
  assert.deepEqual(cell('=1+2'), { f: '=1+2', s: 'x' });
  assert.deepEqual(cell('='), { v: '=', t: 1, s: 'x' });
  assert.deepEqual(['=', '=SUM(', '=A1+', '=A1; ', '=A1', '55', 'a+'].map(awaitsReference), [true, true, true, true, false, false, false]);
});

test('clicking and dragging cells while a formula expects a reference inserts it at the caret', () => {
  const editor = createEditor();
  editor.select(0, 1);
  editor.write('=1+');
  editor.point(0, 2);
  assert.equal(editor.input().value, '=1+C1');
  editor.point(1, 2);
  assert.equal(editor.input().value, '=1+C2');
  editor.write('=1+C2*');
  editor.point(1, 2, 4, 3);
  assert.equal(editor.input().value, '=1+C2*C2:D5');
  assert.equal(editor.cell(0, 1), undefined);
  editor.press('Enter');
  assert.equal(editor.cell(0, 1), '=1+C2*C2:D5');
  assert.deepEqual([editor.state.row, editor.state.column], [0, 1]);
  editor.select(2, 1);
  editor.write('=SUM()+4', 5);
  editor.point(0, 2);
  editor.point(0, 2, 999, 2);
  assert.equal(editor.input().value, '=SUM(C:C)+4');
  editor.press('Escape');
  assert.equal(editor.cell(2, 1), undefined);
  assert.equal(editor.input().value, '');
  assert.deepEqual([editor.state.row, editor.state.column], [2, 1]);
});

test('pointing at another sheet names it, and Enter writes and returns to the original cell', () => {
  const editor = createEditor();
  editor.select(0, 1);
  editor.write('=SUM(');
  editor.point(0, 0, 0, 0, 'Trang tính 2');
  assert.equal(editor.input().value, "=SUM('Trang tính 2'!A1");
  editor.pointer('SPAN', 'slide-tab-item');
  editor.select(3, 3);
  assert.equal(editor.input().value, "=SUM('Trang tính 2'!A1");
  editor.press('Enter');
  assert.equal(editor.cell(0, 1), "=SUM('Trang tính 2'!A1)");
  assert.deepEqual([editor.state.sheet, editor.state.row, editor.state.column], ['sheet', 0, 1]);
});

test('leaving the formula bar while pointing commits, and later clicks no longer edit the formula', () => {
  const leave: Record<string, (editor: ReturnType<typeof createEditor>) => void> = {
    Tab: (editor) => editor.press('Tab'),
    'Shift+Tab': (editor) => editor.press('Tab', true),
    Enter: (editor) => editor.press('Enter'),
    'a ribbon button, tab or the name box': (editor) => editor.pointer('BUTTON'),
    'a selection moved by code': (editor) => { editor.state.release(); editor.select(8, 0); },
    'a right click on the grid': (editor) => { editor.pointer('CANVAS'); editor.point(6, 6); editor.pointer('BUTTON'); },
  };
  for (const [name, act] of Object.entries(leave)) {
    const editor = createEditor();
    editor.select(3, 5);
    editor.write('=1+');
    if (!name.startsWith('a right')) editor.point(3, 2);
    act(editor);
    const stored = name.startsWith('a right') ? '=1+G7' : '=1+C4';
    assert.equal(editor.cell(3, 5), stored, name);
    editor.point(5, 3);
    assert.equal(editor.cell(3, 5), stored, name);
    assert.equal(editor.input().value, '', name);
  }
});

test('Tab in the formula bar moves right and Shift+Tab moves left', () => {
  const editor = createEditor();
  editor.select(3, 5);
  editor.write('abc');
  editor.press('Tab');
  editor.write('def');
  editor.press('Tab', true);
  assert.equal(editor.cell(3, 5), 'def');
  assert.deepEqual(editor.state.commands.filter(({ id }) => id === 'sheet.command.move-selection-enter-tab').map(({ params }) => params.direction), ['right', 'left']);
});

test('library buttons keep a pending formula open and insert at the caret', () => {
  const editor = createEditor();
  editor.select(3, 5);
  editor.write('=1+');
  editor.pointer('BUTTON', 'data-keeps-formula');
  assert.equal(editor.cell(3, 5), undefined);
  assert.equal(editor.input().value, '=1+');
});

test('formula-bar text is kept after a pause, on reload and dropped again by Escape', async () => {
  const editor = createEditor();
  editor.select(3, 5);
  editor.write('go do');
  await editor.autosave();
  assert.equal(editor.state.saved.length, 0);
  editor.write('go do');
  editor.pause();
  await editor.autosave();
  assert.equal(editor.state.saved.at(-1).workbook.sheets.sheet.cellData[3][5].v, 'go do');
  assert.equal(editor.cell(3, 5), undefined);
  editor.press('Escape');
  await editor.autosave();
  assert.equal(editor.state.saved.at(-1).workbook.sheets.sheet.cellData[3]?.[5], undefined);
  const reloading = createEditor();
  reloading.select(3, 5);
  reloading.write('=1+');
  let prevented = false;
  reloading.state.beforeUnload!({ preventDefault: () => { prevented = true; } });
  assert.equal(prevented, true);
  assert.equal(reloading.cell(3, 5), '=1+');
});

test('text still in the formula bar counts as unsaved when the document is flushed', async () => {
  for (const text of ['go do', '=1+']) {
    const editor = createEditor();
    editor.select(3, 5);
    editor.write(text);
    assert.equal(await editor.close(), true);
    assert.equal(editor.state.saved.length, 1);
    assert.equal(editor.cell(3, 5), text);
    assert.equal(await editor.close(), true);
    assert.equal(editor.state.saved.length, 1);
  }
});

test('a finished formula, a closed string and plain text still commit when a cell is clicked', async () => {
  const editor = createEditor();
  for (const [row, text, stored] of [[0, '=1+2', '=1+2'], [1, 'ghi chú+', 'ghi chú+'], [2, '=SUM(A1:A2)', '=SUM(A1:A2)']] as const) {
    editor.select(row, 1);
    editor.write(text);
    editor.point(7, 4);
    assert.equal(editor.cell(row, 1), stored);
    assert.equal(editor.input().value, '');
  }
  const { awaitsReference, closeFormula } = await import('../src/editors/sheet/sheetUiHelpers.ts');
  assert.deepEqual(['="a+', '="a+"&', '="a+"'].map(awaitsReference), [false, true, false]);
  assert.deepEqual(['=SUM(MAX(A1', '=LEN("(")', "=SUM('a (b'!A1"].map(closeFormula), ['=SUM(MAX(A1))', '=LEN("(")', "=SUM('a (b'!A1)"]);
});
