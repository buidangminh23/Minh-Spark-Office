import assert from 'node:assert/strict';
import { test } from 'node:test';
import { getSchema } from '@tiptap/core';
import Image from '@tiptap/extension-image';
import StarterKit from '@tiptap/starter-kit';
import { TableKit } from '@tiptap/extension-table';
import { history, undo } from '@tiptap/pm/history';
import { AllSelection, EditorState, TextSelection, type Command, type Plugin, type Transaction } from '@tiptap/pm/state';
import { CellSelection, deleteCellSelection, deleteRow, deleteTable, mergeCells } from '@tiptap/pm/tables';
import { findMatches } from '../src/editors/doc/search';
import { DeletionMark, FormatChangeMark, InsertionMark, TrackChanges, collectChanges } from '../src/editors/doc/trackChanges';

const schema = getSchema([StarterKit, TableKit, Image.configure({ inline: true }), InsertionMark, DeletionMark, FormatChangeMark]);
const p = (...parts: unknown[]) => ({ type: 'paragraph', content: parts });
const t = (text: string, marks?: unknown[]) => ({ type: 'text', text, ...(marks ? { marks } : {}) });
const doc = (...blocks: unknown[]) => ({ type: 'doc', content: blocks });
const cell = (text: string) => ({ type: 'tableCell', content: [p(...(text ? [t(text)] : []))] });
const row = (...cells: string[]) => ({ type: 'tableRow', content: cells.map(cell) });
const own = { type: 'insertion', attrs: { author: 'A', date: 1 } };

const makeState = (json: unknown) => {
  const plugins = (TrackChanges.config.addProseMirrorPlugins as () => Plugin[]).call({ storage: { enabled: true }, options: { author: 'A' } });
  return EditorState.create({ doc: schema.nodeFromJSON(json), plugins: [history(), ...plugins] });
};
const visible = (state: EditorState) => state.doc.textBetween(0, state.doc.content.size, '|', '*');
const kinds = (state: EditorState) => collectChanges(state.doc).map((c) => `${c.kind}:${c.text}`);
const run = (state: EditorState, name: string, ...args: unknown[]) => {
  const commands = (TrackChanges.config.addCommands as () => Record<string, (...input: unknown[]) => (props: unknown) => boolean>).call({ storage: { enabled: true } });
  let result = state;
  commands[name](...args)({ state, tr: state.tr, dispatch: (tr: Transaction) => { result = state.apply(tr); } });
  result.doc.check();
  return result;
};
const exec = (state: EditorState, command: Command) => {
  let result = state;
  command(state, (tr) => { result = state.apply(tr); });
  result.doc.check();
  return result;
};
const accept = (state: EditorState) => run(state, 'acceptAllChanges');
const reject = (state: EditorState) => run(state, 'rejectAllChanges');
const find = (state: EditorState, text: string) => {
  let at = -1;
  state.doc.descendants((node, pos) => { if (at < 0 && node.isText && node.text!.includes(text)) at = pos + node.text!.indexOf(text); });
  return at;
};

test('accepting a deletion over three paragraphs joins the outer ones', () => {
  const next = (() => { const s = makeState(doc(p(t('abcd')), p(t('mid')), p(t('efgh')))); return s.apply(s.tr.delete(3, 14)); })();
  assert.equal(visible(next), 'abcd|mid|efgh');
  assert.equal(visible(accept(next)), 'abgh');
  assert.equal(visible(reject(next)), 'abcd|mid|efgh');
});

test('accepting a deletion that skips an empty paragraph joins across it', () => {
  const s = makeState(doc(p(t('abcd')), p(), p(t('efgh'))));
  const next = s.apply(s.tr.delete(3, 11));
  assert.equal(visible(next), 'abcd||efgh');
  assert.equal(visible(accept(next)), 'abgh');
});

test('a deleted paragraph break at either edge is joined on accept', () => {
  const s = makeState(doc(p(t('abcd')), p(t('efgh'))));
  const tail = s.apply(s.tr.delete(3, 7));
  assert.equal(visible(tail), 'abcd|efgh');
  assert.equal(visible(accept(tail)), 'abefgh');
  const lead = s.apply(s.tr.delete(5, 9));
  assert.equal(visible(lead), 'abcd|efgh');
  assert.equal(visible(accept(lead)), 'abcdgh');
});

test('two separate deletions in adjacent paragraphs keep the paragraph break', () => {
  const s = makeState(doc(p(t('abcd')), p(t('efgh'))));
  let next = s.apply(s.tr.delete(3, 5));
  next = next.apply(next.tr.delete(7, 9));
  assert.deepEqual(kinds(next), ['deletion:cd', 'deletion:ef']);
  assert.equal(visible(accept(next)), 'ab|gh');
});

test('text typed after a cross-paragraph deletion is not merged into the next paragraph', () => {
  const s = makeState(doc(p(t('abcd')), p(t('efgh'))));
  const deleted = s.apply(s.tr.delete(3, 9));
  const typed = deleted.apply(deleted.tr.insertText('X', 5, 5));
  assert.equal(visible(typed), 'abcdX|efgh');
  assert.equal(visible(accept(typed)), 'abX|gh');
});

