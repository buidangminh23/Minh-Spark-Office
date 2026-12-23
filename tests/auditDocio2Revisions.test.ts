import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { DOMParser } from '@xmldom/xmldom';
import JSZip from 'jszip';

const proto: any = Object.getPrototypeOf(new DOMParser().parseFromString('<a/>', 'application/xml').documentElement);
Object.defineProperty(proto, 'children', { get() { return Array.from(this.childNodes).filter((n: any) => n.nodeType === 1); }, configurable: true });
Object.defineProperty(proto, 'parentElement', { get() { return this.parentNode && this.parentNode.nodeType === 1 ? this.parentNode : null; }, configurable: true });
const originalNS = proto.getAttributeNS;
proto.getAttributeNS = function (ns: string, name: string) { return this.hasAttributeNS(ns, name) ? originalNS.call(this, ns, name) : null; };
const originalAttr = proto.getAttribute;
proto.getAttribute = function (name: string) { return this.hasAttribute(name) ? originalAttr.call(this, name) : null; };
Object.assign(globalThis, { DOMParser });
const { importDocxFull } = await import('../src/lib/docxImport.ts');

const { exportDocx } = await import('../src/lib/docxConvert.ts');

const pageSettings: any = { size: 'A4', orientation: 'portrait', margins: { top: 72, right: 72, bottom: 72, left: 72 }, header: '', footer: '', pageNumbers: false };
const del = (scope: string) => [{ type: 'deletion', attrs: { author: 'Tester', date: 1700000000000, scope } }];
const ins = [{ type: 'insertion', attrs: { author: 'Tester', date: 1700000000000 } }];
const t = (text: string, marks?: any[]) => ({ type: 'text', text, ...(marks ? { marks } : {}) });
const cell = (content: any[]) => ({ type: 'tableCell', attrs: {}, content: [{ type: 'paragraph', content }] });
const sample: any = { type: 'doc', content: [
  { type: 'paragraph', content: [t('ab'), t('cd', del('a'))] },
  { type: 'paragraph', content: [t('ef', del('ba'))] },
  { type: 'paragraph', content: [t('gh', del('b')), t('ij')] },
  { type: 'paragraph', content: [t('new', ins)] },
  { type: 'table', content: [{ type: 'tableRow', content: [cell([t('keep')])] }, { type: 'tableRow', content: [cell([t('gone', del('block:0'))])] }] },
] };

async function exported() {
  const blob = await exportDocx(sample, pageSettings, 'T');
  const zip = await JSZip.loadAsync(await blob.arrayBuffer());
  return zip.file('word/document.xml')!.async('string');
}

test('a tracked delete across paragraphs exports deleted paragraph marks', async () => {
  const xml = await exported();
  const marks = xml.match(/<w:pPr>(?:(?!<\/w:pPr>).)*<w:rPr><w:del [^>]*\/><\/w:rPr><\/w:pPr>/g) ?? [];
  assert.equal(marks.length, 3);
});

test('a fully inserted paragraph exports an inserted paragraph mark', async () => {
  const xml = await exported();
  assert.match(xml, /<w:rPr><w:ins [^>]*\/><\/w:rPr><\/w:pPr><w:ins /);
});

test('a table row whose text is all deleted exports a deleted row', async () => {
  const xml = await exported();
  assert.equal((xml.match(/<w:trPr>(?:(?!<\/w:trPr>).)*<w:del /g) ?? []).length, 1);
});

test('plain paragraphs get no paragraph mark revision', async () => {
  const blob = await exportDocx({ type: 'doc', content: [{ type: 'paragraph', content: [t('plain')] }] } as any, pageSettings, 'T');
  const xml = await (await JSZip.loadAsync(await blob.arrayBuffer())).file('word/document.xml')!.async('string');
  assert.doesNotMatch(xml, /<w:rPr><w:(del|ins) /);
});

const NS_W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';

test('import maps tracked insertions, deletions and deleted paragraph marks', async () => {
  const body = `<w:p><w:r><w:t>ab</w:t></w:r><w:del w:id="1" w:author="A" w:date="2023-11-14T22:13:20Z"><w:r><w:delText>cd</w:delText></w:r></w:del></w:p>`
    + `<w:p><w:pPr><w:rPr><w:del w:id="2" w:author="A" w:date="2023-11-14T22:13:20Z"/></w:rPr></w:pPr><w:del w:id="3" w:author="A" w:date="2023-11-14T22:13:20Z"><w:r><w:delText>ef</w:delText></w:r></w:del></w:p>`
    + `<w:p><w:ins w:id="4" w:author="B" w:date="2023-11-14T22:13:20Z"><w:r><w:t>new</w:t></w:r></w:ins></w:p>`;
  const zip = new JSZip();
  zip.file('[Content_Types].xml', '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/></Types>');
  zip.file('word/document.xml', `<?xml version="1.0"?><w:document ${NS_W}><w:body>${body}<w:sectPr><w:pgSz w:w="11906" w:h="16838"/></w:sectPr></w:body></w:document>`);
  const bytes = await zip.generateAsync({ type: 'uint8array' });
  const { html } = await importDocxFull(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer);
  assert.match(html, /<p>ab<del data-author="A" data-date="1700000000000">cd<\/del><\/p>/);
  assert.match(html, /<p><del data-scope="A" data-author="A" data-date="1700000000000">ef<\/del><\/p>/);
  assert.match(html, /<p><ins data-author="B" data-date="1700000000000">new<\/ins><\/p>/);
});

test('tracked paragraph marks survive a save and reopen', async () => {
  const stamp = JSON.stringify({ author: 'Tester', date: 1700000000000 });
  const none = { insertedBreak: null, deletedBreak: null };
  const blob = await exportDocx({ type: 'doc', content: [
    { type: 'paragraph', attrs: { ...none, insertedBreak: stamp }, content: [t('one')] },
    { type: 'paragraph', attrs: { ...none, deletedBreak: stamp }, content: [t('two')] },
    { type: 'heading', attrs: { ...none, level: 1, deletedBreak: stamp }, content: [] },
    { type: 'paragraph', attrs: none, content: [t('typed', ins)] },
  ] } as any, pageSettings, 'T');
  const xml = await (await JSZip.loadAsync(await blob.arrayBuffer())).file('word/document.xml')!.async('string');
  assert.equal((xml.match(/<w:rPr><w:ins [^>]*w:author="Tester"[^>]*\/><\/w:rPr><\/w:pPr>/g) ?? []).length, 1);
  assert.equal((xml.match(/<w:rPr><w:del [^>]*w:author="Tester"[^>]*\/><\/w:rPr><\/w:pPr>/g) ?? []).length, 2);
  const { html } = await importDocxFull(await blob.arrayBuffer());
  const written = stamp.replaceAll('"', '&quot;');
  assert.match(html, new RegExp(`<p data-inserted-break="${written.replace(/[{}]/g, '\\$&')}"[^>]*>(?:(?!</p>).)*one`));
  assert.match(html, new RegExp(`<p data-deleted-break="${written.replace(/[{}]/g, '\\$&')}"[^>]*>(?:(?!</p>).)*two`));
  assert.match(html, /<h1 data-deleted-break="/);
});
