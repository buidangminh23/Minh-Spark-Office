import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Editor } from '@tiptap/core';
import StarterKit from '@tiptap/starter-kit';
import { TableKit } from '@tiptap/extension-table';
import { undo, undoDepth, history } from '@tiptap/pm/history';
import { EditorState, TextSelection, type Plugin, type Transaction } from '@tiptap/pm/state';
import { CellSelection } from '@tiptap/pm/tables';
import { getSchema } from '@tiptap/core';
import { DeletionMark, FormatChangeMark, InsertionMark, TrackChanges, collectChanges } from '../src/editors/doc/trackChanges';
import { clearFormattingMarks } from '../src/editors/doc/ui/clearFormat';
import { rememberTouched } from '../src/editors/doc/ui/dialogDiff';
import { safeFontName } from '../src/editors/doc/docStyles';
import { parseBibtex } from '../src/editors/doc/refsImport';

const schema = getSchema([StarterKit, TableKit, InsertionMark, DeletionMark, FormatChangeMark]);
const p = (text = '') => ({ type: 'paragraph', content: text ? [{ type: 'text', text }] : [] });
const list = (...items: string[]) => ({ type: 'bulletList', content: items.map((text) => ({ type: 'listItem', content: [p(text)] })) });
const makeState = (...content: unknown[]) => EditorState.create({
  doc: schema.nodeFromJSON({ type: 'doc', content }),
  plugins: [history(), ...(TrackChanges.config.addProseMirrorPlugins as () => Plugin[]).call({ storage: { enabled: true }, options: { author: 'A' } })],
});
const resolve = (state: EditorState, name: 'acceptAllChanges' | 'rejectAllChanges') => {
  const commands = (TrackChanges.config.addCommands as () => Record<string, () => (props: unknown) => boolean>).call({ storage: {} });
  let result = state;
  commands[name]()({ state, tr: state.tr, dispatch: (tr: Transaction) => { result = state.apply(tr); } });
  result.doc.check();
  return result;
};
const undoAll = (state: EditorState) => {
  let result = state;
  while (undoDepth(result)) undo(result, (tr) => { result = result.apply(tr); });
  return result;
};
const visible = (state: EditorState) => state.doc.textBetween(0, state.doc.content.size, '|');
const kinds = (state: EditorState) => collectChanges(state.doc).map((change) => `${change.kind}:${change.text}`);

test('Enter over a selected paragraph while tracking keeps the text as a deletion and the caret on the new line', () => {
  const state = makeState(p('abcd'));
  const tr = state.tr.setSelection(TextSelection.create(state.doc, 1, 5)).deleteSelection();
  const next = state.apply(tr.split(tr.selection.from));
  assert.deepEqual(kinds(next), ['deletion:abcd']);
  assert.equal(next.doc.childCount, 2);
  assert.equal(next.selection.$from.index(0), 1);
  assert.equal(visible(resolve(next, 'rejectAllChanges')).replaceAll('|', ''), 'abcd');
  assert.ok(undoAll(next).doc.eq(state.doc));
});

test('deleting from a paragraph start into the next paragraph does not split the second one', () => {
  const state = makeState(p('efgh'), p('xyzt'));
  const next = state.apply(state.tr.setSelection(TextSelection.create(state.doc, 1, 8)).deleteSelection());
  assert.deepEqual(kinds(next), ['deletion:efgh', 'deletion:x']);
  assert.equal(visible(next), 'efgh|xyzt');
  assert.ok(resolve(next, 'rejectAllChanges').doc.eq(state.doc));
  assert.equal(visible(resolve(next, 'acceptAllChanges')), 'yzt');
  assert.ok(undoAll(next).doc.eq(state.doc));
});

test('deleting from a paragraph into a list item is tracked', () => {
  const state = makeState(p('abcd'), p('uv'), list('xyzt', 'last'));
  const from = 3;
  let to = 0;
  state.doc.descendants((node, pos) => { if (node.text === 'xyzt') to = pos + 1; });
  const next = state.apply(state.tr.setSelection(TextSelection.create(state.doc, from, to)).deleteSelection());
  assert.deepEqual(kinds(next), ['deletion:cd', 'deletion:uv', 'deletion:x']);
  assert.ok(resolve(next, 'rejectAllChanges').doc.eq(state.doc), String(resolve(next, 'rejectAllChanges').doc));
  assert.equal(visible(resolve(next, 'acceptAllChanges')).replaceAll('|', ''), 'abyztlast');
  assert.ok(undoAll(next).doc.eq(state.doc));
});

test('random edits across paragraphs and lists never lose original text on reject', () => {
  let seed = 11;
  const random = (max: number) => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return (seed >> 8) % max; };
  const text = (state: EditorState) => state.doc.textBetween(0, state.doc.content.size);
  for (let round = 0; round < 1500; round += 1) {
    const start = makeState(p('abcd'), list('mid', 'efgh'), p('uv'), p('xyzt'));
    let state = start;
    for (let step = 0; step < 3; step += 1) {
      const ends = [1 + random(state.doc.content.size - 1), 1 + random(state.doc.content.size - 1)].sort((a, b) => a - b);
      const { from, to } = TextSelection.between(state.doc.resolve(ends[0]), state.doc.resolve(ends[1]));
      const tr = state.tr.setSelection(TextSelection.create(state.doc, from, to));
      const kind = random(3);
      if (kind === 0) tr.insertText('N', from, to);
      else tr.deleteSelection();
      if (kind === 2 && tr.selection.$from.parent.isTextblock) tr.split(tr.selection.from);
      state = state.apply(tr);
      state.doc.check();
    }
    assert.equal(text(resolve(state, 'rejectAllChanges')), text(start), `round ${round}: ${state.doc}`);
    assert.ok(undoAll(state).doc.eq(start.doc), `undo ${round}`);
  }
});

test('clearing formatting covers every selected table cell', () => {
  const cell = (value: string) => ({ type: 'tableCell', content: [{ type: 'paragraph', content: [{ type: 'text', text: value, marks: [{ type: 'bold' }] }] }] });
  const editor = new Editor({ element: null, extensions: [StarterKit, TableKit], content: { type: 'doc', content: [{ type: 'table', content: [{ type: 'tableRow', content: [cell('a'), cell('b'), cell('c')] }] }] } } as never);
  const cells: number[] = [];
  editor.state.doc.descendants((node, pos) => { if (node.type.name === 'tableCell') cells.push(pos); });
  const tr = editor.state.tr.setSelection(CellSelection.create(editor.state.doc, cells[0], cells[2]) as never);
  clearFormattingMarks(tr);
  assert.equal(String(tr.doc).includes('bold'), false);
  editor.destroy();
});

test('a dialog field changed and changed back still counts as chosen', () => {
  const start = { bold: true, size: 12 };
  const touched = new Set<keyof typeof start>();
  rememberTouched(touched, start, { bold: false, size: 12 });
  assert.deepEqual([...rememberTouched(touched, start, start)], ['bold']);
});

test('font names keep harmless punctuation and still cannot leave the CSS string', () => {
  assert.equal(safeFontName('Rounded M+ 1c'), 'Rounded M+ 1c');
  assert.equal(safeFontName('@MS Gothic'), '@MS Gothic');
  assert.equal(/["\\<>{};\n]/.test(safeFontName('x"}</style>\n<script>\\')), false);
});

test('a tilde inside an imported BibTeX address is kept', () => {
  const [source] = parseBibtex('@misc{a, title={A~B}, url={https://example.com/x~y\\_z.pdf}}');
  assert.equal(source.url, 'https://example.com/x~y_z.pdf');
  assert.equal(source.title, 'A B');
});