test('accepting the two halves one by one also joins', () => {
  const s = makeState(doc(p(t('abcd')), p(t('efgh'))));
  const next = s.apply(s.tr.delete(3, 9));
  const [first, second] = collectChanges(next.doc);
  const one = run(next, 'acceptChange', { from: first.from, to: first.to });
  assert.equal(visible(one), 'abefgh');
  assert.equal(visible(accept(one)), 'abgh');
  const other = run(next, 'acceptChange', { from: second.from, to: second.to });
  assert.equal(visible(other), 'abcdgh');
  assert.equal(visible(accept(other)), 'abgh');
});

test('typing over several paragraphs then accepting leaves one paragraph', () => {
  const s = makeState(doc(p(t('abcd')), p(t('efgh'))));
  const next = s.apply(s.tr.insertText('Z', 3, 9));
  assert.equal(visible(accept(next)), 'abZgh');
  assert.equal(visible(reject(next)), 'abcd|efgh');
});

test('undo restores the document in one step after a cross-paragraph deletion and after accepting it', () => {
  const s = makeState(doc(p(t('abcd')), p(t('efgh'))));
  const next = s.apply(s.tr.delete(3, 9));
  const undone = exec(next, undo);
  assert.equal(visible(undone), 'abcd|efgh');
  assert.deepEqual(kinds(undone), []);
  const accepted = accept(next);
  assert.equal(visible(accepted), 'abgh');
  assert.equal(visible(exec(accepted, undo)).replace('|', ''), 'abcdefgh');
});

test('Ctrl+A then Delete is tracked instead of erasing the document', () => {
  const s = makeState(doc(p(t('abcd')), p(t('efgh'))));
  const all = s.apply(s.tr.setSelection(new AllSelection(s.doc)));
  const next = all.apply(all.tr.deleteSelection());
  assert.equal(visible(next), 'abcd|efgh');
  assert.deepEqual(kinds(next), ['deletion:abcd', 'deletion:efgh']);
  assert.equal(visible(accept(next)), '');
  assert.equal(accept(next).doc.childCount, 1);
  const typed = all.apply(all.tr.insertText('Z'));
  assert.ok(visible(typed).includes('abcd') && visible(typed).includes('Z'));
  assert.equal(visible(accept(typed)).replaceAll('|', ''), 'Z');
});

test('loading a document and remote collaboration updates are never tracked', () => {
  const s = makeState(doc(p(t('abcd'))));
  const other = schema.nodeFromJSON(doc(p(t('moi')))).content;
  for (const [key, value] of [['preventUpdate', false], ['y-sync$', { isChangeOrigin: true }]] as const) {
    const next = s.apply(s.tr.replaceWith(0, s.doc.content.size, other).setMeta(key, value));
    assert.equal(visible(next), 'moi');
    assert.deepEqual(kinds(next), []);
  }
});

test('deleting a table row is tracked and accepting removes the whole row', () => {
  const s = makeState(doc({ type: 'table', content: [row('a1', 'a2'), row('b1', ''), row('c1', 'c2')] }, p(t('end'))));
  const at = s.apply(s.tr.setSelection(TextSelection.create(s.doc, find(s, 'b1') + 1)));
  const next = exec(at, deleteRow);
  assert.deepEqual(kinds(next), ['deletion:b1']);
  assert.equal(next.doc.child(0).childCount, 3);
  assert.equal(accept(next).doc.child(0).childCount, 2);
  assert.equal(reject(next).doc.child(0).childCount, 3);
});

test('deleting a whole table is tracked and accepting removes the table', () => {
  const s = makeState(doc(p(t('top')), { type: 'table', content: [row('a1', 'a2'), row('b1', 'b2')] }, p(t('end'))));
  const at = s.apply(s.tr.setSelection(TextSelection.create(s.doc, find(s, 'a1') + 1)));
  const next = exec(at, deleteTable);
  assert.equal(next.doc.childCount, 3);
  assert.equal(visible(accept(next)), 'top|end');
  const partial = run(next, 'acceptChange', { from: find(next, 'a1'), to: find(next, 'a1') + 2 });
  assert.equal(partial.doc.child(1).type.name, 'table');
  assert.ok(visible(partial).includes('b2'));
});

test('merging cells while tracking keeps a valid table', () => {
  const s = makeState(doc({ type: 'table', content: [row('a1', 'a2'), row('b1', 'b2')] }));
  const selected = s.apply(s.tr.setSelection(CellSelection.create(s.doc, find(s, 'a1') - 2, find(s, 'a2') - 2)));
  const next = exec(selected, mergeCells);
  assert.equal(next.doc.child(0).child(0).childCount, 1);
  assert.equal(next.doc.child(0).child(0).child(0).attrs.colspan, 2);
  assert.equal(next.doc.child(0).child(0).textContent.replaceAll('|', ''), 'a1a2');
});

