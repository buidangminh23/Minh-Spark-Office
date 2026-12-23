import assert from 'node:assert/strict';
import { test } from 'node:test';
import { getSchema } from '@tiptap/core';
import StarterKit from '@tiptap/starter-kit';
import { TableKit } from '@tiptap/extension-table';
import { deleteSelection, joinBackward, joinForward, splitBlock } from '@tiptap/pm/commands';
import { history, redo, undo } from '@tiptap/pm/history';
import { splitListItem } from '@tiptap/pm/schema-list';
import { AllSelection, EditorState, TextSelection, type Command, type Plugin, type Transaction } from '@tiptap/pm/state';
import { DeletionMark, FormatChangeMark, InsertionMark, TrackChanges, changeSelection, collectChanges } from '../src/editors/doc/trackChanges';

const schema = getSchema([StarterKit, TableKit, InsertionMark, DeletionMark, FormatChangeMark, TrackChanges]);
const p = (...parts: unknown[]) => ({ type: 'paragraph', content: parts });
const t = (text: string, marks?: unknown[]) => ({ type: 'text', text, ...(marks ? { marks } : {}) });
const doc = (...blocks: unknown[]) => ({ type: 'doc', content: blocks });
const stamp = (author: string) => JSON.stringify({ author, date: 1 });

const makeState = (json: unknown, enabled = true) => {
  const storage = { enabled };
  const plugins = (TrackChanges.config.addProseMirrorPlugins as () => Plugin[]).call({ storage, options: { author: 'A' } });
  return { state: EditorState.create({ doc: schema.nodeFromJSON(json), plugins: [history({ newGroupDelay: -1 }), ...plugins] }), storage };
};
const start = (json: unknown) => makeState(json).state;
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
const at = (state: EditorState, from: number, to = from) => state.apply(state.tr.setSelection(TextSelection.create(state.doc, from, to)));
const type = (state: EditorState, text: string) => state.apply(state.tr.insertText(text));
const accept = (state: EditorState) => run(state, 'acceptAllChanges');
const reject = (state: EditorState) => run(state, 'rejectAllChanges');

test('Enter is tracked as an inserted paragraph mark', () => {
  const s = start(doc(p(t('abcd'))));
  const next = exec(at(s, 3), splitBlock);
  assert.equal(visible(next), 'ab|cd');
  assert.deepEqual(kinds(next), ['insertion:¶']);
  assert.ok(reject(next).doc.eq(s.doc));
  assert.equal(visible(accept(next)), 'ab|cd');
  assert.deepEqual(kinds(accept(next)), []);
});

test('Enter, typing and Enter again reject to the original paragraph', () => {
  const s = start(doc(p(t('abcd')), p(t('end'))));
  const next = exec(type(exec(at(s, 5), splitBlock), 'new'), splitBlock);
  assert.equal(visible(next), 'abcd|new||end');
  assert.deepEqual(kinds(next), ['insertion:¶', 'insertion:new¶']);
  assert.ok(reject(next).doc.eq(s.doc), String(reject(next).doc));
  assert.equal(visible(accept(next)), 'abcd|new||end');
});

test('Backspace at the start of a paragraph keeps both paragraphs until accepted', () => {
  const s = start(doc(p(t('abcd')), p(t('efgh'))));
  const next = exec(at(s, 7), joinBackward);
  assert.equal(visible(next), 'abcd|efgh');
  assert.deepEqual(kinds(next), ['deletion:¶']);
  assert.equal(next.selection.from, 5);
  assert.equal(visible(accept(next)), 'abcdefgh');
  assert.ok(reject(next).doc.eq(s.doc));
});

test('Delete at the end of a paragraph keeps both paragraphs until accepted', () => {
  const s = start(doc(p(t('abcd')), { type: 'heading', attrs: { level: 2 }, content: [t('efgh')] }));
  const next = exec(at(s, 5), joinForward);
  assert.equal(visible(next), 'abcd|efgh');
  assert.equal(next.doc.child(1).type.name, 'heading');
  assert.equal(next.selection.from, 7);
  assert.equal(visible(accept(next)), 'abcdefgh');
  assert.ok(reject(next).doc.eq(s.doc));
});

test('Backspace after own Enter really removes the paragraph break', () => {
  const s = start(doc(p(t('abcd')), p(t('x'))));
  for (const spot of [1, 3, 5]) {
    const next = exec(exec(at(s, spot), splitBlock), joinBackward);
    assert.ok(next.doc.eq(s.doc), `${spot}: ${next.doc}`);
    assert.deepEqual(kinds(next), []);
  }
});

test('a tracked join stays tracked when it is repeated', () => {
  const s = start(doc(p(t('ab')), p(t('cd'))));
  const once = exec(at(s, 5), joinBackward);
  const twice = exec(at(once, 5), joinBackward);
  assert.ok(twice.doc.eq(once.doc));
});

