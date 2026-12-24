import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire, registerHooks } from 'node:module';
import { resolve } from 'node:path';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
import { transformSync } from 'esbuild';
import * as lib from 'pdf-lib';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import * as tools from '../src/editors/pdf/pdfTools';
import { hasHiddenTextLayer, readPdfLines } from '../src/lib/mediaConversion';
import { addSearchableLayer } from '../src/lib/pdfSearchableLayer';

const require = createRequire(import.meta.url);
registerHooks({ load: (url, context, next) => /\.ttf(\?|$)/.test(url) ? { format: 'module', source: `export default ${JSON.stringify(url)}`, shortCircuit: true } : next(url, context) });
const name = lib.PDFName.of;
const PIXEL = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
type Loaded = Awaited<ReturnType<typeof getDocument>['promise']>;

async function readBack<T>(bytes: Uint8Array, read: (doc: Loaded) => Promise<T>) {
  const task = getDocument({ data: bytes.slice(), verbosity: 0 });
  try { return await read(await task.promise); } finally { await task.destroy(); }
}
const textAt = (bytes: Uint8Array, wanted: string, page = 1) => readBack(bytes, async (doc) => {
  const items = (await (await doc.getPage(page)).getTextContent()).items as { str: string; transform: number[] }[];
  const found = items.find((item) => item.str === wanted);
  return found?.transform.map((value) => Math.round(value * 100) / 100);
});

async function rawPage(...streams: string[]) {
  const pdf = await lib.PDFDocument.create();
  const page = pdf.addPage([300, 400]);
  const font = await pdf.embedFont(lib.StandardFonts.Helvetica);
  page.node.set(name('Resources'), pdf.context.obj({ Font: { F1: font.ref } }));
  page.node.set(name('Contents'), pdf.context.obj(streams.map((stream) => pdf.context.register(pdf.context.flateStream(Uint8Array.from(stream, (character) => character.charCodeAt(0)))))));
  return pdf.save();
}

test('page numbers stay in place on pages that leave saves open or restore too often', async () => {
  const expected = await textAt((await tools.addPageNumbers(await rawPage('0 g'), 'bottom-center', 'number')).bytes, '1');
  assert.deepEqual(expected?.slice(0, 1), [10]);
  const pages = {
    open: ['q 2 0 0 2 30 40 cm', 'q 0.5 0 0 0.5 0 0 cm (q Q \\) Q) pop'],
    extra: ['q Q Q 3 0 0 3 10 10 cm Q', 'Q 2 0 0 2 5 5 cm'],
    inline: ['q 2 0 0 2 0 0 cm BI /W 3 /H 1 /BPC 8 /CS /G ID Q Q\nEI\n', '% Q Q\n[(Q) 1] pop << /Q (Q) >> pop'],
  };
  for (const [kind, streams] of Object.entries(pages)) assert.deepEqual(await textAt((await tools.addPageNumbers(await rawPage(...streams), 'bottom-center', 'number')).bytes, '1'), expected, kind);
});

test('stamping a page keeps the original content where the reader saw it', async () => {
  const source = await rawPage('2 0 0 2 0 0 cm Q', 'BT /F1 12 Tf 20 30 Td (Goc) Tj ET');
  const before = await textAt(source, 'Goc');
  assert.deepEqual(before, [24, 0, 0, 24, 40, 60]);
  assert.deepEqual(await textAt((await tools.addPageNumbers(source, 'top-right', 'number')).bytes, 'Goc'), before);
});

