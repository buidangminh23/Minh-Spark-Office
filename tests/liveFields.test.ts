import test from 'node:test';
import assert from 'node:assert/strict';
import * as Y from 'yjs';
import { readFlat } from '../src/lib/live/flatSync';
import { fieldState, flattenFields, unflattenFields, type LiveFieldValues } from '../src/lib/live/liveFields';
import { writeLocalChanges } from '../src/lib/live/localChanges';
import { onlyCellChanges, unflattenWorkbook } from '../src/lib/live/sheetSync';

const comment = (id: string, createdAt: number, replies?: Array<{ id: string; author: string; text: string; createdAt: number }>) => ({ id, author: 'A', text: id, createdAt, resolved: false, ...(replies ? { replies } : {}) });
const reply = (id: string, createdAt: number) => ({ id, author: 'B', text: id, createdAt });

test('comments, replies and settings round-trip', () => {
  const values: LiveFieldValues = { comments: [comment('b', 2, [reply('r1', 3)]), comment('a', 1)], printSettings: { paper: 'A4' } };
  assert.deepEqual(unflattenFields(flattenFields(values)), values);
  assert.deepEqual(unflattenFields(flattenFields({ comments: [] })), { comments: [] });
});

test('comments and replies written offline by two people all survive', () => {
  const docs = [new Y.Doc(), new Y.Doc()];
  const base = flattenFields({ comments: [comment('a', 1)] });
  base.forEach((value, key) => docs[0].getMap('m').set(key, value));
  Y.applyUpdate(docs[1], Y.encodeStateAsUpdate(docs[0]));
  writeLocalChanges(docs[0].getMap('m'), base, flattenFields({ comments: [comment('n0', 5), comment('a', 1, [reply('r0', 6)])] }), 'x');
  writeLocalChanges(docs[1].getMap('m'), base, flattenFields({ comments: [comment('n1', 7), comment('a', 1, [reply('r1', 8)])] }), 'x');
  Y.applyUpdate(docs[0], Y.encodeStateAsUpdate(docs[1]));
  Y.applyUpdate(docs[1], Y.encodeStateAsUpdate(docs[0]));
  for (const doc of docs) {
    const { comments } = unflattenFields(fieldState(readFlat(doc.getMap('m'))));
    assert.deepEqual(comments, [comment('n1', 7), comment('n0', 5), comment('a', 1, [reply('r0', 6), reply('r1', 8)])]);
  }
});

test('a reopened workbook uses the shared fields and they do not reload the grid', () => {
  const state = new Map([['wb', '{}'], ['order', '["s"]'], ['x', '{"comments":[]}'], ['sh:s', '{"id":"s"}'], ...flattenFields({ comments: [comment('a', 1)], macros: [] })]);
  const content = unflattenWorkbook(state);
  assert.deepEqual(content?.comments, [comment('a', 1)]);
  assert.deepEqual(onlyCellChanges(['f:comments', 'fc:a', 'c:s:0:0']), [{ sheetId: 's', row: 0, column: 0 }]);
});
