import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';
import 'fake-indexeddb/auto';
import * as Y from 'yjs';
import { createPartKeeper, goneParts, SHEET_PARTS, SLIDE_PARTS, type PartKeeper, type Parts } from '../src/lib/live/deletedParts';
import { keepConcurrentWrites } from '../src/lib/live/concurrentWrites';
import { readFlat, type FlatState } from '../src/lib/live/flatSync';
import { createLiveRecovery, liveRecoveryKey, rescueStrandedCopies } from '../src/lib/live/liveRecovery';
import { mergeText, writeLocalChanges } from '../src/lib/live/localChanges';
import { flattenWorkbook, SHEET_MAP, unflattenWorkbook } from '../src/lib/live/sheetSync';
import { flattenPresentation, readSlides, SLIDE_COMMENT_MAP, SLIDE_MAP, unflattenPresentation, writeSlides } from '../src/lib/live/slideSync';

type Edit = (state: any) => void;
type App = { parts: Parts; maps: string[]; read: (ydoc: Y.Doc) => FlatState; write: (ydoc: Y.Doc, base: FlatState, local: FlatState) => void; open: (state: FlatState) => any; close: (value: any) => FlatState };

const slides: App = {
  parts: SLIDE_PARTS,
  maps: [SLIDE_MAP, SLIDE_COMMENT_MAP],
  read: readSlides,
  write: (ydoc, base, local) => { writeSlides(ydoc, base, local, 'local'); },
  open: (state) => unflattenPresentation(state)!.presentation,
  close: (presentation) => flattenPresentation({ kind: 'slide', presentation, comments: [] }),
};
const sheets: App = {
  parts: SHEET_PARTS,
  maps: [SHEET_MAP],
  read: (ydoc) => readFlat(ydoc.getMap(SHEET_MAP)),
  write: (ydoc, base, local) => { writeLocalChanges(ydoc.getMap(SHEET_MAP), base, local, 'local'); },
  open: (state) => unflattenWorkbook(state)!.workbook,
  close: (workbook) => flattenWorkbook(workbook, {}),
};

class Person {
  readonly ydoc = new Y.Doc();
  readonly keeper: PartKeeper | null;
  state: FlatState = new Map();
  private readonly app: App;
  constructor(app: App, id: number, restores: boolean) {
    this.app = app;
    this.ydoc.clientID = id;
    this.keeper = restores ? createPartKeeper(app.parts) : null;
    for (const name of app.maps) {
      const map = this.ydoc.getMap(name) as Y.Map<unknown>;
      keepConcurrentWrites(map);
      map.observe((event, transaction) => {
        if (transaction.origin === 'local') return;
        const gone = goneParts(app.parts, event);
        this.keeper?.bury(this.state, gone, transaction);
        this.restore(gone.gone);
        this.look();
      });
    }
  }
  restore(ids?: string[]) {
    const shared = new Map(this.app.read(this.ydoc));
    const kept = this.keeper?.restore(shared, ids);
    if (kept) this.write(shared, kept);
  }
  private write(base: FlatState, local: FlatState) { this.app.write(this.ydoc, base, local); }
  edit(change: Edit) {
    const value = structuredClone(this.app.open(this.state));
    change(value);
    const local = this.app.close(value);
    this.keeper?.track(this.state, local);
    this.write(this.state, local);
    this.state = local;
  }
  look() { this.state = this.app.close(this.app.open(this.app.read(this.ydoc))); }
  settle() { this.edit(() => undefined); this.restore(); this.look(); }
  get seen() { return this.app.open(this.app.read(this.ydoc)); }
}

function exchange(...people: Person[]) {
  for (let round = 0; round < 4; round += 1) {
    const updates = people.map(({ ydoc }) => Y.encodeStateAsUpdate(ydoc));
    people.forEach(({ ydoc }, to) => updates.forEach((update, from) => { if (from !== to) Y.applyUpdate(ydoc, update, 'live-remote'); }));
  }
}

