import test from 'node:test';
import assert from 'node:assert/strict';
import * as Y from 'yjs';
import { readFlat } from '../src/lib/live/flatSync';
import { mergeJson, writeLocalChanges } from '../src/lib/live/localChanges';
import { isStyleKey, mergeSheetText, SHEET_MAP, staleCells, styleKeyOfCell } from '../src/lib/live/sheetSync';

const flat = (entries: Record<string, unknown>) => new Map(Object.entries(entries).map(([key, value]) => [key, JSON.stringify(value)]));
const sheetOptions = { merge: mergeSheetText, keep: isStyleKey, require: styleKeyOfCell };

function shared(entries: Record<string, unknown>) {
  const map = new Y.Doc().getMap<unknown>(SHEET_MAP);
  flat(entries).forEach((value, key) => map.set(key, value));
  return map;
}

test('a cell typed by someone else survives while own changes are written', () => {
  const base = flat({ 'c:s:0:0': { v: 'cũ' } });
  const map = shared({ 'c:s:0:0': { v: 'cũ' }, 'c:s:3:0': { v: 'của B' } });
  writeLocalChanges(map, base, flat({ 'c:s:0:0': { v: 'cũ' }, 'c:s:0:1': { v: 10 } }), 'local', sheetOptions);
  assert.deepEqual(readFlat(map), flat({ 'c:s:0:0': { v: 'cũ' }, 'c:s:3:0': { v: 'của B' }, 'c:s:0:1': { v: 10 } }));
});

test('a cell changed by someone else is not reverted by an unrelated local change', () => {
  const base = flat({ 'c:s:0:0': { v: 1 }, 'c:s:0:1': { v: 2 } });
  const map = shared({ 'c:s:0:0': { v: 99 }, 'c:s:0:1': { v: 2 } });
  writeLocalChanges(map, base, flat({ 'c:s:0:0': { v: 1 }, 'c:s:0:1': { v: 3 } }), 'local', sheetOptions);
  assert.deepEqual(readFlat(map), flat({ 'c:s:0:0': { v: 99 }, 'c:s:0:1': { v: 3 } }));
});

test('own deletions are written and shared styles are kept', () => {
  const base = flat({ 'c:s:0:0': { v: 1 }, 'st:a': { bl: 1 } });
  const map = shared({ 'c:s:0:0': { v: 1 }, 'st:a': { bl: 1 } });
  writeLocalChanges(map, base, flat({}), 'local', sheetOptions);
  assert.deepEqual([...map.keys()], ['st:a']);
});

test('a written cell brings the style it points to', () => {
  const styles = { 'st:x': { bl: 1 } };
  const map = shared({});
  writeLocalChanges(map, flat(styles), flat({ ...styles, 'c:s:0:0': { v: 1, s: 'x' } }), 'local', sheetOptions);
  assert.equal(map.get('st:x'), JSON.stringify({ bl: 1 }));
});

test('content by one person and formatting by another on the same cell are both kept', () => {
  assert.deepEqual(JSON.parse(mergeSheetText('c:s:0:0', '{"v":1}', '{"v":2}', '{"v":1,"s":"r"}')), { v: 2, s: 'r' });
  assert.deepEqual(JSON.parse(mergeSheetText('c:s:0:0', '{"v":1}', '{"v":1,"s":"l"}', '{"f":"=A2","v":7}')), { f: '=A2', v: 7, s: 'l' });
});

test('row heights and column widths of the same sheet merge', () => {
  const merged = mergeJson({ rowData: {}, columnData: {} }, { rowData: { 1: { h: 40 } }, columnData: {} }, { rowData: {}, columnData: { 2: { w: 120 } } });
  assert.deepEqual(merged, { rowData: { 1: { h: 40 } }, columnData: { 2: { w: 120 } } });
});

test('lists of identified items merge by item', () => {
  const merged = mergeJson([{ id: 'a', t: 1 }, { id: 'b', t: 1 }], [{ id: 'a', t: 2 }, { id: 'b', t: 1 }], [{ id: 'a', t: 1 }, { id: 'c', t: 1 }]);
  assert.deepEqual(merged, [{ id: 'a', t: 2 }, { id: 'c', t: 1 }]);
});

test('missed cells are found when a workbook opens behind the shared state', () => {
  const shown = flat({ 'sh:s': {}, 'c:s:0:0': { v: 1, t: 2 } });
  assert.deepEqual(staleCells(shown, flat({ 'sh:s': {}, 'c:s:0:0': { v: 1 }, 'c:s:1:0': { v: 5 } })), [{ sheetId: 's', row: 1, column: 0 }]);
  assert.equal(staleCells(shown, flat({ 'sh:s': {}, 'sh:t': {} })), null);
});

test('two people typing in turn converge without losing a cell', () => {
  const seed = { 'sh:s': {} };
  const docs = [new Y.Doc(), new Y.Doc()];
  flat(seed).forEach((value, key) => docs[0].getMap(SHEET_MAP).set(key, value));
  Y.applyUpdate(docs[1], Y.encodeStateAsUpdate(docs[0]));
  const models = docs.map(() => ({ base: flat(seed), local: flat(seed) }));
  for (let step = 0; step < 20; step += 1) {
    models.forEach((model, person) => {
      model.local.set(`c:s:${person}:${step}`, JSON.stringify({ v: step }));
      writeLocalChanges(docs[person].getMap(SHEET_MAP), model.base, model.local, 'local', sheetOptions);
      model.base = new Map(model.local);
    });
    Y.applyUpdate(docs[0], Y.encodeStateAsUpdate(docs[1]));
    Y.applyUpdate(docs[1], Y.encodeStateAsUpdate(docs[0]));
    if (step % 3 === 0) models.forEach((model, person) => { model.base = readFlat(docs[person].getMap(SHEET_MAP)); model.local = new Map(model.base); });
  }
  for (const doc of docs) assert.equal([...doc.getMap(SHEET_MAP).keys()].filter((key) => key.startsWith('c:')).length, 40);
});