test('removing an empty paragraph is tracked and can be rejected', () => {
  const s = start(doc(p(t('ab')), p(), p(t('cd'))));
  const back = exec(at(s, 5), joinBackward);
  assert.equal(visible(back), 'ab||cd');
  assert.ok(reject(back).doc.eq(s.doc));
  assert.equal(visible(accept(back)), 'ab|cd');
  const lead = exec(at(s, 7), joinBackward);
  assert.equal(visible(lead), 'ab||cd');
  assert.ok(reject(lead).doc.eq(s.doc));
  assert.equal(visible(accept(lead)), 'ab|cd');
});

test('one break is accepted or rejected without touching the others', () => {
  const s = start(doc(p(t('abcdef'))));
  const next = exec(at(exec(at(s, 3), splitBlock), 7), splitBlock);
  assert.equal(visible(next), 'ab|cd|ef');
  const [first, second] = collectChanges(next.doc);
  const one = run(next, 'rejectChange', { from: first.from, to: first.to });
  assert.equal(visible(one), 'abcd|ef');
  assert.deepEqual(kinds(one), ['insertion:¶']);
  const other = run(next, 'rejectChange', { from: second.from, to: second.to });
  assert.equal(visible(other), 'ab|cdef');
  assert.deepEqual(kinds(other), ['insertion:¶']);
  assert.ok(reject(one).doc.eq(s.doc));
  assert.ok(reject(other).doc.eq(s.doc));
  const kept = run(next, 'acceptChange', { from: first.from, to: first.to });
  assert.equal(visible(reject(kept)), 'ab|cdef');
});

test('undo and redo restore tracked paragraph breaks', () => {
  const s = start(doc(p(t('abcd')), p(t('efgh'))));
  for (const next of [exec(at(s, 3), splitBlock), exec(at(s, 7), joinBackward)]) {
    const undone = exec(next, undo);
    assert.ok(undone.doc.eq(s.doc));
    assert.ok(exec(undone, redo).doc.eq(next.doc));
    const resolved = reject(next);
    assert.ok(exec(resolved, undo).doc.eq(next.doc));
    assert.ok(exec(accept(next), undo).doc.eq(next.doc));
  }
});

test('Enter over a selection across paragraphs tracks the deletion and the new break', () => {
  const s = start(doc(p(t('abcd')), p(t('efgh'))));
  const next = exec(at(s, 3, 9), splitBlock);
  assert.ok(reject(next).doc.eq(s.doc), String(reject(next).doc));
  assert.equal(visible(accept(next)), 'ab|gh');
});

test('deleting across paragraphs marks every paragraph break between them', () => {
  const s = start(doc(p(t('abcd')), p(), p(t('efgh'))));
  const next = exec(at(s, 3, 11), deleteSelection);
  assert.deepEqual(kinds(next), ['deletion:cd¶', 'deletion:¶', 'deletion:ef']);
  assert.equal(visible(accept(next)), 'abgh');
  assert.ok(reject(next).doc.eq(s.doc));
});

test('selecting only paragraph breaks and deleting them is tracked', () => {
  const s = start(doc(p(t('ab')), p(), p(), p(t('cd'))));
  const next = exec(at(s, 3, 9), deleteSelection);
  assert.equal(visible(next), 'ab|||cd');
  assert.equal(visible(accept(next)), 'abcd');
  assert.ok(reject(next).doc.eq(s.doc));
});

test('Ctrl+A then Delete in a tracked document rejects to the original', () => {
  const s = start(doc(p(t('ab')), p(), p(t('cd'))));
  const all = s.apply(s.tr.setSelection(new AllSelection(s.doc)));
  const next = exec(all, deleteSelection);
  assert.ok(reject(next).doc.eq(s.doc), String(reject(next).doc));
  assert.equal(visible(accept(next)), '');
  assert.equal(accept(next).doc.childCount, 1);
});

test('a new list item is tracked as an inserted paragraph', () => {
  const list = { type: 'bulletList', content: [{ type: 'listItem', content: [p(t('one'))] }, { type: 'listItem', content: [p(t('two'))] }] };
  const s = start(doc(list));
  const next = type(exec(at(s, 6), splitListItem(schema.nodes.listItem)), 'mid');
  assert.equal(next.doc.child(0).childCount, 3);
  assert.deepEqual(kinds(next), ['insertion:¶', 'insertion:mid']);
  assert.ok(reject(next).doc.eq(s.doc), String(reject(next).doc));
});

test('a break inserted by someone else becomes a deletion, own breaks disappear', () => {
  const other = { ...p(t('ab')), attrs: { insertedBreak: stamp('B') } };
  const s = start(doc(other, p(t('cd'))));
  const next = exec(at(s, 5), joinBackward);
  assert.deepEqual(collectChanges(next.doc).map((c) => `${c.kind}:${c.author}`), ['deletion:A']);
  assert.equal(visible(accept(next)), 'abcd');
});