test('watermarks, signatures and OCR text ignore a matrix left open by the page', async () => {
  const [clean, open] = [await rawPage('0 g'), await rawPage('q 3 0 0 3 50 50 cm q')];
  const mark = async (bytes: Uint8Array) => textAt((await tools.addWatermark(bytes, { kind: 'text', text: 'MAT', layout: 'horizontal', size: 40 })).bytes, 'MAT');
  assert.deepEqual((await mark(clean))?.slice(0, 1), [30]);
  assert.deepEqual(await mark(open), await mark(clean));
  const signature = async (bytes: Uint8Array) => readBack(await tools.stampSignature(bytes, PIXEL, { pageIndex: 0, anchor: 'top-left', widthFraction: 0.3 }), async (doc) => {
    const { fnArray, argsArray } = await (await doc.getPage(1)).getOperatorList();
    const { OPS } = await import('pdfjs-dist/legacy/build/pdf.mjs');
    let depth = 0;
    fnArray.forEach((op) => { if (op === OPS.save) depth += 1; else if (op === OPS.restore) depth -= 1; });
    const image = fnArray.findLastIndex((op) => op === OPS.paintImageXObject || op === OPS.paintInlineImageXObject);
    let level = 0;
    const outer: number[][] = [];
    for (let i = 0; i < image; i += 1) {
      if (fnArray[i] === OPS.save) level += 1;
      else if (fnArray[i] === OPS.restore) { level -= 1; while (outer.at(-1)?.[0] as number > level) outer.pop(); }
      else if (fnArray[i] === OPS.transform) outer.push([level, ...argsArray[i]]);
    }
    return { depth, outer: outer.map(([, ...matrix]) => matrix) };
  });
  const [signedOpen, signedClean] = [await signature(open), await signature(clean)];
  assert.deepEqual(signedClean.outer.at(0)?.slice(0, 1), [1]);
  assert.deepEqual(signedOpen.outer, signedClean.outer);
  assert.equal(signedOpen.depth, 0);
  const font = readFileSync(resolve('node_modules/dejavu-fonts-ttf/ttf/DejaVuSans.ttf'));
  const layer = async (bytes: Uint8Array) => textAt(await addSearchableLayer(bytes, [{ pageIndex: 0, transform: [1, 0, 0, -1, 0, 400], lines: [{ text: 'Chu', x: 20, y: 30, width: 60, height: 20 }] }], async () => font), 'Chu');
  assert.ok(await layer(clean));
  assert.deepEqual(await layer(open), await layer(clean));
});

test('two pages sharing one content list each get only their own number', async () => {
  const pdf = await lib.PDFDocument.create();
  const pages = [pdf.addPage([300, 400]), pdf.addPage([300, 400])];
  const shared = pdf.context.register(pdf.context.obj([pdf.context.register(pdf.context.stream('0 g'))]));
  pages.forEach((page) => page.node.set(name('Contents'), shared));
  const { bytes } = await tools.addPageNumbers(await pdf.save(), 'bottom-center', 'number');
  const texts = await readBack(bytes, async (doc) => Promise.all([1, 2].map(async (number) => ((await (await doc.getPage(number)).getTextContent()).items as { str: string }[]).map((item) => item.str).filter(Boolean))));
  assert.deepEqual(texts, [['1'], ['2']]);
});

async function structuredPdf(letter = 'A', options: { nested?: boolean } = {}) {
  const pdf = await lib.PDFDocument.create();
  const pages = Array.from({ length: 4 }, () => pdf.addPage([300, 400]));
  const { context } = pdf;
  const text = lib.PDFString.of;
  const entries = pages.flatMap((page, index) => [text(`chuong${index + 1}`), context.obj(index === 2 ? { D: [page.ref, 'Fit'] } : [page.ref, 'Fit'])]);
  const leaf = context.register(context.obj({ Names: entries, Limits: [text('chuong1'), text('chuong4')] }));
  pdf.catalog.set(name('Names'), context.obj({ Dests: options.nested ? { Kids: [leaf] } : leaf }));
  pdf.catalog.set(name('Dests'), context.obj({ Cu: [pages[1].ref, 'Fit'] }));
  pdf.catalog.set(name('PageLabels'), context.obj({ Nums: [0, { S: 'r' }, 2, { S: 'D', P: text(`${letter}-`), St: 5 }] }));
  pdf.catalog.set(name('OpenAction'), context.obj({ S: 'GoTo', D: text('chuong2') }));
  const link = (target: object) => context.register(context.obj({ Type: 'Annot', Subtype: 'Link', Rect: [10, 10, 80, 30], ...target } as never));
  pages[0].node.set(name('Annots'), context.obj([link({ Dest: text('chuong2') }), link({ A: { S: 'GoTo', D: text('chuong3') } }), link({ Dest: 'Cu' }), link({ Dest: [3, 'Fit'] })]));
  return pdf.save();
}
const links = (bytes: Uint8Array, page = 1) => readBack(bytes, async (doc) => Promise.all((await (await doc.getPage(page)).getAnnotations()).filter((item) => item.subtype === 'Link').map(async ({ dest }) => {
  const target = typeof dest === 'string' ? await doc.getDestination(dest) : dest;
  return !target ? null : typeof target[0] === 'number' ? target[0] + 1 : await doc.getPageIndex(target[0]) + 1;
})));
const labels = (bytes: Uint8Array) => readBack(bytes, (doc) => doc.getPageLabels());