function start(kind: App, value: unknown, ...restores: boolean[]) {
  const people = restores.map((able, index) => new Person(kind, index + 1, able));
  people[0].state = new Map();
  kind.write(people[0].ydoc, new Map(), kind.close(value));
  people[0].state = kind.read(people[0].ydoc);
  exchange(...people);
  return people;
}

const slide = (id: string) => ({ id, layout: 'blank', background: { type: 'solid', value: '#fff' }, notes: `ghi chú ${id}`, elements: ['a', 'b'].map((name) => ({ id: `${id}${name}`, type: 'text', x: 1, y: 2, width: 3, height: 4, text: `${id} ${name}` })) });
const deck = () => ({ aspectRatio: '16:9', themeId: 'default', slides: [slide('s1'), slide('s2'), slide('s3')] });
const sheet = (id: string) => ({ id, name: `Bảng ${id}`, rowCount: 20, columnCount: 9, cellData: { 0: { 0: { v: `${id} một` }, 1: { v: 2 } }, 3: { 3: { v: `${id} hai` } } }, rowData: {}, columnData: {}, mergeData: [] });
const book = () => ({ id: 'wb', name: 'Bảng', appVersion: '1', locale: 'viVN', styles: {}, sheetOrder: ['a', 'b', 'c'], sheets: { a: sheet('a'), b: sheet('b'), c: sheet('c') } });

const dropSlide: Edit = (value) => { value.slides = value.slides.filter(({ id }: { id: string }) => id !== 's2'); };
const dropSheet: Edit = (value) => { value.sheetOrder = ['a', 'c']; delete value.sheets.b; };
const second = (value: any) => value.slides.find(({ id }: { id: string }) => id === 's2');
const slideEdits: Array<[string, Edit, (value: any) => void]> = [
  ['text', (value) => { second(value).elements[0].text = 'chữ mới'; }, (value) => assert.deepEqual(value.elements.map((item: any) => item.text), ['chữ mới', 's2 b'])],
  ['notes', (value) => { second(value).notes = 'ghi chú mới'; }, (value) => assert.equal(value.notes, 'ghi chú mới')],
  ['comment', (value) => { second(value).comments = [{ id: 'k1', author: 'B', text: 'góp ý', createdAt: 1 }]; }, (value) => assert.equal(value.comments[0].text, 'góp ý')],
  ['text with a new slide', (value) => { second(value).notes = 'mới'; value.slides.push(slide('s4')); }, (value) => assert.equal(value.notes, 'mới')],
];
const able: Array<[string, boolean, boolean]> = [['both new', true, true], ['deleted by a 0.3.28 app', false, true], ['edited in a 0.3.28 app', true, false]];

for (const [who, deleter, editor] of able) {
  test(`a slide deleted while someone edits it stays whole and keeps the edit, ${who}`, () => {
    for (const flip of [false, true]) for (const [what, change, check] of slideEdits) {
      const people = start(slides, deck(), ...(flip ? [editor, deleter] : [deleter, editor]));
      const [remover, writer] = flip ? [people[1], people[0]] : people;
      remover.edit(dropSlide);
      writer.edit(change);
      exchange(...people);
      people.forEach((person) => person.settle());
      exchange(...people);
      for (const person of people) {
        const back = second(person.seen);
        assert.ok(back, `${what}: slide is there`);
        assert.equal(back.elements.length, 2, `${what}: every box is there`);
        assert.match(back.notes, /ghi chú s2|mới/);
        check(back);
      }
      assert.deepEqual(people[0].seen, people[1].seen);
      if (!what.includes('new slide')) assert.deepEqual(people[0].seen.slides.map(({ id }: { id: string }) => id), ['s1', 's2', 's3']);
    }
  });

  test(`a sheet deleted while someone edits it stays whole and keeps the edit, ${who}`, () => {
    for (const row of [false, true]) {
      const people = start(sheets, book(), deleter, editor);
      people[0].edit(dropSheet);
      people[1].edit((value) => { value.sheets.b.cellData[5] = { 1: { v: 'mới' } }; if (row) value.sheets.b.rowData = { 5: { h: 60 } }; });
      exchange(...people);
      people.forEach((person) => person.settle());
      exchange(...people);
      for (const person of people) {
        const { sheetOrder, sheets: all } = person.seen;
        assert.deepEqual(sheetOrder, ['a', 'b', 'c']);
        assert.deepEqual([all.b.name, all.b.cellData[0][0].v, all.b.cellData[3][3].v, all.b.cellData[5][1].v], ['Bảng b', 'b một', 'b hai', 'mới']);
      }
    }
  });
}

