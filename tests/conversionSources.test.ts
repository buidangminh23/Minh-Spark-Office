import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import test from 'node:test';
import { DOMParser, XMLSerializer } from '@xmldom/xmldom';
import JSZip from 'jszip';
import * as XLSX from 'xlsx';
import type { JSONContent } from '@tiptap/react';
import { convertFile } from '../src/lib/fileConversion.ts';
import { resolveConversionSource } from '../src/lib/conversionSource.ts';
import { mhtmlToHtml } from '../src/lib/mhtmlDocument.ts';
import { convertOfficeFile, exportConversionDocument } from '../src/lib/officeConversion.ts';
import { validatedImageCopy } from '../src/lib/mediaConversionImage.ts';
import { openOfficeLayoutSession, type OfficeLayoutSession } from '../src/lib/officeLayoutSession.ts';
import { readSlideOutline } from '../src/lib/slideConversionOutline.ts';
import { inferDelimitedRows } from '../src/lib/delimitedTable.ts';
import { exportPptx, jsonToText } from '../src/lib/docOtherFormats.ts';
import { markNumberedParagraphs } from '../src/lib/docxConversionNumbers.ts';
import { conversionDocumentHtml } from '../src/lib/officeConversionDocument.ts';
import { layoutConversionPages } from '../src/lib/officeConversionLayout.ts';
import { readSpreadsheet } from '../src/lib/xlsxCodec.ts';
import { readWithSheetJs } from '../src/lib/sheetJsReader.ts';

Object.assign(globalThis, { DOMParser, XMLSerializer });
registerHooks({
  resolve: (specifier, context, next) => (specifier.endsWith('.ttf?url') ? { url: `data:text/javascript,export default ${encodeURIComponent(JSON.stringify(`font:${specifier.slice(0, -4)}`))}`, shortCircuit: true } : next(specifier, context)),
});

async function withPageCanvas<T>(run: () => Promise<T>): Promise<{ result: T; painted: { text: string; font: string; color: string; x: number }[]; fills: string[] }> {
  const painted: { text: string; font: string; color: string; x: number }[] = [];
  const fills: string[] = [];
  const pixel = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aV1kAAAAASUVORK5CYII=', 'base64');
  const context = {
    font: '', fillStyle: '', scale() {}, setTransform() {}, strokeRect() {}, drawImage() {},
    measureText: (text: string) => ({ width: text.length * 7, actualBoundingBoxLeft: 0, actualBoundingBoxRight: text.length * 7, actualBoundingBoxAscent: 9, actualBoundingBoxDescent: 3 }),
    fillRect() { fills.push(this.fillStyle.toUpperCase()); },
    fillText(text: string, x: number) { painted.push({ text, font: this.font, color: this.fillStyle.toUpperCase(), x }); },
  };
  const canvas = () => ({ width: 0, height: 0, getContext: () => context, toBlob: (done: (blob: Blob) => void, type: string) => done(new Blob([pixel], { type })) });
  const nativeFetch = globalThis.fetch;
  Object.assign(globalThis, {
    document: { createElement: canvas },
    fetch: async (url: string) => new Response(readFileSync(new URL(`../node_modules/${url.slice(5)}`, import.meta.url))),
  });
  try { return { result: await run(), painted, fills }; }
  finally {
    delete (globalThis as { document?: unknown }).document;
    globalThis.fetch = nativeFetch;
  }
}

const HTML_TABLE = '<html><head><meta charset="utf-8"></head><body><table><tr><th>Mã</th><th>Số tiền</th><th>Ngày</th></tr><tr><td>00123</td><td>1.250.000</td><td>02/03/2026</td></tr></table></body></html>';
const SPREADSHEET_XML = '<?xml version="1.0"?><Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet" xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet"><Worksheet ss:Name="Kê khai"><Table><Row><Cell><Data ss:Type="String">00123</Data></Cell><Cell><Data ss:Type="Number">5</Data></Cell></Row></Table></Worksheet></Workbook>';
const MARCH_SECOND = 46083;

const refusingSession = { close() {}, render: () => Promise.reject(new Error('engine must not run')) } as unknown as OfficeLayoutSession;
const recordingSession = (output: BlobPart = 'engine output') => {
  const calls: string[] = [];
  const session = { close() {}, async render(file: File, _: unknown, target: string) { calls.push(`${file.name}>${target}`); return new Blob([output]); } } as unknown as OfficeLayoutSession;
  return { calls, session };
};
const firstSheet = async (blob: Blob) => { const book = XLSX.read(await blob.arrayBuffer(), { cellNF: true }); return book.Sheets[book.SheetNames[0]]; };
const workbook = (sheets: Record<string, XLSX.WorkSheet>, hidden: string[] = []) => {
  const book = XLSX.utils.book_new();
  for (const [name, sheet] of Object.entries(sheets)) XLSX.utils.book_append_sheet(book, sheet, name);
  book.Workbook = { Sheets: book.SheetNames.map((name) => ({ name, Hidden: hidden.includes(name) ? 1 : 0 })) };
  return new File([XLSX.write(book, { type: 'array', bookType: 'xlsx' })], 'Book.xlsx');
};
const json = async (file: File) => JSON.parse(await (await convertFile(file, 'json')).files[0].blob.text());
async function wordPackage() {
  const zip = new JSZip();
  zip.file('[Content_Types].xml', '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>');
  zip.file('word/document.xml', '<w:document/>');
  return zip.generateAsync({ type: 'uint8array' });
}

test('web, text and XML tables saved as .xls become a workbook without the layout engine', async () => {
  for (const [content, name] of [[HTML_TABLE, 'tax.xls'], ['Mã\tSố tiền\tNgày\n00123\t1250000\t02/03/2026\n', 'tax.xls'], [HTML_TABLE, 'tax.xlt'], [HTML_TABLE, 'tax.xlshtml']]) {
    const { files } = await convertFile(new File([content], name), 'xlsx', { layoutSession: refusingSession });
    const sheet = await firstSheet(files[0].blob);
    assert.equal(files[0].name, 'tax.xlsx');
    assert.deepEqual([sheet.A2.v, sheet.B2.v, sheet.C2.v], ['00123', 1250000, MARCH_SECOND], name);
    assert.match(XLSX.SSF.format(sheet.C2.z!, sheet.C2.v), /^02\/03\/2026$/);
  }
  const xml = await convertFile(new File([SPREADSHEET_XML], 'tax.xls'), 'xlsx', { layoutSession: refusingSession });
  assert.deepEqual([(await firstSheet(xml.files[0].blob)).A1.v, (await firstSheet(xml.files[0].blob)).B1.v], ['00123', 5]);
  assert.ok(xml.warnings.some((warning) => warning.includes('XML') && warning.includes('XLS')));
});

test('the layout engine only receives a normalised workbook, and unreadable .xls content is refused at once', async () => {
  for (const content of [HTML_TABLE, SPREADSHEET_XML]) {
    const { calls, session } = recordingSession();
    await convertFile(new File([content], 'tax.xls'), 'pdf', { layoutSession: session });
    assert.deepEqual(calls, ['tax.xlsx>pdf']);
  }
  await assert.rejects(convertFile(new File([new Uint8Array([1, 0, 7, 0, 9, 0, 200, 0, 1, 1, 1])], 'junk.xls'), 'pdf', { layoutSession: refusingSession }), /không khớp với định dạng XLS/);
  await assert.rejects(convertFile(new File(['<html xmlns:x="urn:schemas-microsoft-com:office:excel"><frameset rows="*"></frameset></html>'], 'frames.xls'), 'pdf', { layoutSession: refusingSession }), /trang khung/);
});