test('deleting pages keeps page labels, named destinations, links and the opening page', async () => {
  for (const nested of [false, true]) {
    const { bytes } = await tools.deletePages(await structuredPdf('A', { nested }), [2]);
    assert.deepEqual(await labels(bytes), ['i', 'ii', 'A-6']);
    assert.deepEqual(await links(bytes), [2, 2, 3]);
    await readBack(bytes, async (doc) => {
      assert.equal(await doc.getPageIndex((await doc.getDestination('chuong4'))![0]), 2);
      assert.equal(await doc.getDestination('chuong3'), null);
      assert.equal(await doc.getPageIndex((await doc.getDestination('chuong2'))![0]), 1);
    });
    const action = (await lib.PDFDocument.load(bytes)).catalog.lookup(name('OpenAction'), lib.PDFDict);
    assert.equal(action.lookup(name('D'), lib.PDFString).asString(), 'chuong2');
  }
});

test('each split part keeps its own labels and drops an opening page it does not have', async () => {
  const [first, last, swapped] = await tools.splitPdf(await structuredPdf(), [{ label: '1', pages: [0] }, { label: '3-4', pages: [2, 3] }, { label: '1-2', pages: [0, 1] }]);
  assert.deepEqual([await labels(first), await labels(last), await labels(swapped)], [['i'], ['A-5', 'A-6'], ['i', 'ii']]);
  assert.deepEqual([await links(first), await links(swapped)], [[], [2, 2]]);
  assert.equal((await lib.PDFDocument.load(last)).catalog.has(name('OpenAction')), false);
  assert.equal((await lib.PDFDocument.load(swapped)).catalog.has(name('OpenAction')), true);
});

test('merging keeps every file label and link even when destination names repeat', async () => {
  const plain = await lib.PDFDocument.create();
  plain.addPage([300, 400]);
  const { bytes } = await tools.mergePdfs([await structuredPdf('A'), await plain.save(), await structuredPdf('B')]);
  assert.deepEqual(await labels(bytes), ['i', 'ii', 'A-5', 'A-6', '1', 'i', 'ii', 'B-5', 'B-6']);
  assert.deepEqual([await links(bytes, 1), await links(bytes, 6)], [[2, 3, 2, 4], [7, 8, 7, 9]]);
});

test('a dead link does not come alive when another file uses the same name', async () => {
  const pdf = await lib.PDFDocument.create();
  const page = pdf.addPage([300, 400]);
  page.node.set(name('Annots'), pdf.context.obj([{ Type: 'Annot', Subtype: 'Link', Rect: [0, 0, 9, 9], Dest: lib.PDFString.of('chuong2') }]));
  const dead = await pdf.save();
  assert.deepEqual((await links((await tools.mergePdfs([dead, await structuredPdf()])).bytes)).filter(Boolean), []);
  assert.deepEqual((await links((await tools.mergePdfs([await structuredPdf(), dead])).bytes, 5)).filter(Boolean), []);
});

test('inserting a page moves the labels of the pages after it', async () => {
  assert.deepEqual(await labels((await tools.insertBlankPage(await structuredPdf(), 0)).bytes), ['i', 'ii', 'iii', 'A-5', 'A-6']);
});

async function formPdf(value: string, extra?: (pdf: lib.PDFDocument, form: lib.PDFForm) => void) {
  const pdf = await lib.PDFDocument.create();
  const pages = [pdf.addPage([300, 400]), pdf.addPage([300, 400])];
  const form = pdf.getForm();
  const both = form.createTextField('KhachHang');
  both.setText(value);
  pages.forEach((page) => both.addToPage(page, { x: 20, y: 300, width: 200, height: 24 }));
  const second = form.createTextField('nhom.GhiChu');
  second.setText(`ghi chu ${value}`);
  second.addToPage(pages[1], { x: 20, y: 200, width: 200, height: 24 });
  const box = form.createCheckBox('nhom.DongY');
  box.addToPage(pages[0], { x: 20, y: 100, width: 20, height: 20 });
  box.check();
  form.updateFieldAppearances();
  extra?.(pdf, form);
  return pdf.save({ updateFieldAppearances: false });
}
const fields = async (bytes: Uint8Array) => {
  const pdf = await lib.PDFDocument.load(bytes);
  const seen = await readBack(bytes, async (doc) => {
    const all: [number, string, unknown][] = [];
    for (let number = 1; number <= doc.numPages; number += 1) for (const item of await (await doc.getPage(number)).getAnnotations()) if (item.subtype === 'Widget') all.push([number, item.fieldName, item.fieldValue]);
    return all;
  });
  return { names: pdf.getForm().getFields().map((field) => [field.getName(), field.acroField.getWidgets().length]), seen };
};