test('a slide or sheet nobody is editing stays deleted, and so does one deleted again after it came back', () => {
  const [one, two] = start(slides, deck(), true, true);
  one.edit(dropSlide);
  two.edit((value) => { value.slides[0].notes = 'khác'; });
  exchange(one, two);
  [one, two].forEach((person) => person.settle());
  assert.equal(second(one.seen), undefined);
  assert.equal(second(two.seen), undefined);
  assert.ok(![...readSlides(two.ydoc).keys()].some((key) => key.includes('s2')));

  const [first, other] = start(slides, deck(), true, true);
  first.edit(dropSlide);
  other.edit((value) => { second(value).notes = 'giữ'; });
  exchange(first, other);
  assert.equal(second(first.seen).elements.length, 2);
  first.edit(dropSlide);
  exchange(first, other);
  [first, other].forEach((person) => person.settle());
  exchange(first, other);
  assert.equal(second(other.seen), undefined);
  assert.ok(![...readSlides(first.ydoc).keys()].some((key) => key.includes('s2')));
});

test('a box or a cell deleted on its own does not come back when someone changes the rest', () => {
  for (const pair of [[true, true], [false, true], [true, false]]) {
    const [one, two] = start(slides, deck(), ...pair);
    one.edit((value) => { second(value).elements.shift(); });
    two.edit((value) => { second(value).background = { type: 'solid', value: '#000' }; });
    exchange(one, two);
    [one, two].forEach((person) => person.settle());
    exchange(one, two);
    assert.deepEqual(second(one.seen).elements.map(({ id }: { id: string }) => id), ['s2b']);
    const [left, right] = start(sheets, book(), ...pair);
    left.edit((value) => { delete value.sheets.b.cellData[0]; });
    right.edit((value) => { value.sheets.b.rowData = { 4: { h: 50 } }; value.sheets.c.name = 'Đổi tên'; });
    exchange(left, right);
    [left, right].forEach((person) => person.settle());
    exchange(left, right);
    assert.equal(right.seen.sheets.b.cellData[0], undefined);
  }
});

test('work left on this device is found again after leaving the team or after the file is deleted', async () => {
  const { get, set } = await import('idb-keyval');
  const [team, item, other] = ['T', 'I', 'J'].map((letter) => letter.repeat(20));
  await createLiveRecovery(team, item).write(new Uint8Array([1]));
  await createLiveRecovery(team, item, 3).write(new Uint8Array([2]));
  await createLiveRecovery(team, other).write(new Uint8Array([9]));
  await set('khác', 1);
  const kept: number[] = [];
  assert.equal(await rescueStrandedCopies(team, item, async (update) => { kept.push(update[0]); }), 2);
  assert.deepEqual(kept.sort(), [1, 2]);
  assert.equal(await rescueStrandedCopies(team, item, async () => undefined), 0);
  assert.ok(await get(liveRecoveryKey(team, other)));
});

const range = (text: string, piece: string, extra: Record<string, unknown>) => ({ start: text.indexOf(piece), text: piece, ...extra });
const joined = (base: unknown, local: unknown, remote: unknown) => JSON.parse(mergeText('e', JSON.stringify(base), JSON.stringify(local), JSON.stringify(remote)));
const placed = (value: any, field: string) => (value[field] ?? []).every((item: any) => value.text.startsWith(item.text, item.start));

