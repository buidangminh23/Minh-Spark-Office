import assert from 'node:assert/strict';
import test from 'node:test';
import JSZip from 'jszip';
import { convertOfficeFile } from '../src/lib/officeConversion.ts';
import { exportDocx } from '../src/lib/docxConvert.ts';

const page = { size: 'A4', orientation: 'portrait', margins: { top: 72, right: 72, bottom: 72, left: 72 }, header: '', footer: '', pageNumbers: true };
const para = (text: string) => ({ type: 'paragraph', content: [{ type: 'text', text }] });
const unzip = async (doc: object) => JSZip.loadAsync(await (await exportDocx(doc as never, page as never, 'T')).arrayBuffer());

test('html source honours its declared charset instead of assuming windows-1258', async () => {
  let captured = '';
  Object.assign(globalThis, { document: { createElement: () => ({ set innerHTML(value: string) { captured = value; throw new Error('captured'); } }) } });
  const bytes = new Uint8Array([...new TextEncoder().encode('<meta charset="windows-1252"><p>'), 0xc3, 0x62, ...new TextEncoder().encode('</p>')]);
  await assert.rejects(convertOfficeFile(new File([bytes], 'a.html'), 'docx'), /captured/);
  assert.match(captured, /Ãb/);
  assert.ok(!captured.includes('Ăb'));
});

test('table header cells are converted once so footnotes are not duplicated', async () => {
  const zip = await unzip({ type: 'doc', content: [{ type: 'table', content: [{ type: 'tableRow', content: [{ type: 'tableHeader', attrs: { colspan: 1, rowspan: 1 }, content: [{ type: 'paragraph', content: [{ type: 'text', text: 'H' }, { type: 'footnote', attrs: { text: 'note' } }] }] }] }] }] });
  const footnotes = await zip.file('word/footnotes.xml')!.async('string');
  assert.equal((footnotes.match(/<w:footnote w:id="\d+"/g) ?? []).length, 1);
});

test('ordered list start is exported to DOCX numbering', async () => {
  const zip = await unzip({ type: 'doc', content: [{ type: 'orderedList', attrs: { start: 5 }, content: [{ type: 'listItem', content: [para('five')] }, { type: 'listItem', content: [para('six')] }] }] });
  const numbering = await zip.file('word/numbering.xml')!.async('string');
  assert.match(numbering, /<w:lvl w:ilvl="0"[^>]*><w:start w:val="5"\/>/);
  const document = await zip.file('word/document.xml')!.async('string');
  assert.match(document, /<w:numId w:val="\d+"\/>/);
});

test('ordered list without start keeps the default numbering', async () => {
  const zip = await unzip({ type: 'doc', content: [{ type: 'orderedList', attrs: { start: 1 }, content: [{ type: 'listItem', content: [para('a')] }] }] });
  const numbering = await zip.file('word/numbering.xml')!.async('string');
  assert.ok(!/<w:start w:val="5"/.test(numbering));
  assert.match(numbering, /minh-ordered|<w:abstractNum /);
});

const cellNode = (text: string, attrs: Record<string, unknown> = {}, type = 'tableCell') => ({ type, attrs: { colspan: 1, rowspan: 1, ...attrs }, content: [para(text)] });
const mergedTable = { type: 'table', content: [
  { type: 'tableRow', content: [cellNode('A', { rowspan: 2 }), cellNode('B', { colspan: 2 })] },
  { type: 'tableRow', content: [cellNode('C'), cellNode('D')] },
] };
const doc = (...content: object[]) => ({ type: 'doc', content });

test('RTF table keeps rowspan and colspan with merge flags', async () => {
  const { exportRtf } = await import('../src/lib/docExports.ts');
  const rtf = await exportRtf(doc(mergedTable) as never, page as never).text();
  const rows = rtf.split('\\trowd').slice(1);
  assert.equal(rows.length, 2);
  assert.match(rows[0], /^\\trgaph108\\clvmgf[^\\]*(\\[a-z]+)*?\\cellx\d+\\clbrdrt/);
  assert.equal((rows[0].match(/\\cellx/g) ?? []).length, 2);
  assert.equal((rows[1].match(/\\cellx/g) ?? []).length, 3);
  assert.match(rows[1], /^\\trgaph108\\clvmrg/);
  assert.equal((rows[1].match(/\\cell(?![a-z])/g) ?? []).length, 3);
  const cellxs = (row: string) => [...row.matchAll(/\\cellx(\d+)/g)].map((match) => Number(match[1]));
  assert.equal(cellxs(rows[0])[1], cellxs(rows[1])[2]);
});