test('splitting a form keeps the fields shown on the kept pages', async () => {
  const [first, second] = await tools.splitPdf(await formPdf('An'), tools.parsePageRanges('1,2', 2));
  assert.deepEqual(await fields(first), { names: [['KhachHang', 1], ['nhom.DongY', 1]], seen: [[1, 'KhachHang', 'An'], [1, 'nhom.DongY', 'Yes']] });
  assert.deepEqual(await fields(second), { names: [['KhachHang', 1], ['nhom.GhiChu', 1]], seen: [[1, 'KhachHang', 'An'], [1, 'nhom.GhiChu', 'ghi chu An']] });
  const editable = await lib.PDFDocument.load(second);
  editable.getForm().getTextField('KhachHang').setText('Binh');
  assert.equal((await fields(await editable.save())).seen[0][2], 'Binh');
});

test('merging the same form twice keeps both sets of answers', async () => {
  const { bytes } = await tools.mergePdfs([await formPdf('An'), await formPdf('Binh')]);
  const { names, seen } = await fields(bytes);
  assert.deepEqual(names.map(([field]) => field), ['KhachHang', 'nhom.GhiChu', 'nhom.DongY', 'KhachHang_2', 'nhom_2.GhiChu', 'nhom_2.DongY']);
  assert.deepEqual(seen.map(([page, field, value]) => [page, field, value]).filter(([, field]) => String(field).startsWith('Khach')), [[1, 'KhachHang', 'An'], [2, 'KhachHang', 'An'], [3, 'KhachHang_2', 'Binh'], [4, 'KhachHang_2', 'Binh']]);
});

test('merged forms keep the font of each file and refuse to break formulas', async () => {
  const withFont = (font: lib.StandardFonts) => async (pdf: lib.PDFDocument, form: lib.PDFForm) => {
    form.acroForm.dict.set(name('DR'), pdf.context.obj({ Font: { Chu: { Type: 'Font', Subtype: 'Type1', BaseFont: font } } }));
    form.acroForm.dict.set(name('DA'), lib.PDFString.of('/Chu 11 Tf 0 g'));
    form.getTextField('KhachHang').acroField.dict.set(name('DA'), lib.PDFString.of('/Chu 9 Tf 0 g'));
  };
  const merged = await lib.PDFDocument.load((await tools.mergePdfs([await formPdf('An', withFont(lib.StandardFonts.Helvetica)), await formPdf('Binh', withFont(lib.StandardFonts.Courier))])).bytes);
  const form = merged.catalog.lookup(name('AcroForm'), lib.PDFDict);
  const fonts = form.lookup(name('DR'), lib.PDFDict).lookup(name('Font'), lib.PDFDict);
  assert.equal(String(fonts.lookup(name('Chu'), lib.PDFDict).get(name('BaseFont'))), '/Helvetica');
  assert.equal(String(fonts.lookup(name('Chu_2'), lib.PDFDict).get(name('BaseFont'))), '/Courier');
  assert.match(String(merged.getForm().getTextField('KhachHang_2').acroField.dict.get(name('DA'))), /\/Chu_2 9 Tf/);
  const scripted = (pdf: lib.PDFDocument, form: lib.PDFForm) => form.getTextField('KhachHang').acroField.dict.set(name('AA'), pdf.context.obj({ C: { S: 'JavaScript', JS: lib.PDFString.of('event.value = this.getField("KhachHang").value') } }));
  await assert.rejects(tools.mergePdfs([await formPdf('An'), await formPdf('Binh', scripted)]), /Tệp thứ 2: Ô biểu mẫu "KhachHang" trùng tên/);
});