test('every kind of text range follows the text when two people type in the same box', () => {
  const text = 'nước H2O và khí CO2 đây';
  const one = 'Uống nước H2O và khí CO2 đây';
  const two = 'nước H2O và rất nhiều khí CO2 đây';
  const fields = (value: string) => ({ text: value, textLinks: [range(value, 'đây', { url: 'https://a.vn' })], textMarks: [range(value, 'O và'.slice(0, 1), { caps: 'all' }), range(value, 'CO2', { baseline: -25 })], textRuns: [range(value, 'khí', { bold: true })] });
  for (const [local, remote] of [[one, two], [two, one]]) {
    const merged = joined(fields(text), fields(local), fields(remote));
    assert.equal(merged.text, 'Uống nước H2O và rất nhiều khí CO2 đây');
    assert.deepEqual(merged, fields(merged.text));
  }
});

test('ranges a 0.3.28 app left where they were or never had are put right during a merge', () => {
  const text = 'khí CO2 đây';
  const base = { text, textMarks: [range(text, 'CO2', { baseline: -25 })] };
  const older = { ...base, text: 'Rất nhiều khí CO2 đây' };
  const newer = { text: 'khí CO2 ở đây', textMarks: [range(text, 'CO2', { baseline: -25 })] };
  for (const [local, remote] of [[older, newer], [newer, older]]) {
    const merged = joined(base, local, remote);
    assert.equal(merged.text, 'Rất nhiều khí CO2 ở đây');
    assert.deepEqual(merged.textMarks, [range(merged.text, 'CO2', { baseline: -25 })]);
  }
  const plain = { text };
  for (const flip of [false, true]) {
    const typed = { text: `Rất nhiều ${text}` };
    const marked = { text, textMarks: base.textMarks };
    const merged = flip ? joined(plain, marked, typed) : joined(plain, typed, marked);
    assert.deepEqual(merged.textMarks, [range(merged.text, 'CO2', { baseline: -25 })]);
  }
});

test('formatting two people add or clear in the same box is combined', () => {
  const text = 'một hai ba bốn';
  const mark = (piece: string, caps = 'all') => range(text, piece, { caps });
  const base = { text, textMarks: [mark('một'), mark('bốn')] };
  const local = { text, textMarks: [mark('hai'), mark('bốn')] };
  const remote = { text, textMarks: [mark('một'), mark('ba'), mark('bốn', 'small')] };
  assert.deepEqual(joined(base, local, remote).textMarks, [mark('hai'), mark('ba'), mark('bốn', 'small')]);
  assert.deepEqual(joined(base, remote, local).textMarks, [mark('hai'), mark('ba'), mark('bốn', 'small')]);
  assert.deepEqual(joined(base, { text }, { text: `${text} năm`, textMarks: base.textMarks }), { text: `${text} năm` });
  assert.deepEqual(joined(base, { text, textMarks: [mark('một', 'small'), mark('bốn')] }, { text, textMarks: [range(text, 'một hai', { caps: 'none' }), mark('bốn')] }).textMarks, [mark('một', 'small'), mark('bốn')]);
  const gone = joined(base, { text: 'hai ba bốn', textMarks: [{ ...mark('bốn'), start: 7 }] }, { ...base, color: '#f00' });
  assert.ok(gone.color === '#f00' && placed(gone, 'textMarks') && gone.textMarks.length === 1);
});

