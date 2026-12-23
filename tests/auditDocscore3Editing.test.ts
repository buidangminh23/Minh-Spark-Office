import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Editor } from '@tiptap/core';
import StarterKit from '@tiptap/starter-kit';
import TextAlign from '@tiptap/extension-text-align';
import { TableKit } from '@tiptap/extension-table';
import { TextSelection } from '@tiptap/pm/state';
import { sortTable, compareCells, insertTableFormula, parseCellNumber, tableContext, tableToText, textToTable, makeCopy } from '../src/editors/doc/actionsExtra';
import { titleWithoutExtension } from '../src/editors/doc/autoTitle';
import type { DocCtx } from '../src/editors/doc/DocContext';
import { mergeFormatting, pastePlainText } from '../src/editors/doc/docSettings';
import { flattenForExport } from '../src/editors/doc/docFlatten';
import { ParagraphFormat } from '../src/editors/doc/extensions';
import { plainTextHtml, tableJson } from '../src/editors/doc/insertActions';
import { exportBibtex, parseBibtex, parseRis } from '../src/editors/doc/refsImport';
import { readabilityReport, resolveShown } from '../src/editors/doc/reviewActions';
import { DeletionMark, FormatChangeMark, InsertionMark, TrackChanges } from '../src/editors/doc/trackChanges';
import { runSteps, stepsFromTransaction } from '../src/editors/doc/viewMacros';
import { isMacSystemShortcut, resetCharacterFormat, resetParagraphFormat } from '../src/editors/doc/viewShortcuts';

const t = (text: string, ...marks: string[]) => ({ type: 'text', text, ...(marks.length ? { marks: marks.map((type) => ({ type })) } : {}) });
const p = (...content: unknown[]) => ({ type: 'paragraph', content });
const cell = (content: unknown, attrs = {}) => ({ type: 'tableCell', attrs, content: Array.isArray(content) ? content : [p(...(content ? [t(String(content))] : []))] });
const head = (text: string) => ({ ...cell(text), type: 'tableHeader' });
const table = (...rows: unknown[][]) => ({ type: 'table', content: rows.map((content) => ({ type: 'tableRow', content })) });
const make = (...content: unknown[]) => new Editor({ element: null, extensions: [StarterKit, TableKit, TextAlign.configure({ types: ['paragraph', 'heading'] }), ParagraphFormat, InsertionMark, DeletionMark, FormatChangeMark, TrackChanges], content: { type: 'doc', content } } as never);
const find = (editor: Editor, text: string) => {
  let at = -1;
  editor.state.doc.descendants((node, pos) => { if (at < 0 && node.isText && node.text!.includes(text)) at = pos + node.text!.indexOf(text); });
  return at;
};
const select = (editor: Editor, from: number, to = from) => editor.view.dispatch(editor.state.tr.setSelection(TextSelection.create(editor.state.doc, from, to)));
const context = (editor: Editor, answer: Record<string, string> = {}) => {
  const toasts: string[] = [];
  const ctx = { editor, title: 'Báo cáo.docx', comments: [], page: {}, view: {}, ui: { toast: (text: string) => toasts.push(text), ask: async () => answer, showBusy() {} }, storage: { saveFile: async () => { throw new Error('Hết dung lượng'); } } } as unknown as DocCtx;
  return { ctx, toasts };
};
const text = (editor: Editor) => editor.state.doc.textBetween(0, editor.state.doc.content.size, '|', '/');
const rowsOf = (editor: Editor) => {
  const rows: string[] = [];
  editor.state.doc.descendants((node) => { if (node.type.name === 'tableRow') rows.push(node.textBetween(0, node.content.size, ',')); });
  return rows;
};

test('Ctrl+Space clears character formatting but keeps links and tracked changes', () => {
  const editor = make(p({ type: 'text', text: 'abc', marks: [{ type: 'bold' }, { type: 'link', attrs: { href: 'https://a.vn' } }, { type: 'insertion', attrs: { author: 'B', date: 1 } }] }));
  select(editor, 1, 4);
  resetCharacterFormat(editor);
  assert.deepEqual(editor.state.doc.firstChild!.firstChild!.marks.map((mark) => mark.type.name).sort(), ['insertion', 'link']);
});

test('Ctrl+Q resets every paragraph attribute and leaves the text marks alone', () => {
  const plain = make(p(t('abc', 'bold')));
  const editor = make({ type: 'paragraph', attrs: { lineHeight: 2, indent: 3, indentRight: 10, firstLine: 20, spaceBefore: 6, spaceAfter: 6, keepNext: true, pageBreakBefore: true, shading: '#ff0000', borderSides: 'box', borderStyle: 'dashed', borderColor: '#00ff00', borderWidth: 3, textAlign: 'center' }, content: [t('abc', 'bold')] });
  select(editor, 2);
  resetParagraphFormat(editor);
  assert.deepEqual(editor.getJSON(), plain.getJSON());
});