test('signed files, XFA forms and document scripts are still refused', async () => {
  const signed = await formPdf('An', (pdf, form) => form.acroForm.dict.lookup(name('Fields'), lib.PDFArray).push(pdf.context.register(pdf.context.obj({ FT: 'Sig', T: lib.PDFString.of('Ky'), V: { Type: 'Sig', ByteRange: [0, 1, 2, 3] } }))));
  await assert.rejects(tools.deletePages(signed, [0]), /chữ ký số/);
  await assert.rejects(tools.mergePdfs([signed, signed]), /chữ ký số/);
  const xfa = await formPdf('An', (pdf, form) => form.acroForm.dict.set(name('XFA'), pdf.context.obj([])));
  await assert.rejects(tools.deletePages(xfa, [0]), /AcroForm\/XFA/);
  const script = async (edit: (pdf: lib.PDFDocument) => void) => { const pdf = await lib.PDFDocument.load(await structuredPdf()); edit(pdf); return pdf.save(); };
  const action = { S: 'JavaScript', JS: lib.PDFString.of('app.alert(1)') };
  await assert.rejects(tools.deletePages(await script((pdf) => pdf.catalog.set(name('OpenAction'), pdf.context.obj(action))), [0]), /OpenAction\/JavaScript/);
  await assert.rejects(tools.deletePages(await script((pdf) => pdf.catalog.lookup(name('Names'), lib.PDFDict).set(name('JavaScript'), pdf.context.obj({ Names: [lib.PDFString.of('a'), action] }))), [0]), /Names\/JavaScript/);
});

async function taggedPdf(words: string[], id = 'node1') {
  const pdf = await lib.PDFDocument.create();
  const font = await pdf.embedFont(lib.StandardFonts.Helvetica);
  const root = pdf.context.nextRef();
  const elements: lib.PDFRef[] = [];
  const nums: lib.PDFObject[] = [];
  words.forEach((word, index) => {
    const page = pdf.addPage([300, 400]);
    page.node.set(name('Resources'), pdf.context.obj({ Font: { F1: font.ref } }));
    page.node.set(name('Contents'), pdf.context.register(pdf.context.stream(`/P <</MCID 0>> BDC BT /F1 12 Tf 20 30 Td (${word}) Tj ET EMC`)));
    page.node.set(name('StructParents'), lib.PDFNumber.of(index));
    const element = pdf.context.register(pdf.context.obj({ Type: 'StructElem', S: 'P', P: root, Pg: page.ref, K: 0, Alt: lib.PDFString.of(`mo ta ${word}`), ID: lib.PDFString.of(`${id}${index}`) }));
    elements.push(element);
    nums.push(lib.PDFNumber.of(index), pdf.context.obj([element]));
  });
  pdf.context.assign(root, pdf.context.obj({ Type: 'StructTreeRoot', K: elements, ParentTree: { Nums: nums }, ParentTreeNextKey: words.length, IDTree: { Names: elements.flatMap((element, index) => [lib.PDFString.of(`${id}${index}`), element]) } }));
  pdf.catalog.set(name('StructTreeRoot'), root);
  pdf.catalog.set(name('MarkInfo'), pdf.context.obj({ Marked: true }));
  return pdf.save();
}
const descriptions = (bytes: Uint8Array) => readBack(bytes, async (doc) => Promise.all(Array.from({ length: doc.numPages }, async (_, index) => {
  const tree = JSON.stringify(await (await doc.getPage(index + 1)).getStructTree());
  return [...tree.matchAll(/"alt":"([^"]*)"/g)].map(([, alt]) => alt);
})));

test('screen reader tags of merged files describe their own pages', async () => {
  const plain = await lib.PDFDocument.create();
  plain.addPage([300, 400]).node.set(name('StructParents'), lib.PDFNumber.of(0));
  const blank = await plain.save();
  const [first, second] = [await taggedPdf(['mot', 'hai']), await taggedPdf(['ba', 'bon'])];
  assert.deepEqual(await descriptions((await tools.mergePdfs([first, blank, second])).bytes), [['mo ta mot'], ['mo ta hai'], [], ['mo ta ba'], ['mo ta bon']]);
  assert.deepEqual(await descriptions((await tools.mergePdfs([blank, first, second])).bytes), [[], ['mo ta mot'], ['mo ta hai'], ['mo ta ba'], ['mo ta bon']]);
  const merged = await lib.PDFDocument.load((await tools.mergePdfs([first, second])).bytes);
  const names = merged.catalog.lookup(name('StructTreeRoot'), lib.PDFDict).lookup(name('IDTree'), lib.PDFDict).lookup(name('Names'), lib.PDFArray).asArray();
  const ids = names.filter((_, index) => index % 2 === 0).map(String);
  assert.equal(new Set(ids).size, 4);
  for (let i = 0; i < names.length; i += 2) assert.equal(String(merged.context.lookup(names[i + 1], lib.PDFDict).get(name('ID'))), String(names[i]));
});