test('moving a paragraph while tracking leaves no empty paragraph after accepting', () => {
  const s = makeState(doc(p(t('one')), p(t('two')), p(t('three'))));
  const next = s.apply(s.tr.replaceWith(0, 10, [s.doc.child(1), s.doc.child(0)]));
  assert.equal(visible(accept(next)), 'two|one|three');
});

test('resizing an image while tracking does not duplicate it', () => {
  const s = makeState(doc(p(t('a'), { type: 'image', attrs: { src: 'data:image/png;base64,AA==' } }, t('b'))));
  const next = s.apply(s.tr.setNodeMarkup(2, undefined, { ...s.doc.nodeAt(2)!.attrs, width: 80 }));
  assert.equal(visible(next), 'a*b');
  assert.deepEqual(kinds(next), []);
  const swapped = s.apply(s.tr.setNodeMarkup(2, undefined, { ...s.doc.nodeAt(2)!.attrs, src: 'data:image/png;base64,AAAA' }));
  assert.deepEqual(collectChanges(swapped.doc).map((c) => c.kind).sort(), ['deletion', 'insertion']);
});

test('own inserted paragraphs inside a deleted block do not come back empty', () => {
  const s = makeState(doc(p(t('one')), p(t('mine', [own])), p(t('two')), p(t('three'))));
  const next = s.apply(s.tr.delete(0, 16));
  assert.equal(visible(next), 'one|two|three');
  assert.equal(visible(accept(next)), 'three');
});

test('several ranges are resolved in a single transaction', () => {
  const s = makeState(doc(p(t('abcdef'))));
  let next = s.apply(s.tr.delete(1, 2));
  next = next.apply(next.tr.delete(5, 6));
  const ranges = collectChanges(next.doc).map(({ from, to }) => ({ from, to }));
  assert.equal(ranges.length, 2);
  assert.equal(visible(run(next, 'resolveChanges', ranges, true)), 'bcdf');
  assert.equal(visible(run(next, 'resolveChanges', ranges, false)), 'abcdef');
});

test('random deletions while tracking always reject to the original and accept to a plain edit', () => {
  let seed = 7;
  const random = (max: number) => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed % max; };
  const base = doc(p(t('abcd')), { type: 'bulletList', content: [{ type: 'listItem', content: [p(t('efg'))] }, { type: 'listItem', content: [p(t('hij'))] }] }, p(), { type: 'blockquote', content: [p(t('klm')), p(t('nop'))] }, p(t('qrst')));
  for (let round = 0; round < 400; round++) {
    const s = makeState(base);
    const spots: number[] = [];
    s.doc.descendants((node, pos) => { if (node.isTextblock) for (let i = 0; i <= node.content.size; i++) spots.push(pos + 1 + i); });
    const [from, to] = [spots[random(spots.length)], spots[random(spots.length)]].sort((a, b) => a - b);
    if (from === to) continue;
    const plain = EditorState.create({ doc: s.doc });
    const expected = plain.apply(plain.tr.delete(from, to)).doc.textBetween(0, plain.apply(plain.tr.delete(from, to)).doc.content.size, '|');
    const next = s.apply(s.tr.delete(from, to));
    next.doc.check();
    if (!kinds(next).length) continue;
    assert.ok(reject(next).doc.eq(s.doc), `reject ${from}-${to}: ${reject(next).doc} vs ${s.doc}`);
    assert.equal(visible(accept(next)).replaceAll('|', ''), expected.replaceAll('|', ''), `accept ${from}-${to}`);
  }
});

test('clearing selected cells rejects to the original and accepts to empty cells', () => {
  const s = makeState(doc({ type: 'table', content: [row('a1', 'a2'), row('b1', 'b2')] }));
  const selected = s.apply(s.tr.setSelection(CellSelection.create(s.doc, find(s, 'a1') - 2, find(s, 'a2') - 2)));
  const next = exec(selected, deleteCellSelection);
  assert.deepEqual(kinds(next), ['deletion:a1', 'deletion:a2']);
  assert.ok(reject(next).doc.eq(s.doc), String(reject(next).doc));
  const accepted = accept(next).doc.child(0);
  assert.deepEqual([accepted.childCount, accepted.child(0).childCount, accepted.child(0).child(0).childCount], [2, 2, 1]);
  assert.equal(accepted.textContent, 'b1b2');
});

test('replacing the whole document with a rule keeps the rule', () => {
  const s = makeState(doc(p(t('abcd'))));
  const next = s.apply(s.tr.replaceWith(0, s.doc.content.size, schema.nodes.horizontalRule.create()));
  assert.ok(String(next.doc).includes('horizontalRule'));
  assert.deepEqual(kinds(next), ['deletion:abcd']);
});

test('find and replace skips text that is already tracked as deleted', () => {
  const deleted = { type: 'deletion', attrs: { author: 'A', date: 1 } };
  const s = makeState(doc(p(t('foo', [deleted]), t('bar foo'))));
  const { results } = findMatches(s.doc, 'foo', { matchCase: false, wholeWord: false, regex: false });
  assert.deepEqual(results, [{ from: 8, to: 11 }]);
});