test('ODT table keeps rowspan and emits covered cells', async () => {
  const { exportOdt } = await import('../src/lib/docExports.ts');
  const zip = await JSZip.loadAsync(await (await exportOdt(doc(mergedTable) as never, page as never, 'T')).arrayBuffer());
  const xml = await zip.file('content.xml')!.async('string');
  assert.match(xml, /table:number-rows-spanned="2"/);
  assert.match(xml, /table:number-columns-spanned="2"/);
  const rows = xml.split('<table:table-row>').slice(1);
  assert.equal(rows.length, 2);
  for (const row of rows) assert.equal((row.match(/<table:(covered-table-cell|table-cell)\b/g) ?? []).length, 3);
});

test('table-to-XLSX keeps leading zeros and long identifiers as text', async () => {
  const { numericCell } = await import('../src/lib/docOtherFormats.ts');
  assert.equal(numericCell('0912345678'), '0912345678');
  assert.equal(numericCell('091 234 5678'), '091 234 5678');
  assert.equal(numericCell('007'), '007');
  assert.equal(numericCell('9876543210123456789'), '9876543210123456789');
  assert.equal(numericCell('1 234'), 1234);
  assert.equal(numericCell('12.5'), 12.5);
  assert.equal(numericCell('0'), 0);
  assert.equal(numericCell('0.5'), 0.5);
  assert.equal(numericCell('-7'), -7);
});

test('tablesOf aligns columns for rowspan tables', async () => {
  const { tablesOf } = await import('../src/lib/docOtherFormats.ts');
  assert.deepEqual(tablesOf(doc(mergedTable)), [[['A', 'B', ''], ['', 'C', 'D']]]);
});

test('equations survive plain text, RTF, ODT and EPUB exports', async () => {
  const { exportRtf, exportOdt, exportEpub } = await import('../src/lib/docExports.ts');
  const { jsonToText } = await import('../src/lib/docOtherFormats.ts');
  const body = doc({ type: 'paragraph', content: [{ type: 'text', text: 'x ' }, { type: 'equation', attrs: { latex: 'a^2+b^2' } }] });
  assert.match(jsonToText(body), /x a\^2\+b\^2/);
  assert.match(await exportRtf(body as never, page as never).text(), /a\^2\+b\^2/);
  const odt = await JSZip.loadAsync(await (await exportOdt(body as never, page as never, 'T')).arrayBuffer());
  assert.match(await odt.file('content.xml')!.async('string'), /a\^2\+b\^2/);
  const epub = await JSZip.loadAsync(await (await exportEpub(body as never, page as never, 'T')).arrayBuffer());
  assert.match(await epub.file('OEBPS/c1.xhtml')!.async('string'), /a\^2\+b\^2/);
});

test('ODT keeps runs of spaces and ordered list start', async () => {
  const { exportOdt } = await import('../src/lib/docExports.ts');
  const body = doc(para('a    b'), { type: 'orderedList', attrs: { start: 4 }, content: [{ type: 'listItem', content: [para('x')] }] });
  const zip = await JSZip.loadAsync(await (await exportOdt(body as never, page as never, 'T')).arrayBuffer());
  const xml = await zip.file('content.xml')!.async('string');
  assert.match(xml, /a<text:s text:c="4"\/>b/);
  assert.match(xml, /<text:list-item text:start-value="4">/);
});

test('EPUB stylesheet cannot be broken by a font name with quotes or braces', async () => {
  const { exportEpub } = await import('../src/lib/docExports.ts');
  const JSZipModule = (await import('jszip')).default;
  const page: any = { size: 'A4', orientation: 'portrait', margins: { top: 72, right: 72, bottom: 72, left: 72 }, fontFamily: 'Ar"ial};body{display:none' };
  const zip = await JSZipModule.loadAsync(await (await exportEpub({ type: 'doc', content: [] } as any, page, 'T')).arrayBuffer());
  const css = await zip.file('OEBPS/style.css')!.async('string');
  assert.match(css, /^body\{font-family:"[^"{};]*",serif;/);
});