const XMP = '<?xpacket begin="" id="W5M0MpCehiHzreSzNTczkc9d"?><x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description rdf:about="uuid:7" xmlns:d="http://purl.org/dc/elements/1.1/" xmlns:pdf="http://ns.adobe.com/pdf/1.3/" xmlns:pdfaid="http://www.aiim.org/pdfa/ns/id/" pdf:Keywords="cu, xua" pdf:Producer="Word" pdfaid:part="1"><d:title><rdf:Alt><rdf:li xml:lang="x-default">Ten cu</rdf:li></rdf:Alt></d:title><d:creator><rdf:Seq><rdf:li>Tac gia cu</rdf:li></rdf:Seq></d:creator></rdf:Description></rdf:RDF></x:xmpmeta><?xpacket end="w"?>';
async function describedPdf(xmp: string | Uint8Array) {
  const pdf = await lib.PDFDocument.create();
  pdf.addPage([300, 400]);
  pdf.addPage([300, 400]);
  pdf.setTitle('Ten cu');
  pdf.setAuthor('Tac gia cu');
  pdf.catalog.set(name('Metadata'), pdf.context.register(pdf.context.stream(xmp, { Type: 'Metadata', Subtype: 'XML' })));
  return pdf.save();
}
const properties = (bytes: Uint8Array) => readBack(bytes, async (doc) => {
  const { info, metadata } = await doc.getMetadata() as { info: Record<string, unknown>; metadata: { get(key: string): unknown } | null };
  return { title: info.Title, xmp: metadata && Object.fromEntries(['dc:title', 'dc:creator', 'dc:description', 'pdf:keywords', 'd:title', 'pdf:producer', 'pdfaid:part'].map((key) => [key, metadata.get(key)])) };
});

test('saved properties replace the ones other readers take from XMP', async () => {
  const saved = await tools.writeProperties(await describedPdf(XMP), { title: 'Báo cáo A & B <1>', author: 'Tac gia cu', subject: 'Quý 4', keywords: '' });
  const { title, xmp } = await properties(saved);
  assert.equal(title, 'Báo cáo A & B <1>');
  assert.equal(xmp!['dc:title'], 'Báo cáo A & B <1>');
  assert.equal(xmp!['d:title'], null);
  assert.equal(xmp!['dc:description'], 'Quý 4');
  assert.equal(xmp!['pdfaid:part'] ?? '1', '1');
  const raw = await lib.PDFDocument.load(saved);
  const text = new TextDecoder().decode((raw.catalog.lookup(name('Metadata')) as lib.PDFRawStream).contents);
  assert.match(text, /<d:creator><rdf:Seq><rdf:li>Tac gia cu/);
  assert.match(text, /pdfaid:part="1"/);
  assert.match(text, /rdf:about="uuid:7"[^>]*>(?:(?!rdf:Description).)*<dc:title>/);
  const broken = await tools.writeProperties(await describedPdf('<x:xmpmeta>'), { title: 'Moi', author: 'Tac gia cu', subject: '', keywords: '' });
  assert.equal((await lib.PDFDocument.load(broken)).catalog.has(name('Metadata')), false);
});

test('a split file without the original attributes does not carry them in XMP', async () => {
  const source = await describedPdf(XMP);
  const range = [{ label: '1', pages: [0] }];
  assert.equal((await properties((await tools.splitPdf(source, range))[0])).xmp, null);
  assert.equal((await properties((await tools.splitPdf(source, range, { keepAttributes: true }))[0])).title, 'Ten cu');
});

async function maskScan(pieces: number, repeated: boolean, hidden = true) {
  const pdf = await lib.PDFDocument.create();
  const page = pdf.addPage([300, 400]);
  const font = await pdf.embedFont(lib.StandardFonts.Helvetica);
  const mask = (seed: number) => pdf.context.register(pdf.context.stream(Uint8Array.from({ length: 128 }, (_, index) => (index * 37 + seed) & 255), { Type: 'XObject', Subtype: 'Image', Width: 32, Height: 32, ImageMask: true, BitsPerComponent: 1 }));
  const images = Object.fromEntries(Array.from({ length: pieces }, (_, index) => [`I${index}`, mask(repeated ? 0 : index)]));
  if (repeated) for (const key of Object.keys(images)) images[key] = images.I0;
  page.node.set(name('Resources'), pdf.context.obj({ Font: { F1: font.ref }, XObject: images }));
  const height = 400 / pieces;
  const paint = Array.from({ length: pieces }, (_, index) => `q 300 0 0 ${height} 0 ${index * height} cm /I${repeated ? 0 : index} Do Q`).join('\n');
  page.node.set(name('Contents'), pdf.context.register(pdf.context.stream(`${paint}\nBT ${hidden ? 3 : 0} Tr /F1 12 Tf 20 30 Td (So trang 1) Tj ET`)));
  return pdf.save();
}