test('HTML saved as .xls keeps day-first dates and leading zeros when read', async () => {
  const book = await readWithSheetJs(XLSX, new TextEncoder().encode(HTML_TABLE).buffer as ArrayBuffer, 'xls', {});
  const sheet = book.Sheets[book.SheetNames[0]];
  assert.deepEqual([sheet.A2.t, sheet.A2.v], ['s', '00123']);
  assert.deepEqual([sheet.C2.t, sheet.C2.v, sheet.C2.w], ['n', MARCH_SECOND, '02/03/2026']);
  const csv = await convertFile(new File([HTML_TABLE], 'tax.xls'), 'csv');
  assert.match(await csv.files[0].blob.text(), /00123,1\.250\.000,02\/03\/2026/);
});

test('files are routed by their content when the extension is wrong', async () => {
  const docx = await wordPackage();
  const resolved = await resolveConversionSource(new File([docx], 'wrong.xlsx'));
  assert.equal(resolved.file.name, 'wrong.docx');
  assert.match(resolved.notice!, /DOCX.*XLSX/);
  assert.equal((await resolveConversionSource(new File([docx], 'wrong.doc'))).file.name, 'wrong.docx');
  assert.equal((await resolveConversionSource(new File([docx], 'right.docx'))).notice, undefined);
  assert.equal((await resolveConversionSource(workbook({ A: XLSX.utils.aoa_to_sheet([[1]]) }))).file.name, 'Book.xlsx');
  assert.equal((await resolveConversionSource(new File(['{\\rtf1 x}'], 'note.doc'))).file.name, 'note.rtf');
  const { calls, session } = recordingSession(docx);
  await convertFile(new File(['<html><body><p>Xin chào</p></body></html>'], 'page.doc'), 'odt', { layoutSession: session });
  assert.deepEqual(calls, ['page.doc>docx', 'page.docx>odt']);
});

test('MHTML documents hand over their HTML page with embedded pictures instead of the raw message', async () => {
  const message = ['MIME-Version: 1.0', 'Content-Type: multipart/related;', ' boundary="b"', '', '--b', 'Content-Type: text/html; charset="utf-8"', 'Content-Transfer-Encoding: quoted-printable', 'Content-Location: file:///C:/x/page.htm', '',
    '<html><body><p>Ch=C3=A0o =', 'b=E1=BA=A1n</p><img src=3D"image001.png"></body></html>', '--b', 'Content-Type: image/png', 'Content-Transfer-Encoding: base64', 'Content-Location: file:///C:/x/image001.png', '', 'AQID', '--b--', ''].join('\r\n');
  const html = mhtmlToHtml(new TextEncoder().encode(message));
  assert.equal(html, '<html><body><p>Chào bạn</p><img src="data:image/png;base64,AQID"></body></html>');
  const source = await resolveConversionSource(new File([message], 'mail.doc'));
  assert.equal(source.markup, 'html');
  assert.doesNotMatch(await source.file.text(), /MIME-Version/);
});

test('a timed out or closed layout window does not fail the rest of the batch', async (t) => {
  const windows: { restarts: number; hang: boolean; close: () => void }[] = [];
  const open = (url: string) => {
    const channel = new BroadcastChannel(`office-layout-${url.split('#')[1]}`);
    const state = { restarts: 0, hang: windows.length === 0, close: () => { channel.postMessage({ type: 'closed' }); channel.close(); } };
    windows.push(state);
    let page = crypto.randomUUID();
    channel.onmessage = ({ data }: any) => {
      if (data.type === 'restart') { state.restarts += 1; state.hang = false; page = crypto.randomUUID(); setTimeout(() => channel.postMessage({ type: 'ready', page }), 5); }
      if (data.type === 'close') channel.close();
      if (data.type === 'render' && !state.hang) channel.postMessage({ type: 'result', id: data.id, blob: new Blob([data.file.name]) });
    };
    channel.postMessage({ type: 'ready', page });
    return {};
  };
  const quickTimeout = ((callback: () => void, delay: number) => setTimeout(callback, delay === 240_000 ? 50 : delay)) as typeof setTimeout;
  const post = BroadcastChannel.prototype.postMessage;
  const before = globalThis.window;
  Object.assign(globalThis, { window: { open, setTimeout: quickTimeout, setInterval, addEventListener() {}, removeEventListener() {} } });
  t.after(() => { globalThis.window = before; BroadcastChannel.prototype.postMessage = post; });
  BroadcastChannel.prototype.postMessage = function (message: any) { post.call(this, message?.file ? { ...message, file: { name: message.file.name } } : message); };
  const session = openOfficeLayoutSession();
  await assert.rejects(session.render(new File(['a'], 'slow.xls'), {}), /mất quá nhiều thời gian/);
  assert.equal(await (await session.render(new File(['b'], 'next.docx'), {})).text(), 'next.docx');
  assert.deepEqual([windows.length, windows[0].restarts], [1, 1]);
  windows[0].close();
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(await (await session.render(new File(['c'], 'last.docx'), {})).text(), 'last.docx');
  assert.equal(windows.length, 2);
  session.close();
  await assert.rejects(session.render(new File(['d'], 'late.docx'), {}));
  assert.equal(windows.length, 2);
});

test('JSON export writes ISO dates and times, and JSON import keeps every number that survives', async () => {
  const sheet: XLSX.WorkSheet = { '!ref': 'A1:F1', A1: { t: 'n', v: MARCH_SECOND, z: 'dd/mm/yyyy' }, B1: { t: 'n', v: 46037.5, z: 'dd/mm/yyyy hh:mm' }, C1: { t: 'n', v: 0.3541666666666667, z: 'hh:mm' }, D1: { t: 'n', v: 1.25, z: '[h]:mm' }, E1: { t: 'n', v: 0.3541666666666667 }, F1: { t: 's', v: '00123' } };
  assert.deepEqual(await json(workbook({ Data: sheet })), [['2026-03-02', '2026-01-15T12:00:00', '08:30:00', '30:00', 0.3541666666666667, '00123']]);
  const { files } = await convertFile(new File(['[[0.3541666666666667,1000000000000000,1.50,1e-7,12345678901234567890,-0.0]]'], 'n.json'), 'xlsx');
  const row = await firstSheet(files[0].blob);
  assert.deepEqual(['A1', 'B1', 'C1', 'D1', 'E1'].map((key) => row[key].v), [0.3541666666666667, 1000000000000000, 1.5, 1e-7, '12345678901234567890']);
});

test('task lists put each item on its own row with its state', async () => {
  const item = (text: string, checked: boolean): JSONContent => ({ type: 'taskItem', attrs: { checked }, content: [{ type: 'paragraph', content: [{ type: 'text', text }] }] });
  const { files } = await exportConversionDocument({ type: 'doc', content: [{ type: 'taskList', content: [item('xong', true), item('chưa', false)] }] }, 'List', 'json', [], {});
  assert.deepEqual(JSON.parse(await files[0].blob.text()), [['Nội dung'], ['☑ xong'], ['☐ chưa']]);
});

