import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Editor } from '@tiptap/core';
import StarterKit from '@tiptap/starter-kit';
import { TableKit } from '@tiptap/extension-table';
import { TextSelection } from '@tiptap/pm/state';
import { applyDocStyle } from '../src/editors/doc/docStyles';
import { ListStyles } from '../src/editors/doc/extensionsExtra';
import { ParagraphFormat } from '../src/editors/doc/extensions';
import { sortTable } from '../src/editors/doc/actionsExtra';
import { expandReplacement, findMatches } from '../src/editors/doc/search';
import { continueTyping, stepsFromTransaction } from '../src/editors/doc/viewMacros';
import { shortcutKey } from '../src/editors/doc/viewShortcuts';
import { convertWordLists } from '../src/editors/doc/wordPaste';
import { columnPageCount, fillerColumns } from '../src/editors/doc/columnPaper';
import { clampTyped, parseWithin } from '../src/editors/doc/ui/numberRange';
import { displayImageSrc, isUnreachableImage, safeImageSrc } from '../src/editors/doc/safeUrl';
import type { DocCtx } from '../src/editors/doc/DocContext';

const p = (text = '') => ({ type: 'paragraph', content: text ? [{ type: 'text', text }] : [] });
const make = (...content: unknown[]) => new Editor({ element: null, extensions: [StarterKit, TableKit, ParagraphFormat, ListStyles], content: { type: 'doc', content } } as never);
const select = (editor: Editor, from: number, to = from) => editor.view.dispatch(editor.state.tr.setSelection(TextSelection.create(editor.state.doc, from, to)));
const types = (editor: Editor) => editor.state.doc.content.content.map((node) => node.type.name);
const OPTIONS = { matchCase: false, wholeWord: false, regex: false };

test('choosing Normal or a heading inside a quote leaves the quote', () => {
  for (const [style, type] of [['normal', 'paragraph'], ['h2', 'heading']] as const) {
    const editor = make({ type: 'blockquote', content: [p('quoted')] }, p('after'));
    select(editor, 4);
    applyDocStyle(editor, style);
    assert.deepEqual(types(editor).slice(0, 2), [type, 'paragraph']);
    editor.destroy();
  }
});

test('bullets toggle off after select all even with a trailing empty paragraph', () => {
  const editor = make(p('one'), p('two'), p());
  select(editor, 1, editor.state.doc.content.size - 1);
  editor.commands.toggleBulletList();
  assert.equal(editor.state.doc.firstChild?.type.name, 'bulletList');
  assert.equal(editor.state.doc.firstChild?.childCount, 2);
  select(editor, 3, editor.state.doc.content.size - 1);
  editor.commands.toggleBulletList();
  assert.equal(types(editor).includes('bulletList'), false);
  editor.destroy();
});

test('sorting a table leaves the caret inside the table', async () => {
  const row = (text: string) => ({ type: 'tableRow', content: [{ type: 'tableCell', content: [p(text)] }] });
  const editor = make({ type: 'table', content: ['b', 'c', 'a'].map(row) }, p('after'));
  select(editor, 4);
  const ctx = { editor, ui: { toast: () => undefined, ask: async () => ({ order: 'desc' }) } } as unknown as DocCtx;
  await sortTable(ctx);
  const { $from } = editor.state.selection;
  assert.equal($from.node(1).type.name, 'table');
  assert.deepEqual(editor.state.doc.firstChild!.content.content.map((item) => item.textContent), ['c', 'b', 'a']);
  editor.destroy();
});

test('regex replacement expands groups, and decomposed Vietnamese text is found', () => {
  const editor = make(p('12-345'), p('Hà Nội'.normalize('NFD')));
  const [range] = findMatches(editor.state.doc, '(?<a>\\d+)-(\\d+)', { ...OPTIONS, regex: true }).results;
  assert.equal(expandReplacement('$2-$1 $<a> $$ $&', range), '345-12 12 $ 12-345');
  const found = findMatches(editor.state.doc, 'hà nội', OPTIONS).results;
  assert.equal(found.length, 1);
  assert.equal(editor.state.doc.textBetween(found[0].from, found[0].to).normalize('NFC'), 'Hà Nội');
  editor.destroy();
});