test('a page scanned as black and white masks is recognised as a scan', async () => {
  for (const [pieces, repeated] of [[1, false], [12, false], [12, true]] as const) await readBack(await maskScan(pieces, repeated), async (doc) => {
    assert.equal((await readPdfLines(doc as never, 1)).scanned, true, `${pieces} ${repeated}`);
    assert.equal(await hasHiddenTextLayer(doc as never, 1), true, `${pieces} ${repeated}`);
  });
  await readBack(await maskScan(1, false, false), async (doc) => assert.equal(await hasHiddenTextLayer(doc as never, 1), false));
});

type Node = { type: unknown; props?: Record<string, any> };
function openEditor(version: Record<string, unknown>) {
  let index = 0;
  const values: any[] = [];
  const toasts: string[] = [];
  const saves: any[] = [];
  const slot = (create: () => unknown) => { const at = index++; if (!(at in values)) values[at] = create(); return at; };
  const hooks = {
    useState(initial: any) { const at = slot(() => typeof initial === 'function' ? initial() : initial); return [values[at], (next: any) => { values[at] = typeof next === 'function' ? next(values[at]) : next; }]; },
    useRef(initial: any) { return values[slot(() => ({ current: initial }))]; },
    useEffect() {}, useLayoutEffect() {}, useCallback: (run: any) => run, useMemo: (run: any) => run(),
  };
  const jsx = (type: unknown, props: Record<string, any>) => ({ type, props });
  const module = { exports: {} as { default: (props: any) => Node } };
  const stubs = new Proxy({}, { get: (_, key) => key });
  runInNewContext(transformSync(readFileSync(resolve('src/editors/pdf/PdfEditor.tsx'), 'utf8'), { loader: 'tsx', format: 'cjs', jsx: 'automatic' }).code, {
    module, exports: module.exports, Date, console, setTimeout() {}, clearTimeout() {}, AbortController, navigator: {}, File,
    window: { addEventListener() {}, removeEventListener() {} }, document: { addEventListener() {}, removeEventListener() {} },
    require(path: string) {
      if (path === 'react') return hooks;
      if (path === 'react/jsx-runtime') return { jsx, jsxs: jsx, Fragment: 'fragment' };
      if (path.endsWith('/Authentication')) return { useAccount: () => ({ user: null, login: async () => null }) };
      if (path.endsWith('/storage')) return { useWorkspace: () => ({ listVersions: async () => [version], deleteVersion: async () => {} }) };
      if (path.endsWith('/ui')) return { useUi: () => ({ toast: (message: string) => { toasts.push(message); }, showBusy() {} }) };
      if (path.endsWith('/usePdfDocument')) return { usePdfDocument: () => ({ status: 'empty' }), usePageCanvas: () => ({}), usePdfPageText: () => '' };
      if (path.endsWith('/usePageNavigation')) return { usePageNavigation: () => ({ register() {}, goToPage() {}, restorePage() {} }) };
      if (path.endsWith('/documentCloser')) return { useDocumentCloser() {} };
      if (path.endsWith('/externalRename')) return { useExternalRename() {} };
      if (path.endsWith('/PdfPageScroller')) return { PdfPageScroller: 'scroller', PdfThumb: 'thumb', typicalWidth: () => 595 };
      if (path.endsWith('/PdfDialog')) return { PdfDialog: 'dialog', PdfPlayLayer: 'play' };
      if (path.endsWith('/teamShare')) return { isShareableFileId: () => false };
      if (['lucide-react', './PdfPrintDialog', './pdfRaster', '../../components/SuiteLogo', '../../components/WatermarkDialog', '../../lib/accountSnapshots', '../../lib/watermark'].includes(path)) return stubs;
      if (path.endsWith('.css')) return {};
      return require(resolve('src/editors/pdf', path));
    },
  });
  const props = { meta: { id: 'pdf', name: 'a.pdf', size: 1 }, content: { kind: 'pdf', pageCount: 3, pdfDataUrl: 'data:application/pdf;base64,JVBERi0xLjQ=', comments: [{ id: 'moi', text: 'moi' }] }, onSave: async (_: unknown, content: unknown) => { saves.push(content); return true; }, onRename() {}, onBack() {}, onOpenFile() {} };
  const nodes = (tree: any): Node[] => !tree || typeof tree !== 'object' ? [] : Array.isArray(tree) ? tree.flatMap(nodes) : [tree, ...nodes(tree.props?.children)];
  const find = (match: (node: Node) => boolean) => { index = 0; return nodes(module.exports.default(props)).find(match)?.props; };
  return { titled: (title: string) => find((node) => node.props?.title === title), button: (text: string) => find((node) => node.type === 'button' && node.props?.children === text), toasts, saves };
}