test('document tables and CSV sources export typed values but keep codes as text', async () => {
  const cell = (text: string): JSONContent => ({ type: 'tableCell', content: [{ type: 'paragraph', content: text ? [{ type: 'text', text }] : [] }] });
  const row = (...values: string[]): JSONContent => ({ type: 'tableRow', content: values.map(cell) });
  const table: JSONContent = { type: 'table', content: [row('Mã', 'Số', 'Ngày', 'ĐT', 'Số dài'), row('00123', '1.250.000', '02/03/2026', '0912345678', '12345678901234567890')] };
  const sheet = await firstSheet((await exportConversionDocument({ type: 'doc', content: [table] }, 'T', 'xlsx', [], {})).files[0].blob);
  assert.deepEqual(['A2', 'B2', 'C2', 'D2', 'E2'].map((key) => sheet[key].v), ['00123', 1250000, MARCH_SECOND, '0912345678', '12345678901234567890']);
  assert.equal(sheet.C2.z, 'dd/mm/yyyy');
  const rows = JSON.parse(await (await exportConversionDocument({ type: 'doc', content: [table] }, 'T', 'json', [], {})).files[0].blob.text());
  assert.deepEqual(rows[1], ['00123', 1250000, '2026-03-02', '0912345678', '12345678901234567890']);
  const csv = () => new File(['Mã,Số,Ngày,ĐT\n00123,-5,31/12/2026,0912345678\n'], 'Kê khai.csv');
  assert.deepEqual((await json(csv()))[1], ['00123', -5, '2026-12-31', '0912345678']);
  assert.match(await (await convertFile(csv(), 'xml')).files[0].blob.text(), /<Data ss:Type="Number">-5<\/Data>/);
  assert.match(await (await convertFile(csv(), 'slk')).files[0].blob.text(), /K-5/);
  assert.match(await (await convertFile(csv(), 'dif')).files[0].blob.text(), /0,-5/);
  assert.match(await (await convertFile(csv(), 'tsv')).files[0].blob.text(), /00123\t-5\t31\/12\/2026\t0912345678/);
});

test('hidden sheets and slides are exported with a notice', async () => {
  const file = workbook({ Hiện: XLSX.utils.aoa_to_sheet([[1]]), Ẩn: XLSX.utils.aoa_to_sheet([[2]]) }, ['Ẩn']);
  for (const target of ['csv', 'json', 'html', 'slk']) {
    const { files, warnings } = await convertOfficeFile(file, target);
    assert.ok(files.length);
    assert.ok(warnings.some((warning) => /trang tính đang ẩn.*Ẩn/.test(warning)), target);
  }
  assert.ok(!(await convertOfficeFile(file, 'ods')).warnings.some((warning) => warning.includes('đang ẩn')));
  const zip = new JSZip();
  zip.file('ppt/presentation.xml', '<p:presentation><p:sldIdLst><p:sldId id="1" r:id="a"/><p:sldId id="2" r:id="b"/></p:sldIdLst></p:presentation>');
  zip.file('ppt/_rels/presentation.xml.rels', '<Relationships><Relationship Id="a" Target="slides/slide1.xml"/><Relationship Id="b" Target="slides/slide2.xml"/></Relationships>');
  zip.file('ppt/slides/slide1.xml', '<p:sld/>');
  zip.file('ppt/slides/slide2.xml', '<p:sld show="0"/>');
  const notices: string[] = [];
  await readSlideOutline(zip, { onWarning: (warning) => notices.push(warning) });
  assert.deepEqual(notices, ['Kết quả gồm cả trang chiếu đang ẩn trong tệp gốc: 2.']);
});

test('Numbers keeps clock times readable and DBF stores real dates', async () => {
  const sheet: XLSX.WorkSheet = { '!ref': 'A1:B2', A1: { t: 's', v: 'NGAY' }, B1: { t: 's', v: 'GIO' }, A2: { t: 'n', v: MARCH_SECOND, z: 'dd/mm/yyyy' }, B2: { t: 'n', v: 0.3541666666666667, z: 'hh:mm' } };
  const numbers = await convertFile(workbook({ Data: sheet }), 'numbers');
  assert.deepEqual(await json(new File([numbers.files[0].blob], 'Book.numbers')), [['NGAY', 'GIO'], ['2026-03-02', '08:30']]);
  const dbf = new Uint8Array(await (await convertFile(workbook({ Data: sheet }), 'dbf')).files[0].blob.arrayBuffer());
  assert.deepEqual([String.fromCharCode(dbf[32 + 11]), dbf[32 + 16]], ['D', 8]);
  assert.match(new TextDecoder().decode(dbf), /20260302/);
  const back = await convertFile(new File([dbf], 'd.dbf'), 'json');
  assert.equal(JSON.parse(await back.files[0].blob.text())[1][0], '2026-03-02');
});

test('a DIB file with a bitmap file header is accepted', async () => {
  const bytes = new Uint8Array(64);
  bytes.set([66, 77]);
  assert.equal((await validatedImageCopy(new File([bytes], 'a.dib'), 'dib', {})).size, 64);
  await assert.rejects(validatedImageCopy(new File([bytes.fill(7)], 'a.dib'), 'dib', {}), /DIB/);
});

test('CSV documents are headed with the file name', async () => {
  const { files } = await convertFile(new File(['a,b\n1,2\n'], 'Danh sách.csv'), 'html', { fidelity: 'editable' });
  const html = await files[0].blob.text();
  assert.match(html, /<h1>Danh sách<\/h1>/);
  assert.doesNotMatch(html, /Sheet1/);
});

test('the editor opens text, XML and packages saved as .xls by their content', async () => {
  const cells = async (content: BlobPart, name = 'tax.xls') => {
    const book = await readSpreadsheet(await new Blob([content]).arrayBuffer(), name);
    const sheet = book.sheets[book.sheetOrder[0]];
    return { book, sheet, values: Object.values(sheet.cellData).map((row) => Object.values(row).map((cell) => cell.v)) };
  };
  const table = [['Mã', 'Số tiền', 'Ngày'], ['00123', 1250000, MARCH_SECOND]];
  for (const text of ['Mã\tSố tiền\tNgày\n00123\t1250000\t02/03/2026\n', 'Mã,Số tiền,Ngày\n00123,1250000,02/03/2026\n', HTML_TABLE]) {
    const { book, sheet, values } = await cells(text);
    assert.deepEqual(values, table);
    assert.equal(book.name, 'tax');
    const style = sheet.cellData[1][2].s;
    assert.equal((typeof style === 'string' ? book.styles[style] : style)?.n?.pattern, 'dd/mm/yyyy');
  }
  const lateRoot = SPREADSHEET_XML.replace('<Workbook', `<!--${'x'.repeat(2000)}--><Workbook`);
  const utf16 = new Uint8Array(Uint16Array.from([0xfeff, ...[...SPREADSHEET_XML].map((char) => char.charCodeAt(0))]).buffer);
  for (const content of [SPREADSHEET_XML, lateRoot, utf16]) {
    const { sheet, values } = await cells(content, 'tax.xlt');
    assert.deepEqual([sheet.name, values], ['Kê khai', [['00123', 5]]]);
  }
  assert.deepEqual((await cells(await workbook({ Data: XLSX.utils.aoa_to_sheet([['007', 5]]) }).arrayBuffer())).values, [['007', 5]]);
  for (const content of [new Uint8Array([1, 0, 7, 0, 9, 0, 200, 0, 1, 1, 1]), '{\\rtf1 x}', '%PDF-1.7 x']) await assert.rejects(cells(content), /không khớp với định dạng XLS/);
});

