import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import JSZip from 'jszip';
import { exportOdt, exportRtf } from '../src/lib/docExports.ts';
import { exportLatex, jsonToText } from '../src/lib/docOtherFormats.ts';
import { LETTER_CSS, listLabel, markerContent, numberText } from '../src/lib/docxNumbering.ts';
import { frameLabel, withListMarkers } from '../src/lib/listFrames.ts';
import { formatNote } from '../src/editors/doc/extensionsExtra.ts';
import { columnLetters } from '../src/lib/bookLooks.ts';

const page: any = { size: 'A4', orientation: 'portrait', margins: { top: 96, right: 96, bottom: 96, left: 96 }, header: '', footer: '', pageNumbers: false };
const WORD: [number, string][] = [[1, 'a'], [26, 'z'], [27, 'aa'], [28, 'bb'], [52, 'zz'], [53, 'aaa']];
const CASES: [string, (text: string) => string][] = [['lower-alpha', (text) => text], ['upper-alpha', (text) => text.toUpperCase()]];
const letters = (listStyle: string, count = 53, ...nested: any[]) => ({ type: 'doc', content: [{ type: 'orderedList', attrs: { start: 1, listStyle }, content: Array.from({ length: count }, (_, index) => ({ type: 'listItem', content: [{ type: 'paragraph', content: [{ type: 'text', text: `item${index + 1}` }] }, ...(index === count - 1 ? nested : [])] })) }] });

function symbolicLabel(css: string, name: string, value: number): string {
  const rule = new RegExp(`@counter-style ${name}\\s*\\{([^}]*)\\}`).exec(css)?.[1] ?? '';
  assert.match(rule, /system:\s*symbolic/);
  assert.match(rule, /suffix:\s*(["'])\. \1/);
  const symbols = /symbols:\s*([^;]+)/.exec(rule)![1].trim().split(/\s+/);
  assert.equal(symbols.length, 26);
  return symbols[(value - 1) % 26].repeat(Math.ceil(value / 26));
}

for (const [style, letterCase] of CASES) {
  test(`${style} list labels follow Word after z`, () => {
    const lines = jsonToText(letters(style)).split('\n').filter(Boolean);
    const marked = withListMarkers(letters(style)).content![0].content!;
    for (const [value, word] of WORD) {
      const label = letterCase(word);
      assert.equal(numberText(style, value), label);
      assert.equal(frameLabel({ style, from: 0, ordered: 0, path: [value] }, 0), `${label}.`);
      assert.equal(frameLabel({ style: `label:${style}:(%N)`, from: 0, ordered: 0, path: [value] }, 0), `(${label})`);
      assert.equal(marked[value - 1].attrs?.marker, `${label}.`);
      assert.equal(lines[value - 1].trim(), `${label}. item${value}`);
    }
  });

  test(`${style} is redefined for the editor and exported pages while the markup keeps the standard name`, () => {
    const editor = fs.readFileSync(new URL('../src/editors/doc/docEditor.css', import.meta.url), 'utf8');
    for (const [value, word] of WORD) for (const css of [editor, LETTER_CSS]) assert.equal(symbolicLabel(css, style, value), letterCase(word));
    assert.match(markerContent(listLabel(`label:${style}:(%N)`)!), new RegExp(`counter\\(list-item, ${style}\\)`));
  });

  test(`ODT, RTF and LaTeX print Word letters for ${style}`, async () => {
    const zip = await JSZip.loadAsync(await (await exportOdt(letters(style), page, 'T')).arrayBuffer());
    assert.match(await zip.file('content.xml')!.async('string'), new RegExp(`style:num-format="${letterCase('a')}" style:num-letter-sync="true"`));
    const rtf = await exportRtf(letters(style), page, 'T').text();
    const tex = await (await exportLatex(letters(style), page, 'T')).blob.text();
    for (const [value, word] of WORD) {
      assert.match(rtf, new RegExp(` ${letterCase(word)}\\.\\\\tab \\{item${value}\\}`));
      assert.ok(tex.includes(value > 26 ? `\\stepcounter{enumi}\\item[{${letterCase(word)}.}] item${value}\n` : `\\item item${value}\n`));
    }
  });
}

test('LaTeX keeps the parent number of a nested label past z', async () => {
  const nested = { type: 'orderedList', attrs: { start: 27, listStyle: 'label:lower-alpha:%L)' }, content: [{ type: 'listItem', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'deep' }] }] }] };
  const tex = await (await exportLatex(letters('lower-alpha', 28, nested), page, 'T')).blob.text();
  assert.ok(tex.includes('\\stepcounter{enumii}\\item[{28.27)}] deep'));
});

test('note numbers and spreadsheet columns keep their own sequence', () => {
  assert.deepEqual([26, 27, 28, 52, 53].map((value) => formatNote(value, 'lower-alpha')), ['z', 'aa', 'ab', 'az', 'ba']);
  assert.deepEqual([26, 27, 28, 52, 53].map((value) => columnLetters(value - 1)), ['Z', 'AA', 'AB', 'AZ', 'BA']);
});