test('Cmd+Q and Cmd+M stay with macOS while Ctrl+Q and Ctrl+M reach the editor', () => {
  assert.equal(isMacSystemShortcut({ metaKey: true, ctrlKey: false, key: 'q' }), true);
  assert.equal(isMacSystemShortcut({ metaKey: false, ctrlKey: true, key: 'q' }), false);
});

test('macro text is typed literally and does not pass through the HTML parser', () => {
  const editor = make(p());
  runSteps(editor, [{ t: 'text', text: 'a < b <b>x</b> &amp;' }]);
  assert.equal(text(editor), 'a < b <b>x</b> &amp;');
});

test('typing over a selection is replayed without deleting the preceding text', () => {
  const editor = make(p(t('hello')));
  select(editor, 1, 4);
  const tr = editor.state.tr.insertText('X');
  assert.deepEqual(stepsFromTransaction(tr, { from: 1, to: 4 }), [{ t: 'text', text: 'X' }]);
  assert.deepEqual(stepsFromTransaction(editor.state.tr.delete(1, 4), { from: 1, to: 4 }), [{ t: 'delete', count: 3 }]);
});

test('cell numbers accept both Vietnamese and US grouping and currency suffixes', () => {
  const cases: [string, number | null][] = [['1.234,56', 1234.56], ['1,234.56', 1234.56], ['1,234,567', 1234567], ['1.500.000đ', 1500000], ['1.500.000 VND', 1500000], ['$12.5', 12.5], ['8%', 8], ['(1.000)', -1000], ['1.500', 1500], ['1,5', 1.5], ['abc', null], ['', null], ['12a', null]];
  for (const [input, expected] of cases) assert.equal(parseCellNumber(input), expected, input);
});

test('sorting compares numbers, dates and natural text', () => {
  assert.ok(compareCells('2', '10') < 0);
  assert.ok(compareCells('02/01/2026', '01/02/2026') < 0);
  assert.ok(compareCells('Mục 2', 'Mục 10') < 0);
  assert.ok(compareCells('An', 'Ánh') < 0);
});

test('sorting uses the visual column when an earlier cell is merged', async () => {
  const editor = make(table([head('h1'), head('h2'), head('h3')], [cell('b', { colspan: 2 }), cell('30')], [cell('c'), cell('5'), cell('10')], [cell('a'), cell('1'), cell('20')]));
  select(editor, find(editor, 'b'));
  select(editor, find(editor, '30'));
  assert.equal(tableContext(context(editor).ctx)!.column, 2);
  await sortTable(context(editor, { order: 'asc' }).ctx);
  assert.deepEqual(rowsOf(editor), ['h1,h2,h3', 'c,5,10', 'a,1,20', 'b,30']);
});

test('a table with vertically merged cells is refused instead of being corrupted', async () => {
  const editor = make(table([cell('h1'), cell('h2')], [cell('x', { rowspan: 2 }), cell('2')], [cell('1')]));
  const before = editor.getJSON();
  select(editor, find(editor, 'h1'));
  const { ctx, toasts } = context(editor, { order: 'asc' });
  await sortTable(ctx);
  assert.deepEqual(editor.getJSON(), before);
  assert.equal(toasts.length, 1);
});

test('a column sum below a merged cell adds the right column', async () => {
  const editor = make(table([cell('t', { colspan: 2 }), cell('1,000,000')], [cell('9'), cell('9'), cell('2.500')], [cell('Tổng', { colspan: 2 }), cell('x')]));
  select(editor, find(editor, 'x'));
  await insertTableFormula(context(editor, { fn: 'sum', dir: 'above' }).ctx);
  assert.ok(text(editor).includes('1.002.500'), text(editor));
});

test('table to text keeps formatting and separates cell paragraphs', () => {
  const editor = make(table([cell([p(t('a', 'bold')), p(t('b'))]), cell('c')]), p(t('end')));
  select(editor, find(editor, 'c'));
  tableToText(context(editor).ctx);
  assert.equal(text(editor), 'a/b\tc|end');
  assert.equal(editor.state.doc.firstChild!.firstChild!.marks[0].type.name, 'bold');
});

test('text to table keeps formatting and the unselected items of a list', () => {
  const editor = make({ type: 'bulletList', content: ['a,1', 'b,2', 'c,3'].map((value) => ({ type: 'listItem', content: [p(t(value, 'bold'))] })) });
  select(editor, find(editor, 'a,1'), find(editor, 'b,2') + 3);
  textToTable(context(editor).ctx);
  assert.deepEqual(rowsOf(editor), ['a,1', 'b,2', 'c,3']);
  assert.ok(JSON.stringify(editor.getJSON()).includes('"bold"'));
});

