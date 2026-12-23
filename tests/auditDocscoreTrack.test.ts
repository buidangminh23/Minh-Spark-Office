import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Extension, getSchema } from '@tiptap/core';
import StarterKit from '@tiptap/starter-kit';
import { EditorState, Plugin, TextSelection, type Transaction } from '@tiptap/pm/state';
import { DeletionMark, FormatChangeMark, InsertionMark, TrackChanges, collectChanges } from '../src/editors/doc/trackChanges';

const schema = getSchema([StarterKit, InsertionMark, DeletionMark, FormatChangeMark]);

const makeState = (json: unknown, author = 'A', extra: Plugin[] = []) => {
  const context = { storage: { enabled: true }, options: { author } };
  const plugins = (TrackChanges.config.addProseMirrorPlugins as () => Plugin[]).call(context);
  return EditorState.create({ doc: schema.nodeFromJSON(json), plugins: [...extra, ...plugins] });
};
const p = (...parts: unknown[]) => ({ type: 'paragraph', content: parts });
const t = (text: string, marks?: unknown[]) => ({ type: 'text', text, ...(marks ? { marks } : {}) });
const doc = (...blocks: unknown[]) => ({ type: 'doc', content: blocks });
const visible = (state: EditorState) => state.doc.textBetween(0, state.doc.content.size, '|', '');
const kinds = (state: EditorState) => collectChanges(state.doc).map((c) => `${c.kind}:${c.author}:${c.text}`);

test('deleting across paragraphs is recorded as a deletion and can be rejected', () => {
  const state = makeState(doc(p(t('abcd')), p(t('efgh'))));
  const next = state.apply(state.tr.delete(3, 9));
  assert.equal(visible(next), 'abcd|efgh');
  assert.deepEqual(kinds(next), ['deletion:A:cd', 'deletion:A:ef']);
});

test('deleting a tracked insertion of another author is recorded as a deletion', () => {
  const mark = { type: 'insertion', attrs: { author: 'B', date: 1 } };
  const state = makeState(doc(p(t('ab'), t('XY', [mark]), t('cd'))));
  const next = state.apply(state.tr.delete(3, 5));
  assert.equal(visible(next), 'abXYcd');
  assert.deepEqual(kinds(next), ['deletion:A:XY']);
});

test('deleting own insertion removes it for real', () => {
  const mark = { type: 'insertion', attrs: { author: 'A', date: 1 } };
  const state = makeState(doc(p(t('ab'), t('XY', [mark]), t('cd'))));
  const next = state.apply(state.tr.delete(3, 5));
  assert.equal(visible(next), 'abcd');
  assert.deepEqual(kinds(next), []);
});

test('an extra appended transaction does not stop tracking', () => {
  const noise = new Plugin({
    appendTransaction(trs, _old, newState) {
      if (trs.some((tr) => tr.getMeta('noise'))) return null;
      return newState.tr.setMeta('noise', true).setSelection(TextSelection.create(newState.doc, 1));
    },
  });
  const state = makeState(doc(p(t('abcd'))), 'A', [noise]);
  const next = state.apply(state.tr.insertText('Z', 3, 3));
  assert.deepEqual(kinds(next), ['insertion:A:Z']);
});

test('an appended transaction that edits the document still tracks the original edit', () => {
  const adder = new Plugin({
    appendTransaction(trs, _old, newState) {
      if (newState.doc.textContent.startsWith('!')) return null;
      return newState.tr.setMeta('adder', true).setMeta('trackChangesSkip', true).insertText('!', 1, 1);
    },
  });
  const state = makeState(doc(p(t('abcd'))), 'A', [adder]);
  const next = state.apply(state.tr.insertText('Z', 3, 3));
  assert.equal(visible(next), '!abZcd');
  assert.deepEqual(kinds(next), ['insertion:A:Z']);
});

const resolve = (state: EditorState, name: 'acceptAllChanges' | 'rejectAllChanges') => {
  const commands = (TrackChanges.config.addCommands as () => Record<string, () => (props: unknown) => boolean>).call({ storage: { enabled: true } });
  let result = state;
  commands[name]()({ state, tr: state.tr, dispatch: (tr: Transaction) => { result = state.apply(tr); } });
  return result;
};

test('a cross-paragraph deletion can be rejected back to the original and accepted', () => {
  const state = makeState(doc(p(t('abcd')), p(t('efgh'))));
  const next = state.apply(state.tr.delete(3, 9));
  const rejected = resolve(next, 'rejectAllChanges');
  assert.equal(visible(rejected), 'abcd|efgh');
  assert.deepEqual(kinds(rejected), []);
  const accepted = resolve(next, 'acceptAllChanges');
  assert.equal(visible(accepted), 'abgh');
});

test('typing over a multi-paragraph selection records both the deletion and the insertion', () => {
  const state = makeState(doc(p(t('abcd')), p(t('efgh'))));
  const next = state.apply(state.tr.insertText('Z', 3, 9));
  assert.deepEqual(kinds(next).sort(), ['deletion:A:cd', 'deletion:A:ef', 'insertion:A:Z']);
  assert.equal(resolve(next, 'rejectAllChanges').doc.textBetween(0, resolve(next, 'rejectAllChanges').doc.content.size, '|', ''), 'abcd|efgh');
});