const REACT = `
let cells = [], at = 0, waiting = [];
const slot = (make) => (cells[at] ??= make(), cells[at++]);
const changed = (old, next) => !old || !next || old.length !== next.length || next.some((item, index) => !Object.is(item, old[index]));
export const createElement = () => null;
export const useRef = (current) => slot(() => ({ current }));
export const useState = (first) => { const cell = slot(() => ({ value: typeof first === 'function' ? first() : first })); return [cell.value, () => {}]; };
export const useMemo = (make, deps) => { const cell = slot(() => ({})); if (changed(cell.deps, deps)) Object.assign(cell, { deps, value: make() }); return cell.value; };
export const useCallback = (run, deps) => useMemo(() => run, deps);
export const useEffect = (run, deps) => { const cell = slot(() => ({})); if (changed(cell.deps, deps)) { cell.deps = deps; waiting.push(cell); cell.run = run; } };
export const render = (hook) => { at = 0; hook(); const due = waiting; waiting = []; due.forEach((cell) => cell.stop?.()); due.forEach((cell) => { cell.stop = cell.run(); }); };
export const unmount = () => { cells.forEach((cell) => cell.stop?.()); cells = []; };
`;
const reactUrl = `data:text/javascript,${encodeURIComponent(REACT)}`;

test('opening a shared workbook twice does not delete the cells a colleague typed meanwhile', async () => {
  registerHooks({ resolve: (specifier, context, next) => (specifier === 'react' && /useSheetLive|live\/presence/.test(context.parentURL ?? '') ? { url: reactUrl, shortCircuit: true } : next(specifier, context)) });
  Object.defineProperty(globalThis, 'window', { configurable: true, value: Object.assign(new EventTarget(), { document: { visibilityState: 'visible' } }) });
  const { render, unmount } = await import(reactUrl);
  const { useSheetLive } = await import('../src/editors/sheet/useSheetLive');
  const { Awareness } = await import('y-protocols/awareness');
  const colleague = new Y.Doc();
  sheets.write(colleague, new Map(), sheets.close(book()));
  const ydoc = new Y.Doc();
  Y.applyUpdate(ydoc, Y.encodeStateAsUpdate(colleague));
  const engine = () => {
    const data: any = structuredClone(book());
    const sheetApi = (id: string) => data.sheets[id] && { getSheetId: () => id, activate: () => undefined, getSelection: () => null, getSheet: () => ({ getCellRaw: (row: number, column: number) => data.sheets[id].cellData[row]?.[column] }) };
    return {
      Event: { CommandExecuted: 'c' },
      addEvent: () => ({ dispose: () => undefined }),
      registerComponent: () => ({ dispose: () => undefined }),
      getActiveWorkbook: () => ({ getId: () => 'wb', save: () => structuredClone(data), getActiveSheet: () => sheetApi('a'), getSheetBySheetId: sheetApi }),
      syncExecuteCommand: (_id: string, { subUnitId, cellValue }: any) => {
        for (const [row, columns] of Object.entries<any>(cellValue)) for (const [column, cell] of Object.entries<any>(columns)) {
          const line = (data.sheets[subUnitId].cellData[row] ??= {});
          if (cell) line[column] = cell; else delete line[column];
        }
      },
    };
  };
  const awareness = new Awareness(ydoc);
  const apiRef: any = { current: engine() };
  const live: any = { ydoc, awareness, user: { uid: 'b', name: 'B', color: '#000' }, readOnly: false, bar: null };
  const same = { live, apiRef, editingRef: { current: false }, onBeforeReload: () => undefined, onReloaded: () => undefined };
  const key = 'c:a:8:2';
  try {
    render(() => useSheetLive({ ...same, epoch: 1 }));
    colleague.getMap(SHEET_MAP).set(key, JSON.stringify({ v: 'của A' }));
    Y.applyUpdate(ydoc, Y.encodeStateAsUpdate(colleague), 'live-remote');
    apiRef.current = engine();
    render(() => useSheetLive({ ...same, epoch: 2 }));
    await new Promise((done) => { setTimeout(done, 250); });
    assert.equal(JSON.parse(ydoc.getMap(SHEET_MAP).get(key) as string ?? 'null')?.v, 'của A');
    assert.equal(apiRef.current.getActiveWorkbook().save().sheets.a.cellData[8][2].v, 'của A');
  } finally {
    unmount();
    awareness.destroy();
    Reflect.deleteProperty(globalThis, 'window');
  }
});