test('ISO dates and times written to JSON return as real date cells, other text stays text', async () => {
  const source: XLSX.WorkSheet = { '!ref': 'A1:D2', A1: { t: 's', v: 'Ngày' }, B1: { t: 's', v: 'Lúc' }, C1: { t: 's', v: 'Giờ' }, D1: { t: 's', v: 'Tổng' }, A2: { t: 'n', v: MARCH_SECOND, z: 'dd/mm/yyyy' }, B2: { t: 'n', v: MARCH_SECOND + 0.6045717592592593, z: 'dd/mm/yyyy hh:mm:ss' }, C2: { t: 'n', v: 0.3541666666666667, z: 'hh:mm' }, D2: { t: 'n', v: 1.25, z: '[h]:mm' } };
  const exported = await convertFile(workbook({ Data: source }), 'json');
  const rows = JSON.parse(await exported.files[0].blob.text());
  assert.deepEqual(rows[1], ['2026-03-02', '2026-03-02T14:30:35', '08:30:00', '30:00']);
  const records = [Object.fromEntries(rows[0].map((key: string, index: number) => [key, rows[1][index]]))];
  for (const content of [rows, records]) {
    const sheet = await firstSheet((await convertFile(new File([JSON.stringify(content)], 'Book.json'), 'xlsx')).files[0].blob);
    assert.deepEqual([sheet.A2.t, sheet.A2.v, sheet.C2.t], ['n', MARCH_SECOND, 'n']);
    assert.ok(Math.abs((sheet.B2.v as number) - (source.B2.v as number)) < 1e-6);
    assert.ok(Math.abs((sheet.C2.v as number) - (source.C2.v as number)) < 1e-9);
    assert.deepEqual(['A2', 'B2', 'C2'].map((address) => XLSX.SSF.format(sheet[address].z!, sheet[address].v)), ['2026-03-02', '2026-03-02T14:30:35', '08:30:00']);
    assert.deepEqual([sheet.D2.t, sheet.D2.v], ['s', '30:00']);
    const csv = await (await convertFile(new File([JSON.stringify(content)], 'Book.json'), 'csv')).files[0].blob.text();
    assert.match(csv, /2026-03-02,2026-03-02T14:30:35,08:30:00,30:00/);
  }
  const plain = ['2026-02-31', '08:30', '24:00:00', '2026-03-02T14:30:35Z', '2026-03-02 14:30:35', '1899-12-31', '02/03/2026', '00123', 'x 2026-03-02'];
  const kept = await firstSheet((await convertFile(new File([JSON.stringify([plain])], 'Text.json'), 'xlsx')).files[0].blob);
  assert.deepEqual(plain.map((_, c) => { const cell = kept[XLSX.utils.encode_cell({ r: 0, c })]; return [cell.t, cell.v]; }), plain.map((text) => ['s', text]));
});