test('text to table refuses a range that already contains a table', () => {
  const editor = make(p(t('a,1')), table([cell('x')]), p(t('b,2')));
  const before = editor.getJSON();
  select(editor, find(editor, 'a,1'), find(editor, 'b,2') + 3);
  const { ctx, toasts } = context(editor);
  textToTable(ctx);
  assert.deepEqual(editor.getJSON(), before);
  assert.equal(toasts.length, 1);
});

test('a failed copy is reported', async () => {
  const { ctx, toasts } = context(make(p(t('a'))), { name: 'x' });
  await makeCopy(ctx);
  assert.deepEqual(toasts, ['Hết dung lượng']);
});

test('merge formatting edits only tags and keeps document nodes', () => {
  assert.equal(mergeFormatting('<p>dùng class="x" nhé</p>'), '<p>dùng class="x" nhé</p>');
  assert.equal(mergeFormatting("<p class=MsoNormal style='color:red'>a</p>"), '<p>a</p>');
  assert.equal(mergeFormatting('<p><span style="x">a <span data-footnote="n" style="y">1</span> b</span></p>'), '<p>a <span data-footnote="n">1</span> b</p>');
  assert.equal(mergeFormatting('<a href="https://a.vn/?a>b" class="c">x</a>'), '<a href="https://a.vn/?a>b">x</a>');
});

test('plain paste of one line stays inside the paragraph', () => {
  const editor = make(p(t('abcd', 'bold')));
  select(editor, 3);
  pastePlainText(editor, 'X');
  assert.equal(text(editor), 'abXcd');
  assert.equal(editor.state.doc.firstChild!.childCount, 1);
  pastePlainText(editor, '1\r\n2');
  assert.equal(text(editor), 'abX1|2cd');
});

test('a cell left empty by a hidden block still has a paragraph on export', () => {
  const editor = make(table([cell('a')]));
  const fake = { getJSON: () => ({ type: 'doc', content: [{ type: 'table', content: [{ type: 'tableRow', content: [{ type: 'tableCell', content: [{ type: 'paragraph', attrs: { hidden: true } }] }] }] }] }), state: editor.state, storage: editor.storage } as unknown as Editor;
  const flat = flattenForExport(fake);
  assert.deepEqual(flat.content![0].content![0].content![0].content, [{ type: 'paragraph' }]);
});

test('file names keep dots that are not a known extension', () => {
  assert.equal(titleWithoutExtension('Báo cáo 01.12'), 'Báo cáo 01.12');
  assert.equal(titleWithoutExtension('Báo cáo 01.12.docx'), 'Báo cáo 01.12');
  assert.equal(titleWithoutExtension('Thư.PDF'), 'Thư');
});

test('a Windows text file becomes one paragraph per blank line', () => {
  assert.equal(plainTextHtml('a\r\nb\r\n\r\nc < d\r\n'), '<p>a<br>b</p><p>c &lt; d</p>');
});

test('line breaks inside spreadsheet cells become hard breaks', () => {
  const json = tableJson([['a\nb', '']]);
  assert.deepEqual(json.content![0].content![0].content![0].content, [t('a'), { type: 'hardBreak' }, t('b')]);
});

test('BibTeX accents, concatenation, DOI links and journals are read correctly', () => {
  const [source] = parseBibtex('@article{a, author = {M{\\"u}ller, J. and Garc\\\'{\\i}a, L.}, title = {R\\&D 50\\% {\\o}re~x}, month = jan # " 5", year = 2020, journal = {Nature}, publisher = {Springer}, doi = {https://doi.org/10.1/x}}');
  assert.equal(source.authors, 'Müller, J.; García, L.');
  assert.equal(source.title, 'R&D 50% øre x');
  assert.equal(source.year, '2020');
  assert.equal(source.publisher, 'Nature');
  assert.equal(source.url, 'https://doi.org/10.1/x');
  assert.equal(parseBibtex(exportBibtex([{ ...source, id: '1' }]))[0].publisher, 'Nature');
  const [ris] = parseRis('TY  - JOUR\nTI  - T\nPB  - Springer\nJF  - Nature\nDO  - doi:10.1/x\nER  - ');
  assert.equal(ris.publisher, 'Nature');
  assert.equal(ris.url, 'https://doi.org/10.1/x');
});

test('accepting all shown changes is one transaction, so one undo step', () => {
  const ins = (value: string) => ({ type: 'text', text: value, marks: [{ type: 'insertion', attrs: { author: 'B', date: 1 } }] });
  const editor = make(p(ins('a'), t('-'), ins('b')));
  let changed = 0;
  editor.on('transaction', ({ transaction }) => { if (transaction.docChanged) changed++; });
  resolveShown({ ...context(editor).ctx, view: { markupAuthor: '', markupInsDel: true, markupFormatting: true } } as unknown as DocCtx, true);
  assert.equal(changed, 1);
  assert.deepEqual(editor.getJSON(), make(p(t('a-b'))).getJSON());
});

test('paragraph breaks are not counted as characters', () => {
  assert.equal(readabilityReport('ab\n\ncd').chars, 4);
});
