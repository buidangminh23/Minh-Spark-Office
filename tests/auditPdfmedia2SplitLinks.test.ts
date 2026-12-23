import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PDFArray, PDFDict, PDFDocument, PDFName, PDFRef, PDFString } from 'pdf-lib';
import { deletePages, mergePdfs, parsePageRanges, splitPdf } from '../src/editors/pdf/pdfTools.ts';

function addLink(doc: PDFDocument, pageIndex: number, action: Record<string, unknown>) {
  const page = doc.getPage(pageIndex);
  const annotation = doc.context.register(doc.context.obj({ Type: 'Annot', Subtype: 'Link', Rect: [10, 10, 80, 30], Border: [0, 0, 0], ...action }));
  const existing = page.node.Annots();
  if (existing) existing.push(annotation);
  else page.node.set(PDFName.of('Annots'), doc.context.obj([annotation]));
}

async function linkedPdf() {
  const doc = await PDFDocument.create();
  for (let i = 0; i < 4; i++) doc.addPage([200, 200]);
  const target = (index: number) => [doc.getPage(index).ref, PDFName.of('XYZ'), 0, 200, 0];
  addLink(doc, 0, { Dest: target(1) });
  addLink(doc, 0, { Dest: target(2) });
  addLink(doc, 0, { A: { S: 'GoTo', D: target(3) } });
  addLink(doc, 0, { A: { S: 'URI', URI: PDFString.of('https://example.com/') } });
  addLink(doc, 1, { Dest: target(0) });
  return doc.save();
}

async function describeLinks(bytes: Uint8Array) {
  const doc = await PDFDocument.load(bytes);
  const pages = doc.getPages();
  return pages.map((page) => {
    const annots = page.node.Annots();
    const out: string[] = [];
    if (!annots) return out;
    for (let i = 0; i < annots.size(); i++) {
      const annot = annots.lookup(i, PDFDict);
      const action = annot.lookupMaybe(PDFName.of('A'), PDFDict);
      const dest = annot.lookupMaybe(PDFName.of('Dest'), PDFArray) ?? action?.lookupMaybe(PDFName.of('D'), PDFArray);
      if (dest) {
        const ref = dest.get(0) as PDFRef;
        out.push(`goto:${pages.findIndex((candidate) => candidate.ref === ref) + 1}`);
      } else out.push('uri');
    }
    return out;
  });
}

test('split keeps links whose targets are kept and drops links to removed pages', async () => {
  const bytes = await linkedPdf();
  const [part] = await splitPdf(bytes, parsePageRanges('1-2', 4));
  const doc = await PDFDocument.load(part);
  assert.equal(doc.getPageCount(), 2);
  assert.deepEqual(await describeLinks(part), [['goto:2', 'uri'], ['goto:1']]);
});

test('deleting a page that other pages link to keeps the remaining links', async () => {
  const bytes = await linkedPdf();
  const result = await deletePages(bytes, [2]);
  assert.equal(result.pageCount, 3);
  assert.deepEqual(await describeLinks(result.bytes), [['goto:2', 'goto:3', 'uri'], ['goto:1'], []]);
});

test('later ranges are unaffected by the cleanup of earlier ranges', async () => {
  const bytes = await linkedPdf();
  const parts = await splitPdf(bytes, parsePageRanges('1-2,1-4', 4));
  assert.deepEqual(await describeLinks(parts[0]), [['goto:2', 'uri'], ['goto:1']]);
  assert.deepEqual(await describeLinks(parts[1]), [['goto:2', 'goto:3', 'goto:4', 'uri'], ['goto:1'], [], []]);
});

test('merge keeps links inside each source document', async () => {
  const bytes = await linkedPdf();
  const merged = await mergePdfs([bytes, bytes]);
  assert.equal(merged.pageCount, 8);
  const links = await describeLinks(merged.bytes);
  assert.deepEqual(links[0], ['goto:2', 'goto:3', 'goto:4', 'uri']);
  assert.deepEqual(links[4], ['goto:6', 'goto:7', 'goto:8', 'uri']);
});