test('warnings raised while drawing PDF pages reach the conversion result', async () => {
  const content = { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Hợp đồng 契約' }] }] };
  const { result } = await withPageCanvas(() => exportConversionDocument(content, 'CJK', 'pdf', [], {}));
  assert.ok(result.warnings.some((warning) => warning.includes('vẽ dạng ảnh')));
  assert.ok(result.warnings.some((warning) => warning.includes('A4')));
});

test('Excel fonts, colours and alignment, theme colours included, are painted on PDF and image pages', async () => {
  const { default: ExcelJS } = await import('exceljs');
  const book = new ExcelJS.Workbook();
  const sheet = book.addWorksheet('Data');
  sheet.getCell('A1').value = 'Tiêu đề';
  sheet.getCell('A1').font = { bold: true, size: 18, name: 'Times New Roman', color: { argb: 'FFC00000' } };
  sheet.getCell('A1').fill = { type: 'pattern', pattern: 'solid', fgColor: { theme: 4 } as never };
  sheet.getCell('B1').value = 'Phải';
  sheet.getCell('B1').alignment = { horizontal: 'right' };
  sheet.getCell('C1').value = 'Trái';
  const zip = await JSZip.loadAsync(await book.xlsx.writeBuffer());
  zip.file('xl/worksheets/sheet1.xml', (await zip.file('xl/worksheets/sheet1.xml')!.async('string')).replace('</worksheet>', '<drawing r:id="rId1"/></worksheet>'));
  zip.file('xl/worksheets/_rels/sheet1.xml.rels', '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/drawing" Target="../drawings/drawing1.xml"/></Relationships>');
  zip.file('xl/drawings/drawing1.xml', '<wsDr xmlns="http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing"></wsDr>');
  zip.file('xl/drawings/_rels/drawing1.xml.rels', '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"/>');
  const file = new File([await zip.generateAsync({ type: 'arraybuffer' })], 'Book.xlsx');
  await assert.rejects(new ExcelJS.Workbook().xlsx.load(await file.arrayBuffer()));
  const { painted, fills } = await withPageCanvas(() => convertOfficeFile(file, 'png'));
  const find = (text: string) => painted.find((item) => item.text === text)!;
  assert.equal(find('Tiêu đề').color, '#C00000');
  assert.match(find('Tiêu đề').font, /700 24px .*serif/i);
  assert.ok(fills.some((fill) => /^#(?:4472C4|4F81BD)$/.test(fill)), fills.join());
  assert.ok(find('Phải').x - find('Tiêu đề').x > 100);
  assert.ok(find('Trái').x - find('Phải').x < 60);
});

test('table columns are measured with the cell font so dates and amounts stay on one line', () => {
  const cell = (value: string) => ({ type: 'tableCell', attrs: { colwidth: [60] }, content: [{ type: 'paragraph', content: [{ type: 'text', text: value, marks: [{ type: 'textStyle', attrs: { fontSize: '11pt' } }] }] }] });
  const table: JSONContent = { type: 'doc', content: [{ type: 'table', content: [{ type: 'tableRow', content: Array.from({ length: 8 }, () => cell('02/03/2026')) }] }] };
  const ops = [...layoutConversionPages(table, { measure: (value, style) => value.length * style.size * 0.55, imageSize: () => ({ width: 1, height: 1 }), pageHeight: 900, maxPages: 2 })].flat();
  assert.deepEqual(ops.filter((op) => op.kind === 'text').map((op) => op.text), Array(8).fill('02/03/2026'));
});

test('PowerPoint export keeps links in titles, paragraphs, lists and tables', async () => {
  const text = (value: string, href?: string) => ({ type: 'text', text: value, ...(href && { marks: [{ type: 'link', attrs: { href } }] }) });
  const paragraph = (...content: JSONContent[]) => ({ type: 'paragraph', content });
  const page = { size: 'A4' as const, orientation: 'portrait' as const, margins: { top: 72, right: 72, bottom: 72, left: 72 }, header: '', footer: '', pageNumbers: true };
  const blob = await exportPptx({ type: 'doc', content: [
    { type: 'heading', attrs: { level: 1 }, content: [text('Trang ', undefined), text('chủ', 'https://example.org/title')] },
    paragraph(text('Xem '), text('hồ sơ', 'https://example.org/a?x=1&y=2'), text(' và '), text('mục', '#muc'), text('.')),
    { type: 'bulletList', content: [{ type: 'listItem', content: [paragraph(text('Thư', 'mailto:a@example.org'))] }] },
    { type: 'table', content: [{ type: 'tableRow', content: [{ type: 'tableCell', content: [paragraph(text('Ô '), text('liên kết', 'https://example.org/cell'))] }] }] },
  ] }, page, 'Deck');
  const zip = await JSZip.loadAsync(await blob.arrayBuffer());
  const read = async (pattern: RegExp) => (await Promise.all(Object.keys(zip.files).filter((path) => pattern.test(path)).map((path) => zip.file(path)!.async('string')))).join('');
  const rels = await read(/^ppt\/slides\/_rels\/.+\.rels$/);
  for (const target of ['https://example.org/title', 'https://example.org/a?x=1&amp;y=2', 'mailto:a@example.org', 'https://example.org/cell']) assert.ok(rels.includes(`Target="${target}"`), target);
  assert.doesNotMatch(rels, /#muc/);
  const slides = await read(/^ppt\/slides\/slide\d+\.xml$/);
  const lines = [...slides.matchAll(/<a:p>.*?<\/a:p>/gs)].map(([line]) => [...line.matchAll(/<a:t>([^<]*)<\/a:t>/g)].map(([, value]) => value).join(''));
  for (const line of ['Trang chủ', 'Xem hồ sơ và mục.', 'Thư', 'Ô liên kết']) assert.ok(lines.includes(line), `${line}: ${lines.join('|')}`);
});

test('Word multilevel numbers keep their format, restarts and heading labels', async () => {
  const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
  const level = (index: number, format: string, label: string, style = '') => `<w:lvl w:ilvl="${index}"><w:start w:val="1"/><w:numFmt w:val="${format}"/>${style && `<w:pStyle w:val="${style}"/>`}<w:lvlText w:val="${label}"/></w:lvl>`;
  const item = (text: string, at: number, id = 1) => `<w:p><w:pPr><w:numPr><w:ilvl w:val="${at}"/><w:numId w:val="${id}"/></w:numPr></w:pPr><w:r><w:t>${text}</w:t></w:r></w:p>`;
  const zip = new JSZip();
  const source = `<w:document ${W}><w:body>${item('Chương', 0)}${item('Mục', 1)}${item('ý', 2)}${item('Mục', 1)}${item('Chương', 0)}${item('Mục', 1)}${item('Lại', 0, 2)}<w:p><w:pPr><w:pStyle w:val="H2"/></w:pPr><w:r><w:t>Đầu mục</w:t></w:r></w:p><w:p><w:r><w:t>Thường</w:t></w:r></w:p></w:body></w:document>`;
  zip.file('word/document.xml', source);
  zip.file('word/numbering.xml', `<w:numbering ${W}><w:abstractNum w:abstractNumId="7">${level(0, 'upperRoman', '%1.')}${level(1, 'decimal', '%1.%2.')}${level(2, 'lowerLetter', '%3)')}</w:abstractNum><w:abstractNum w:abstractNumId="8">${level(0, 'decimal', 'Điều %1.')}${level(1, 'decimal', '%1.%2', 'H2')}</w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="7"/></w:num><w:num w:numId="2"><w:abstractNumId w:val="7"/><w:lvlOverride w:ilvl="0"><w:startOverride w:val="1"/></w:lvlOverride></w:num><w:num w:numId="3"><w:abstractNumId w:val="8"/></w:num></w:numbering>`);
  zip.file('word/styles.xml', `<w:styles ${W}><w:style w:styleId="H2"><w:pPr><w:numPr><w:numId w:val="3"/></w:numPr></w:pPr></w:style></w:styles>`);
  const marked = (await markNumberedParagraphs(zip))!;
  assert.deepEqual(marked.numbers.map(({ label }) => label), ['I.', 'I.1.', 'a)', 'I.2.', 'II.', 'II.1.', 'I.', '1.1']);
  assert.equal(await zip.file('word/document.xml')!.async('string'), source);
  assert.equal((await (await JSZip.loadAsync(marked.buffer)).file('word/document.xml')!.async('string')).split('office23-number-').length, 9);
  const paragraph = (value: string) => ({ type: 'paragraph', content: [{ type: 'text', text: value }] });
  const list: JSONContent = { type: 'doc', content: [{ type: 'orderedList', attrs: { listStyle: 'upper-roman' }, content: [{ type: 'listItem', attrs: { marker: 'I.' }, content: [paragraph('Chương'), { type: 'orderedList', content: [{ type: 'listItem', attrs: { marker: 'I.1.' }, content: [paragraph('Mục')] }] }] }] }] };
  assert.equal(jsonToText(list), 'I. Chương\n   I.1. Mục\n');
  assert.match(conversionDocumentHtml(list, 'T'), /<li data-marker="I\.1\." style="list-style-type:&#39;I\.1\. &#39;">/);
  const ops = [...layoutConversionPages(list, { measure: (value) => value.length * 7, imageSize: () => ({ width: 1, height: 1 }), pageHeight: 900, maxPages: 2 })].flat();
  assert.deepEqual(ops.map((op) => (op.kind === 'text' ? op.text : '')), ['I.', 'Chương', 'I.1.', 'Mục']);
});

const decimalTable = [['Mục', 'Hệ số', 'Khối lượng', 'Đơn giá', 'Lẻ'], ['1.1', '0,5', '1,25', '1.250.000', '12,345'], ['1.2', '0,125', '1,125', '980.000', '0,5'], ['1.10', '0,250', '12,5', '1.250,5', '1.234,5']];
const decimalValues = [['1.1', 0.5, 1.25, 1250000, 12.345], ['1.2', 0.125, 1.125, 980000, 0.5], ['1.10', 0.25, 12.5, 1250.5, 1234.5]];

test('document tables and CSV files keep decimal commas and item numbers in Excel and JSON', async () => {
  const document: JSONContent = { type: 'doc', content: [{ type: 'table', content: decimalTable.map((row) => ({ type: 'tableRow', content: row.map((value) => ({ type: 'tableCell', content: [{ type: 'paragraph', content: [{ type: 'text', text: value }] }] })) })) }] };
  const csv = new File([decimalTable.map((row) => row.map((value) => `"${value}"`).join(',')).join('\r\n')], 'bang.csv');
  const { exportDocumentSpreadsheet } = await import('../src/lib/documentSpreadsheet.ts');
  const fromDocument = JSON.parse(await (await exportDocumentSpreadsheet(document, 'a', 'json', [], {})).files[0].blob.text());
  assert.deepEqual(fromDocument.slice(1), decimalValues);
  assert.deepEqual((await json(csv)).slice(1), decimalValues);
  const { default: ExcelJS } = await import('exceljs');
  for (const blob of [(await exportDocumentSpreadsheet(document, 'a', 'xlsx', [], {})).files[0].blob, (await convertFile(csv, 'xlsx')).files[0].blob]) {
    const book = new ExcelJS.Workbook();
    await book.xlsx.load(await blob.arrayBuffer());
    const sheet = book.worksheets[0];
    assert.deepEqual([2, 3, 4].map((row) => [1, 2, 3, 4, 5].map((column) => sheet.getCell(row, column).value)), decimalValues);
    assert.deepEqual([2, 3, 4].map((row) => sheet.getCell(row, 2).numFmt), ['0.0', '0.000', '0.000']);
  }
});

test('an ambiguous or unfaithful number stays exactly as written', () => {
  const text = (...values: string[]) => inferDelimitedRows(values.map((value) => [value]), 1).forEach(([cell], index) => assert.deepEqual(cell, { kind: 'text', value: values[index] }));
  text('1,125', '12,345');
  text('1.250', '3.400');
  text('1 234');
  text('Mã', '1 234 567');
  text('Đánh giá', '1.250');
  text('Đơn giá (USD)', '1.250');
  text('Đơn giá', '1,500');
  text('1.9', '1.10', '1.11');
  text('1.1.1', '2.5');
  text('1.10');
  text('1E5', '1e3', '-0', '+5', '007', '0912345678', '1.234,56,7', '12345678901234567890');
});

test('price columns, money headers and space groups are read as numbers', () => {
  const values = (...texts: string[]) => inferDelimitedRows(texts.map((value) => [value]), 1).map(([cell]) => cell.value);
  assert.deepEqual(values('250.000', '85.000', '120.000'), [250000, 85000, 120000]);
  assert.deepEqual(values('Cỡ', '12.500', '85.000'), ['Cỡ', 12500, 85000]);
  assert.deepEqual(values('Cỡ', '12.500', '0.125'), ['Cỡ', 12.5, 0.125]);
  for (const header of ['Đơn giá', 'Thành tiền', 'Số tiền (đ)', 'Tổng (VNĐ)', 'don_gia']) assert.deepEqual(values(header, '1.250', '0', '3.400'), [header, 1250, 0, 3400]);
  assert.deepEqual(values('Chi phí', '1.250 đ', '3.450'), ['Chi phí', '1.250 đ', 3450]);
  for (const header of ['Price', 'Total ($)', 'Đơn giá (USD)']) assert.deepEqual(values(header, '1,500', '20'), [header, 1500, 20]);
  assert.deepEqual(values('1 234 567', '1\u00a0234\u00a0567,50', '950 000'), [1234567, 1234567.5, 950000]);
  assert.deepEqual(values('Giá hợp đồng', '1,500'), ['Giá hợp đồng', '1,500']);
  assert.deepEqual(values('Số hợp đồng', '1.250'), ['Số hợp đồng', '1.250']);
});

test('a numeric column left as text is named in the conversion warnings', async () => {
  const { exportDocumentSpreadsheet } = await import('../src/lib/documentSpreadsheet.ts');
  const { default: en } = await import('../src/lib/i18n/en.json', { with: { type: 'json' } });
  const grid = [['Mục', 'Khối lượng', 'Đơn giá'], ['1.9', '1,500', '250.000'], ['1.10', '12,345', '85.000']];
  const notice = 'Cột “Khối lượng” được giữ dạng chữ vì số có thể đọc theo hai cách (ví dụ 1,500 là 1500 hay 1,5). Hãy kiểm tra trước khi tính tổng.';
  const document: JSONContent = { type: 'doc', content: [{ type: 'table', content: grid.map((row) => ({ type: 'tableRow', content: row.map((value) => ({ type: 'tableCell', content: [{ type: 'paragraph', content: [{ type: 'text', text: value }] }] })) })) }] };
  const lines = (separator: string) => grid.map((row) => row.join(separator)).join('\n');
  for (const target of ['xlsx', 'json'] as const) {
    const warnings: string[] = [];
    await exportDocumentSpreadsheet(document, 'a', target, warnings, {});
    assert.ok(warnings.includes(notice), target);
    assert.ok((await convertFile(new File([lines(';')], 'a.csv'), target)).warnings.includes(notice), target);
  }
  assert.ok((await convertFile(new File([lines('\t')], 'a.xls'), 'json')).warnings.includes(notice));
  assert.ok(!(await convertFile(new File([lines(';')], 'a.csv'), 'tsv')).warnings.includes(notice));
  assert.ok(notice.replace('“Khối lượng”', '{0}') in en);
});

test('random Vietnamese and English columns never change a value', async () => {
  const { SSF } = await import('xlsx');
  let seed = 42;
  const random = (limit: number) => { seed = (seed * 1103515245 + 12345) % 2147483648; return Math.floor(seed / 2147483648 * limit); };
  const looksLikePrices = (sources: string[]) => sources.every((source) => /^-?[1-9]\d{0,2}(\.\d{3})+$/.test(source)) && sources.filter((source) => source.endsWith('000')).length * 2 >= sources.length && sources.some((source) => /^-?\d\d/.test(source));
  let numbers = 0;
  for (let round = 0; round < 6000; round++) {
    const decimal = random(2) ? ',' : '.';
    const group = random(5) ? (decimal === ',' ? '.' : ',') : [' ', '\u00a0'][random(2)];
    const header = random(3) ? 'Cỡ' : decimal === ',' ? ['Đơn giá', 'Thành tiền (VNĐ)'][random(2)] : ['Unit price', 'Total ($)'][random(2)];
    const prices = decimal === ',' && group === '.' && !random(4);
    const grouped = prices || random(3) > 0;
    const mostDecimals = prices ? 0 : random(5);
    const cells = Array.from({ length: 1 + random(6) }, () => {
      const whole = prices ? String((10 + random(9000)) * 1000) : String(random(10 ** (1 + random(8))));
      const places = mostDecimals && random(mostDecimals + 1);
      const fraction = Array.from({ length: places }, () => random(10)).join('');
      const sign = prices || random(6) ? '' : '-';
      const shown = grouped ? whole.replace(/\B(?=(\d{3})+$)/g, group) : whole;
      return { source: `${sign}${shown}${fraction && decimal + fraction}${prices || random(12) ? '' : '%'}`, value: Number(`${sign}${whole}${fraction && `.${fraction}`}`) };
    });
    const sources = cells.map(({ source }) => source);
    const asPrices = looksLikePrices(sources);
    inferDelimitedRows([header, ...sources].map((source) => [source]), 1).slice(1).forEach(([cell], index) => {
      const { source } = cells[index];
      const value = asPrices ? Number(source.replaceAll('.', '')) : cells[index].value;
      const context = JSON.stringify({ header, sources, source, cell });
      if (cell.kind === 'text') {
        assert.ok(!prices, context);
        return assert.equal(cell.value, source);
      }
      assert.ok(cell.kind === 'number', context);
      numbers += 1;
      assert.ok(Math.abs(cell.value - (source.endsWith('%') ? value / 100 : value)) <= Math.abs(value) * 1e-14, context);
      const [point, comma] = asPrices ? [',', '.'] : [decimal, group];
      const shown = String(SSF.format(cell.format ?? 'General', cell.value)).replace(/[.,]/g, (mark) => (mark === '.' ? point : comma));
      assert.equal(shown, source, context);
    });
  }
  assert.ok(numbers > 14000, String(numbers));
});

test('PowerPoint export keeps soft breaks inside a paragraph and turns heading links into slide jumps', async () => {
  const text = (value: string, href?: string) => ({ type: 'text', text: value, ...(href && { marks: [{ type: 'link', attrs: { href } }] }) });
  const paragraph = (...content: JSONContent[]) => ({ type: 'paragraph', content });
  const broken = paragraph(text('one'), { type: 'hardBreak' }, text('two '), text('LINK', 'https://example.org/x'), text(' three'));
  const heading = (value: string, ...content: JSONContent[]) => ({ type: 'heading', attrs: { level: 1 }, content: [...content, text(value)] });
  const page = { size: 'A4' as const, orientation: 'portrait' as const, margins: { top: 72, right: 72, bottom: 72, left: 72 }, header: '', footer: '', pageNumbers: true };
  const rows = Array.from({ length: 40 }, (_, index) => ({ type: 'tableRow', content: [{ type: 'tableCell', content: [index ? paragraph(text(`Dòng ${index}`)) : broken] }] }));
  const blob = await exportPptx({ type: 'doc', content: [
    heading('Mở đầu'), broken, paragraph(text('Tới bảng', '#bm-bang'), text(' và '), text('phần cuối', '#phan-cuoi'), text(' và '), text('không có', '#mat')),
    heading('Bảng', { type: 'bookmark', attrs: { name: 'bang' } }), { type: 'table', content: rows },
    heading('Phần cuối'), paragraph(text('Hết')),
  ] }, page, 'Deck');
  const zip = await JSZip.loadAsync(await blob.arrayBuffer());
  const slide = async (index: number) => zip.file(`ppt/slides/slide${index}.xml`)!.async('string');
  const paragraphs = (xml: string) => [...xml.matchAll(/<a:p>.*?<\/a:p>/gs)].map(([line]) => [...line.matchAll(/<a:t>([^<]*)<\/a:t>|<a:br\/>/g)].map(([, value]) => value ?? '|').join(''));
  assert.deepEqual(paragraphs(await slide(2)).slice(0, 3), ['Mở đầu', 'one|two LINK three', 'Tới bảng và phần cuối và không có']);
  const table = paragraphs(await slide(3));
  assert.ok(table.includes('one') && table.includes('two LINK three'), table.join('/'));
  const last = Object.keys(zip.files).filter((path) => /^ppt\/slides\/slide\d+\.xml$/.test(path)).length;
  assert.ok(last > 4);
  assert.ok(paragraphs(await slide(last)).includes('Phần cuối'));
  const rels = await zip.file('ppt/slides/_rels/slide2.xml.rels')!.async('string');
  assert.deepEqual([...rels.matchAll(/Target="(?:\.\.\/slides\/)?slide(\d+)\.xml"/g)].map(([, number]) => Number(number)), [3, last]);
  assert.equal((await slide(2)).match(/hlinksldjump/g)?.length, 2);
});

test('Excel cells keep their line breaks as real breaks in documents', async () => {
  const file = workbook({ S: XLSX.utils.aoa_to_sheet([['dòng1\ndòng2', 'a\r\n\nb']]) });
  const html = await (await convertOfficeFile(file, 'html')).files[0].blob.text();
  assert.match(html.replace(/<\/?span[^>]*>/g, ''), /dòng1<br>dòng2[\s\S]*a<br><br>b/);
  const docx = await JSZip.loadAsync(await (await convertOfficeFile(file, 'docx')).files[0].blob.arrayBuffer());
  const xml = await docx.file('word/document.xml')!.async('string');
  assert.match(xml, /dòng1<\/w:t><\/w:r><w:r><w:br\/>[\s\S]{0,400}>dòng2</);
});

test('Excel links with Vietnamese characters keep their address', async () => {
  const sheet = XLSX.utils.aoa_to_sheet([['web'], ['nội bộ'], ['đã mã hoá']]);
  sheet.A1.l = { Target: 'https://a.vn/đường?q=Chào#Mục' };
  sheet.A2.l = { Target: "#'Vật tư'!A1" };
  sheet.A3.l = { Target: 'https://a.vn/%C4%91' };
  const zip = await JSZip.loadAsync(await workbook({ S: sheet, 'Vật tư': XLSX.utils.aoa_to_sheet([[1]]) }).arrayBuffer());
  for (const extension of ['xlsx', 'xlsb', 'ods', 'xls'] as const) {
    const source = await XLSX.read(await zip.generateAsync({ type: 'uint8array' }), { type: 'array' });
    for (const [address, target] of [['A1', sheet.A1.l.Target], ['A2', sheet.A2.l.Target], ['A3', sheet.A3.l.Target]]) source.Sheets.S[address].l = { Target: target };
    const bytes = XLSX.write(source, { type: 'array', bookType: extension === 'xls' ? 'biff8' : extension }) as ArrayBuffer;
    const book = await readWithSheetJs(XLSX, bytes, extension, {});
    assert.deepEqual(['A1', 'A3'].map((address) => book.Sheets.S[address].l?.Target), [sheet.A1.l.Target, sheet.A3.l.Target], extension);
    assert.match(book.Sheets.S.A2.l?.Target ?? '', /^#.*Vật tư/, extension);
  }
});

test('a sheet that starts away from A1 keeps its leading blank rows and columns', async () => {
  const sheet = XLSX.utils.aoa_to_sheet([]);
  XLSX.utils.sheet_add_aoa(sheet, [['x', 1], [null, 2]], { origin: 'C3' });
  sheet['!ref'] = 'C3:D4';
  const file = workbook({ S: sheet });
  assert.equal((await (await convertFile(file, 'csv')).files[0].blob.text()).replace(/^\uFEFF/, ''), ',,,\r\n,,,\r\n,,x,1\r\n,,,2');
  assert.deepEqual(await json(file), [[null, null, null, null], [null, null, null, null], [null, null, 'x', 1], [null, null, null, 2]]);
});

test('Vietnamese date formats show Vietnamese month and day names', async () => {
  const formats = ['[$-42A]dd mmmm yyyy', '[$-1010042A]dddd, d mmm yyyy;@', '[$-vi-VN]ddd "mmmm" mmmmm', '[$-42A]hh:mm dd/mm', '[$-409]dd mmmm yyyy', '[$-42A]h:mm AM/PM', '[$-42A]dd/mm hh:mm:ss am/pm', '[$-409]h:mm AM/PM'];
  const times = [0, 0, 0, 0, 0, 0.3125, 0.8125, 0.8125];
  const sheet = XLSX.utils.aoa_to_sheet([times.map((time) => 46380 + time)]);
  formats.forEach((format, column) => { sheet[XLSX.utils.encode_cell({ r: 0, c: column })].z = format; });
  const file = workbook({ S: sheet });
  const book = await readWithSheetJs(XLSX, await file.arrayBuffer(), 'xlsx', { cellNF: true });
  assert.deepEqual(formats.map((_, column) => book.Sheets.S[XLSX.utils.encode_cell({ r: 0, c: column })]).map(({ v, w }) => [v, w]), [
    [46380, '24 Tháng Mười Hai 2026'], [46380, 'Thứ Năm, 24 Thg12 2026'], [46380, 'T5 mmmm T'], [46380, '00:00 24/12'], [46380, '24 December 2026'], [46380.3125, '7:30 SA'], [46380.8125, '24/12 07:30:00 CH'], [46380.8125, '7:30 PM'],
  ]);
  assert.match(await (await convertFile(file, 'csv')).files[0].blob.text(), /24 Tháng Mười Hai 2026,"Thứ Năm, 24 Thg12 2026"/);
  assert.equal((await json(file))[0][0], '2026-12-24');
});

test('links between slides work in Word and HTML and are announced elsewhere', async () => {
  const click = (attributes: string) => `<a:rPr><a:hlinkClick ${attributes}/></a:rPr>`;
  const line = (text: string, attributes = '') => `<a:p><a:r>${attributes && click(attributes)}<a:t>${text}</a:t></a:r></a:p>`;
  const shape = (body: string, attributes = '') => `<p:sp><p:nvSpPr><p:cNvPr id="2" name="n">${attributes && `<a:hlinkClick ${attributes}/>`}</p:cNvPr></p:nvSpPr><p:txBody>${body}</p:txBody></p:sp>`;
  const slide = (body: string) => `<p:sld xmlns:a="urn:a" xmlns:p="urn:p" xmlns:r="urn:r"><p:cSld><p:spTree>${body}</p:spTree></p:cSld></p:sld>`;
  const zip = new JSZip();
  zip.file('ppt/presentation.xml', '<p:presentation xmlns:p="urn:p" xmlns:r="urn:r"><p:sldIdLst><p:sldId r:id="a"/><p:sldId r:id="b"/></p:sldIdLst></p:presentation>');
  zip.file('ppt/_rels/presentation.xml.rels', '<Relationships><Relationship Id="a" Target="slides/slide7.xml"/><Relationship Id="b" Target="slides/slide1.xml"/></Relationships>');
  zip.file('ppt/slides/slide7.xml', slide(shape(line('Mở', 'r:id="s" action="ppaction://hlinksldjump"')) + shape(line('Nút'), 'r:id="" action="ppaction://hlinkshowjump?jump=nextslide"') + shape('<a:p/>', 'r:id="s" action="ppaction://hlinksldjump"')));
  zip.file('ppt/slides/_rels/slide7.xml.rels', '<Relationships><Relationship Id="s" Target="slide1.xml"/></Relationships>');
  zip.file('ppt/slides/slide1.xml', slide(shape(line('Đích')) + shape(line('Cuối', 'r:id="" action="ppaction://hlinkshowjump?jump=nextslide"'))));
  const file = new File([await zip.generateAsync({ type: 'arraybuffer' })], 'a.pptx');
  const html = await convertOfficeFile(file, 'html');
  const page = await html.files[0].blob.text();
  assert.match(page, /<a href="#bm-trang-chieu-2">Mở<\/a>.*<a href="#bm-trang-chieu-2">Nút<\/a>.*<h1><a id="bm-trang-chieu-2"><\/a>Trang chiếu 2<\/h1>.*<p>Cuối<\/p>/s);
  const word = await (await JSZip.loadAsync(await (await convertOfficeFile(file, 'docx')).files[0].blob.arrayBuffer())).file('word/document.xml')!.async('string');
  assert.equal([...word.matchAll(/w:anchor="trang_chieu_2"/g)].length, 2);
  assert.match(word, /<w:bookmarkStart [^>]*w:name="trang_chieu_2"/);
  const announced = (warnings: string[]) => warnings.some((warning) => warning.startsWith('Liên kết giữa các trang chiếu không có trong kết quả.'));
  assert.ok(!announced(html.warnings));
  assert.ok(html.warnings.includes('1 liên kết trang chiếu gắn trên ảnh hoặc hình không có chữ không có trong kết quả.'));
  const markdown = await convertOfficeFile(file, 'md');
  assert.ok(announced(markdown.warnings));
  assert.doesNotMatch(await markdown.files[0].blob.text(), /#bm-/);
});

async function lockedWorkbook(plain: Uint8Array, password: string) {
  const { createCipheriv, createHash, randomBytes } = await import('node:crypto');
  const { default: CFB } = await import('cfb');
  const hash = (...parts: Uint8Array[]) => createHash('sha512').update(Buffer.concat(parts)).digest();
  const number = (value: number) => { const bytes = Buffer.alloc(4); bytes.writeUInt32LE(value); return bytes; };
  const cipher = (key: Uint8Array, iv: Uint8Array, data: Uint8Array) => {
    const aes = createCipheriv('aes-256-cbc', key, iv).setAutoPadding(false);
    return Buffer.concat([aes.update(Buffer.concat([data, Buffer.alloc((16 - (data.length % 16)) % 16)])), aes.final()]);
  };
  const [salt, passwordSalt, secret, verifier] = [randomBytes(16), randomBytes(16), randomBytes(32), randomBytes(16)];
  let base = hash(passwordSalt, Buffer.from(password, 'utf16le'));
  for (let turn = 0; turn < 10; turn += 1) base = hash(number(turn), base);
  const wrapped = (block: string, data: Uint8Array) => cipher(hash(base, Buffer.from(block, 'hex')).subarray(0, 32), passwordSalt, data).toString('base64');
  const common = 'saltSize="16" blockSize="16" keyBits="256" hashSize="64" cipherAlgorithm="AES" cipherChaining="ChainingModeCBC" hashAlgorithm="SHA512"';
  const info = `<encryption><keyData ${common} saltValue="${salt.toString('base64')}"/><keyEncryptors><p:encryptedKey spinCount="10" ${common} saltValue="${passwordSalt.toString('base64')}" encryptedVerifierHashInput="${wrapped('fea7d2763b4b9e79', verifier)}" encryptedVerifierHashValue="${wrapped('d7aa0f6d3061344e', hash(verifier))}" encryptedKeyValue="${wrapped('146e0be7abacd0d6', secret)}"/></keyEncryptors></encryption>`;
  const segments = Array.from({ length: Math.ceil(plain.length / 4096) }, (_, index) => cipher(secret, hash(salt, number(index)).subarray(0, 16), plain.subarray(index * 4096, (index + 1) * 4096)));
  const box = CFB.utils.cfb_new();
  CFB.utils.cfb_add(box, 'EncryptionInfo', Buffer.concat([Buffer.from([4, 0, 4, 0, 64, 0, 0, 0]), Buffer.from(info)]));
  CFB.utils.cfb_add(box, 'EncryptedPackage', Buffer.concat([number(plain.length), number(0), ...segments]));
  return new Uint8Array(CFB.write(box, { type: 'buffer' }) as Buffer);
}

test('a workbook locked with the built-in Excel password opens, any other password is still refused', async () => {
  const plain = new Uint8Array(await workbook({ Dữliệu: XLSX.utils.aoa_to_sheet([['MỞ ĐƯỢC']]) }).arrayBuffer());
  const locked = async (password: string, name = 'a.xlsx') => new File([await lockedWorkbook(plain, password)], name);
  assert.match(await (await convertFile(await locked('VelvetSweatshop'), 'csv')).files[0].blob.text(), /MỞ ĐƯỢC/);
  const renamed = await convertFile(await locked('VelvetSweatshop', 'a.xls'), 'csv');
  assert.match(await renamed.files[0].blob.text(), /MỞ ĐƯỢC/);
  await assert.rejects(convertFile(await locked('khác'), 'csv'), /đặt mật khẩu/);
});

test('links on slide pictures work in Word and HTML', async () => {
  const picture = (id: string, attributes: string) => `<p:pic><p:nvPicPr><p:cNvPr id="${id}" name="n"><a:hlinkClick ${attributes}/></p:cNvPr></p:nvPicPr><p:blipFill><a:blip r:embed="i"/></p:blipFill></p:pic>`;
  const fill = '<p:sp><p:nvSpPr><p:cNvPr id="9" name="n"><a:hlinkClick r:id="" action="ppaction://hlinkshowjump?jump=lastslide"/></p:cNvPr></p:nvSpPr><p:spPr><a:blipFill><a:blip r:embed="i"/></a:blipFill></p:spPr><p:txBody><a:p/></p:txBody></p:sp>';
  const slide = (body: string) => `<p:sld xmlns:a="urn:a" xmlns:p="urn:p" xmlns:r="urn:r"><p:cSld><p:spTree>${body}</p:spTree></p:cSld></p:sld>`;
  const zip = new JSZip();
  zip.file('ppt/presentation.xml', '<p:presentation xmlns:p="urn:p" xmlns:r="urn:r"><p:sldIdLst><p:sldId r:id="a"/><p:sldId r:id="b"/></p:sldIdLst></p:presentation>');
  zip.file('ppt/_rels/presentation.xml.rels', '<Relationships><Relationship Id="a" Target="slides/slide1.xml"/><Relationship Id="b" Target="slides/slide2.xml"/></Relationships>');
  zip.file('ppt/slides/slide1.xml', slide(picture('2', 'r:id="s" action="ppaction://hlinksldjump"') + picture('3', 'r:id="w"') + fill));
  zip.file('ppt/slides/_rels/slide1.xml.rels', '<Relationships><Relationship Id="s" Target="slide2.xml"/><Relationship Id="i" Target="../media/a.png"/><Relationship Id="w" Target="https://a.vn/" TargetMode="External"/></Relationships>');
  zip.file('ppt/slides/slide2.xml', slide(''));
  zip.file('ppt/media/a.png', 'PNG');
  const file = new File([await zip.generateAsync({ type: 'arraybuffer' })], 'a.pptx');
  const saved = Reflect.get(globalThis, 'createImageBitmap');
  Object.assign(globalThis, { createImageBitmap: async () => ({ width: 20, height: 10, close() {} }) });
  try {
    const html = await convertOfficeFile(file, 'html');
    assert.deepEqual([...(await html.files[0].blob.text()).matchAll(/<a href="([^"]+)"><img [^>]+><\/a>/g)].map(([, href]) => href), ['#bm-trang-chieu-2', 'https://a.vn/', '#bm-trang-chieu-2']);
    assert.ok(!html.warnings.some((warning) => warning.includes('liên kết trang chiếu')));
    const word = await (await JSZip.loadAsync(await (await convertOfficeFile(file, 'docx')).files[0].blob.arrayBuffer())).file('word/document.xml')!.async('string');
    assert.equal([...word.matchAll(/<w:hyperlink [^>]*(?:w:anchor="trang_chieu_2"|r:id="[^"]+")[^>]*><w:r><w:drawing>/g)].length, 3);
    assert.ok((await convertOfficeFile(file, 'md')).warnings.some((warning) => warning.startsWith('Liên kết giữa các trang chiếu không có trong kết quả.')));
  } finally { Object.assign(globalThis, { createImageBitmap: saved }); }
});