test('a saved PDF version can be restored and the restore can be undone', async () => {
  const old = 'data:application/pdf;base64,JVBERi0xLjc=';
  const editor = openEditor({ id: 'v', label: 'Bản cũ', timestamp: 1, content: { kind: 'pdf', pageCount: 2, pdfDataUrl: old, comments: [{ id: 'cu', text: 'cu' }] } });
  await editor.titled('Lịch sử phiên bản')!.onClick();
  editor.button('Khôi phục')!.onClick();
  await editor.titled('Lưu chính thức')!.onClick();
  assert.deepEqual([editor.saves[0].pdfDataUrl, editor.saves[0].pageCount, editor.saves[0].comments[0].id], [old, 2, 'cu']);
  assert.equal(editor.toasts[0], 'Đã khôi phục phiên bản đã chọn');
  editor.titled('Hoàn tác (Ctrl+Z)')!.onClick();
  await editor.titled('Lưu chính thức')!.onClick();
  assert.deepEqual([editor.saves[1].pdfDataUrl, editor.saves[1].pageCount, editor.saves[1].comments[0].id], ['data:application/pdf;base64,JVBERi0xLjQ=', 3, 'moi']);
});

test('a damaged PDF version is reported and the open file is kept', async () => {
  for (const content of [undefined, { kind: 'doc' }, { kind: 'pdf', pageCount: 1, pdfDataUrl: 'data:application/pdf;base64,aGVsbG8=' }, { kind: 'pdf', pageCount: 1, pdfDataUrl: 'data:application/pdf;base64,@@' }]) {
    const editor = openEditor({ id: 'v', label: 'Bản cũ', timestamp: 1, content });
    await editor.titled('Lịch sử phiên bản')!.onClick();
    editor.button('Khôi phục')!.onClick();
    assert.deepEqual(editor.toasts, ['Chưa khôi phục được mốc này. Nội dung đang soạn vẫn được giữ nguyên.']);
    await editor.titled('Lưu chính thức')!.onClick();
    assert.equal(editor.saves[0].pdfDataUrl, 'data:application/pdf;base64,JVBERi0xLjQ=');
  }
});

test('arrow keys and page keys turn the page while presenting', () => {
  const steps: number[] = [];
  let listener: ((event: Record<string, unknown>) => void) | undefined;
  const module = { exports: {} as { PdfPlayLayer: (props: object) => unknown } };
  runInNewContext(transformSync(readFileSync(resolve('src/editors/pdf/PdfDialog.tsx'), 'utf8'), { loader: 'tsx', format: 'cjs', jsx: 'automatic' }).code, {
    module, exports: module.exports, window: { addEventListener: (_: string, run: typeof listener) => { listener = run; }, removeEventListener() {} },
    require: (path: string) => path === 'react' ? { useEffect: (run: () => void) => run(), useRef: (current: unknown) => ({ current }) } : path.endsWith('useDialogKeys') ? { useDialogKeys: () => ({}) } : { jsx() {}, jsxs() {}, X: 'x' },
  });
  module.exports.PdfPlayLayer({ onClose() {}, onStep: (pages: number) => steps.push(pages) });
  for (const key of ['ArrowRight', 'PageDown', 'ArrowLeft', 'PageUp', 'a']) listener!({ key, preventDefault() {} });
  listener!({ key: 'ArrowRight', altKey: true, preventDefault() {} });
  assert.deepEqual(steps, [1, 1, -1, -1]);
});