test('splitting and joining without tracking keeps the marks on the right paragraph', () => {
  const s = makeState(doc({ ...p(t('abcd')), attrs: { insertedBreak: stamp('B') } }, p(t('ef'))), false).state;
  const split = exec(at(s, 3), splitBlock);
  assert.deepEqual([0, 1, 2].map((i) => split.doc.child(i).attrs.insertedBreak), [null, stamp('B'), null]);
  const joined = exec(at(s, 7), joinBackward);
  assert.equal(joined.doc.childCount, 1);
  assert.equal(joined.doc.child(0).attrs.insertedBreak, null);
  assert.equal(exec(split, undo).doc.child(0).attrs.insertedBreak, stamp('B'));
});

test('changing a paragraph into a heading keeps its tracked break', () => {
  const s = exec(at(start(doc(p(t('abcd')))), 3), splitBlock);
  const next = s.apply(s.tr.setBlockType(1, 1, schema.nodes.heading, { level: 1 }));
  assert.deepEqual(kinds(next), ['insertion:¶']);
});

test('random edits, joins and replacements in a flat document always reject to the original', () => {
  let seed = 5;
  const random = (max: number) => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return (seed >> 8) % max; };
  const base = doc(p(t('abcd')), p(t('efg')), p(), p(), { type: 'heading', attrs: { level: 1 }, content: [t('tit')] }, p(), p(t('qrst')));
  const act = (state: EditorState, kind: number, from: number, to: number) => {
    if (kind === 0) return exec(at(state, from, to), deleteSelection);
    if (kind === 1) return exec(at(state, from), splitBlock);
    if (kind === 2) return exec(at(state, state.doc.resolve(from).start()), joinBackward);
    if (kind === 3) return exec(at(state, state.doc.resolve(from).end()), joinForward);
    return type(at(state, from, to), 'Y');
  };
  for (let round = 0; round < 1500; round++) {
    let next = start(base);
    const count = 1 + (round % 4);
    const log: string[] = [];
    for (let edit = 0; edit < count; edit++) {
      const spots: number[] = [];
      next.doc.descendants((node, pos) => { if (node.isTextblock) for (let i = 0; i <= node.content.size; i++) spots.push(pos + 1 + i); });
      const [from, to] = [spots[random(spots.length)], spots[random(spots.length)]].sort((a, b) => a - b);
      const kind = random(5);
      log.push(`${kind}:${from}-${to}`);
      next = act(next, kind, from, to);
      if (count === 1) assert.equal(visible(accept(next)), visible(act(makeState(base, false).state, kind, from, to)), log.join());
    }
    assert.ok(reject(next).doc.eq(schema.nodeFromJSON(base)), `${log.join()} ${next.doc}`);
    let one = next;
    for (let changes = collectChanges(one.doc); changes.length; changes = collectChanges(one.doc)) {
      const { from, to } = changes[random(changes.length)];
      one = run(one, 'rejectChange', { from, to });
    }
    assert.ok(one.doc.eq(schema.nodeFromJSON(base)), `one by one ${log.join()} ${next.doc}`);
  }
});

test('a tracked break is selected with a valid text selection', () => {
  const next = exec(at(start(doc(p(t('abcd')))), 3), splitBlock);
  assert.deepEqual(changeSelection(next.doc, collectChanges(next.doc)[0]), { from: 3, to: 5 });
});

test('random edits over tracked breaks always reject to the original and accept to a plain edit', () => {
  let seed = 11;
  const random = (max: number) => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return (seed >> 8) % max; };
  const base = doc(p(t('abcd')), { type: 'bulletList', content: [{ type: 'listItem', content: [p(t('efg'))] }, { type: 'listItem', content: [p(t('hij'))] }] }, p(), { type: 'blockquote', content: [p(t('klm')), p(t('nop'))] }, p(), p(t('qrst')));
  for (let round = 0; round < 1200; round++) {
    const s = start(base);
    const spots = (state: EditorState) => {
      const list: number[] = [];
      state.doc.descendants((node, pos) => { if (node.isTextblock) for (let i = 0; i <= node.content.size; i++) list.push(pos + 1 + i); });
      return list;
    };
    let next = s;
    const log: string[] = [];
    for (let edit = 0; edit < 1 + (round % 3); edit++) {
      const list = spots(next);
      const [from, to] = [list[random(list.length)], list[random(list.length)]].sort((a, b) => a - b);
      const kind = random(3);
      log.push(`${['delete', 'enter', 'type'][kind]} ${from}-${to}`);
      if (kind === 0) next = exec(at(next, from, to), deleteSelection);
      else if (kind === 1) next = exec(at(next, from), splitBlock);
      else next = type(at(next, from), 'Z');
      next.doc.check();
    }
    const back = reject(next);
    assert.ok(back.doc.eq(s.doc), `${log.join(', ')}\n${next.doc}\n${back.doc}\n${s.doc}`);
    assert.deepEqual(kinds(accept(next)), [], log.join(', '));
  }
});