test('macro steps keep text typed over a selection and skip text the correction kept', () => {
  const editor = make(p('one two'));
  const replace = editor.state.tr.insertText('one!', 1, 4);
  assert.deepEqual(stepsFromTransaction(replace, { from: 1, to: 4 }), [{ t: 'text', text: 'one!' }]);
  assert.deepEqual(stepsFromTransaction(editor.state.tr.insertText('one!', 1, 4), { from: 4, to: 4 }), [{ t: 'text', text: '!' }]);
  editor.destroy();
});

test('repeating typed text keeps letters changed by automatic correction', () => {
  assert.deepEqual(continueTyping([{ t: 'text', text: 'a' }], [{ t: 'delete', count: 1 }, { t: 'text', text: 'A' }]), [{ t: 'text', text: 'A' }]);
  assert.deepEqual(continueTyping([{ t: 'text', text: 'A' }], [{ t: 'text', text: 'b' }]), [{ t: 'text', text: 'Ab' }]);
  assert.deepEqual(continueTyping([{ t: 'text', text: 'a' }], [{ t: 'delete', count: 3 }]), [{ t: 'delete', count: 3 }]);
  assert.deepEqual(continueTyping([{ t: 'split' }], [{ t: 'text', text: 'a' }]), [{ t: 'text', text: 'a' }]);
});

test('Alt shortcuts use the physical letter when Option types a symbol', () => {
  assert.equal(shortcutKey({ key: 'ƒ', altKey: true, code: 'KeyF' }), 'f');
  assert.equal(shortcutKey({ key: 'F', altKey: true, code: 'KeyF' }), 'f');
  assert.equal(shortcutKey({ key: 'đ', altKey: false, code: 'KeyD' }), 'đ');
});

test('lists pasted from Word become real lists', () => {
  const item = (level: number, marker: string, text: string) => `<p class=MsoListParagraph style='margin-left:36pt;text-indent:-18pt;mso-list:l0 level${level} lfo1'><![if !supportLists]><span style='mso-list:Ignore'>${marker}<span>&nbsp;&nbsp;</span></span><![endif]>${text}</p>`;
  const html = convertWordLists(`<p>x</p>${item(1, '1.', 'A')}${item(2, 'b)', 'B')}${item(1, '2.', 'C')}<p>y</p>${item(1, '·', 'D')}`);
  assert.equal(html.replace(/<p[^>]*>/g, '<p>'), '<p>x</p><ol><li><p>A</p><ol data-list-style="lower-alpha"><li><p>B</p></li></ol></li><li><p>C</p></li></ol><p>y</p><ul><li><p>D</p></li></ul>');
  assert.equal(convertWordLists('<p>plain</p>'), '<p>plain</p>');
});

test('page breaks in a column document move to the next page', () => {
  assert.equal(fillerColumns(0, 2, 1, 'page'), 1);
  assert.equal(fillerColumns(1, 2, 1, 'page'), 0);
  assert.equal(fillerColumns(0, 2, 1, 'even'), 1);
  assert.equal(fillerColumns(0, 2, 1, 'odd'), 3);
  assert.equal(columnPageCount(600, 600, 32), 1);
  assert.equal(columnPageCount(600 * 3 + 64, 600, 32), 3);
});

test('number boxes accept partial typing and clamp on leaving', () => {
  assert.equal(parseWithin('', 1, 10), null);
  assert.equal(parseWithin('5', 1, 10), 5);
  assert.equal(parseWithin('50', 1, 10), null);
  assert.equal(clampTyped('50', 1, 10, 3), 10);
  assert.equal(clampTyped('', 1, 10, 3), 3);
});

test('unreachable relative images become a labelled placeholder', () => {
  for (const src of ['w_files/image001.png', '../a.png', '/img/a.png']) assert.equal(isUnreachableImage(src), true, src);
  const shown = displayImageSrc('w_files/image001.png', '"A" <b>', '200', '120') ?? '';
  assert.match(shown, /^data:image\/svg\+xml/);
  assert.equal(safeImageSrc(shown), shown);
  assert.match(decodeURIComponent(shown), /width="200" height="120".*&quot;A&quot; &lt;b&gt;/);
  assert.match(decodeURIComponent(displayImageSrc('w_files/image001.png') ?? ''), /image001\.png/);
  for (const src of ['https://example.com/a.png', 'data:image/png;base64,AAAA', '/templates/logo.png']) assert.equal(displayImageSrc(src), src);
  assert.equal(displayImageSrc('javascript:alert(1)'), null);
});
