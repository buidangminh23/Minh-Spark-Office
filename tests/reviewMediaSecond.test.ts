import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire, registerHooks } from 'node:module';
import { resolve } from 'node:path';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
import { transformSync } from 'esbuild';
import JSZip from 'jszip';
import * as lib from 'pdf-lib';
import PptxGenJS from 'pptxgenjs';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import * as tools from '../src/editors/pdf/pdfTools';
import { fillEditableDeck } from '../src/lib/editableSlidesDeck';
import { readImageFile } from '../src/lib/imageFormats';
import { buildMediaLayoutResult, type MediaPage } from '../src/lib/mediaConversion';
import { applyScannedRules } from '../src/lib/mediaConversionScanRules';
import { createEditablePdfFromDocument } from '../src/lib/pdfEditableOcr';
import { readEditablePdfPages, updateEditablePdfText } from '../src/lib/pdfOcrDocument';
import { addSearchableLayer } from '../src/lib/pdfSearchableLayer';

const require = createRequire(import.meta.url);
registerHooks({ load: (url, context, next) => /\.ttf(\?|$)/.test(url) ? { format: 'module', source: `export default ${JSON.stringify(url)}`, shortCircuit: true } : next(url, context) });
const name = lib.PDFName.of;
const PIXEL = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');

async function withGlobals<T>(values: Record<string, unknown>, run: () => Promise<T>): Promise<T> {
  const saved = Object.keys(values).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const);
  for (const [key, value] of Object.entries(values)) Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  try { return await run(); }
  finally {
    for (const [key, descriptor] of saved) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  }
}

class DataUrlReader {
  result = '';
  onload?: () => void;
  readAsDataURL(blob: Blob) {
    void blob.arrayBuffer().then((buffer) => { this.result = `data:${blob.type};base64,${Buffer.from(buffer).toString('base64')}`; this.onload?.(); });
  }
}

async function openSvg(source: string | Uint8Array, natural: [number, number]) {
  const file = new File([source as BlobPart], 'logo.svg');
  const image = class { src = ''; naturalWidth = natural[0]; naturalHeight = natural[1]; async decode() {} };
  const opened = await withGlobals({ Image: image, FileReader: DataUrlReader }, () => readImageFile(file));
  return { ...opened, bytes: Buffer.from(opened.dataUrl.split(',')[1], 'base64') };
}

test('an SVG sized only by its view box opens in the image editor at that size', async () => {
  const opened = await openSvg('<?xml version="1.0"?><svg viewBox="0 0 1200 600" width="100%" stroke-width="3"><path d="M0 0"/></svg>', [300, 150]);
  assert.deepEqual([opened.width, opened.height, opened.mimeType], [1200, 600, 'image/svg+xml']);
  const root = /<svg[^>]*>/.exec(opened.bytes.toString())![0];
  assert.match(root, / width="1200" height="600"/);
  assert.equal(root.match(/ width=/g)!.length, 1);
  assert.match(root, /stroke-width="3"/);
});

test('sizing an SVG keeps the bytes of its text and leaves an SVG with a real size alone', async () => {
  const latin = Buffer.from('<?xml version="1.0" encoding="ISO-8859-1"?><svg viewBox="0 0 900 900"><text>\xe9t\xe9\x95</text></svg>', 'latin1');
  const sized = await openSvg(latin, [150, 150]);
  assert.equal(sized.width, 900);
  assert.ok(sized.bytes.includes(Buffer.from('<text>\xe9t\xe9\x95</text>', 'latin1')));
  const fixed = '<svg width="64" height="32" viewBox="0 0 640 320"/>';
  const kept = await openSvg(fixed, [64, 32]);
  assert.deepEqual([kept.width, kept.height, kept.bytes.toString()], [64, 32, fixed]);
  const huge = await openSvg('<svg viewBox="0 0 90000 90000"/>', [150, 150]);
  assert.ok(huge.width === huge.height && huge.width * huge.height <= 100_000_000, String(huge.width));
});

const slideSize = async (blob: Blob) => {
  const zip = await JSZip.loadAsync(await blob.arrayBuffer());
  const [, width, height] = /<p:sldSz cx="(\d+)" cy="(\d+)"/.exec(await zip.file('ppt/presentation.xml')!.async('string'))!.map(Number);
  return { width: width / 914400, height: height / 914400 };
};

test('a very wide image becomes a slide PowerPoint can open', async () => {
  const image = new Blob([PIXEL], { type: 'image/png' });
  const layout = await buildMediaLayoutResult([{ width: 3000, height: 100, lines: [], image }], 'pptx', 't');
  assert.ok((await slideSize(layout.files[0].blob)).height >= 1);
  const deck = fillEditableDeck(new PptxGenJS(), [{ width: 3000, height: 100, scale: 1, background: `data:image/png;base64,${PIXEL.toString('base64')}`, lines: [] }], 't');
  assert.ok((await slideSize(await deck.write({ outputType: 'blob' }) as Blob)).height >= 1);
});

test('a table photographed with light lines on a dark page keeps its columns', () => {
  const table = (paper: number, ink: number) => {
    const image = { width: 640, height: 300, data: new Uint8ClampedArray(640 * 300).fill(paper) };
    const fill = (x: number, y: number, width: number, height: number) => { for (let row = y; row < y + height; row++) image.data.fill(ink, row * 640 + x, row * 640 + x + width); };
    for (const x of [20, 220, 420, 618]) fill(x, 20, 2, 182);
    for (const y of [20, 80, 140, 200]) fill(20, y, 600, 2);
    const lines = [40, 100, 160].flatMap((y) => [40, 240, 440].map((x) => {
      for (let letter = 0; letter < 6; letter++) { fill(x + letter * 12, y, 3, 20); fill(x + letter * 12, y + 8, 8, 3); }
      return { text: 'abcdef', x: x - 2, y: y - 3, width: 72, height: 26 };
    }));
    const page: MediaPage = { width: 640, height: 300, lines, ocrLines: lines, ocrAngle: 0 };
    applyScannedRules(page, image);
    return page.ocrRules?.length;
  };
  assert.equal(table(250, 30), 8);
  assert.equal(table(25, 230), 8);
});

async function largeUnitPdf() {
  const pdf = await lib.PDFDocument.create();
  pdf.addPage([300, 400]).node.set(name('UserUnit'), lib.PDFNumber.of(2));
  return pdf.save();
}
async function readBack<T>(bytes: Uint8Array, read: (doc: Awaited<ReturnType<typeof getDocument>['promise']>) => Promise<T>) {
  const task = getDocument({ data: bytes.slice(), verbosity: 0 });
  try { return await read(await task.promise); } finally { await task.destroy(); }
}
const pageSize = (bytes: Uint8Array, number: number) => readBack(bytes, async (doc) => {
  const { width, height } = (await doc.getPage(number)).getViewport({ scale: 1 });
  return [width, height];
});

test('cropping a page with a larger unit removes the margin the user typed', async () => {
  const source = await largeUnitPdf();
  assert.deepEqual(await pageSize(source, 1), [600, 800]);
  const { bytes } = await tools.cropPdf(source, { top: 72, right: 0, bottom: 0, left: 36 }, null);
  assert.deepEqual(await pageSize(bytes, 1), [564, 728]);
});

test('pages inserted after a page with a larger unit have the same size', async () => {
  const source = await largeUnitPdf();
  assert.deepEqual(await pageSize((await tools.insertBlankPage(source, 0)).bytes, 2), [600, 800]);
  const { bytes } = await tools.insertImagePage(source, { bytes: PIXEL, format: 'png' }, 0);
  assert.deepEqual(await pageSize(bytes, 2), [600, 800]);
});

async function inheritingPdf() {
  const pdf = await lib.PDFDocument.create();
  const page = pdf.addPage([300, 400]);
  for (const key of ['MediaBox', 'CropBox', 'Rotate']) page.node.delete(name(key));
  const root = pdf.catalog.lookup(name('Pages'), lib.PDFDict);
  root.set(name('MediaBox'), pdf.context.obj([0, 0, 300, 400]));
  root.set(name('CropBox'), pdf.context.obj([50, 50, 250, 350]));
  root.set(name('Rotate'), lib.PDFNumber.of(90));
  return pdf.save();
}

test('added pages do not pick up the rotation and crop shared by the other pages', async () => {
  const source = await inheritingPdf();
  assert.deepEqual(await pageSize(source, 1), [300, 200]);
  assert.deepEqual(await pageSize((await tools.insertBlankPage(source, 0)).bytes, 2), [300, 200]);
  const withImage = (await tools.insertImagePage(source, { bytes: PIXEL, format: 'png' }, 0)).bytes;
  assert.deepEqual(await readBack(withImage, async (doc) => (await doc.getPage(2)).rotate), 0);
  const merged = (await tools.mergePdfs([source, await plain()])).bytes;
  assert.deepEqual([await pageSize(merged, 1), await pageSize(merged, 2)], [[300, 200], [300, 400]]);
});

test('page numbers and watermarks keep their size on a page with a larger unit', async () => {
  const source = await largeUnitPdf();
  const heights = (bytes: Uint8Array) => readBack(bytes, async (doc) => {
    const page = await doc.getPage(1);
    const [item] = (await page.getTextContent()).items as { height: number; transform: number[] }[];
    return { size: Math.round(item.height * page.userUnit * 10) / 10, y: item.transform[5] * page.userUnit };
  });
  const numbered = await heights((await tools.addPageNumbers(source, 'bottom-center', 'number')).bytes);
  assert.deepEqual(numbered, { size: 10, y: 24 });
  const marked = await heights((await tools.addWatermark(source, { kind: 'text', text: 'MAT', size: 40, layout: 'horizontal' })).bytes);
  assert.equal(marked.size, 30);
});

async function bookmarked(title: string, isOpen = true) {
  const pdf = await lib.PDFDocument.create();
  pdf.addPage([300, 400]);
  const page = pdf.addPage([300, 400]);
  const [root, item, child] = [pdf.context.nextRef(), pdf.context.nextRef(), pdf.context.nextRef()];
  pdf.context.assign(child, pdf.context.obj({ Title: lib.PDFHexString.fromText(`${title} con`), Parent: item, Dest: [page.ref, 'Fit'] }));
  pdf.context.assign(item, pdf.context.obj({ Title: lib.PDFHexString.fromText(title), Parent: root, Dest: [page.ref, 'Fit'], First: child, Last: child, Count: isOpen ? 1 : -1 }));
  pdf.context.assign(root, pdf.context.obj({ Type: 'Outlines', First: item, Last: item, Count: isOpen ? 2 : 1 }));
  pdf.catalog.set(name('Outlines'), root);
  return pdf.save();
}
const plain = async () => { const pdf = await lib.PDFDocument.create(); pdf.addPage([300, 400]); return pdf.save(); };
const bookmarks = (bytes: Uint8Array) => readBack(bytes, async (doc) => Promise.all((await doc.getOutline() ?? []).map(async (item) => [item.title, await doc.getPageIndex((item.dest as never[])[0]), item.items.length])));

test('merging keeps the bookmarks of every file and points them at the moved pages', async () => {
  const merged = await tools.mergePdfs([await bookmarked('Một'), await plain(), await bookmarked('Hai', false), await bookmarked('Ba')]);
  assert.deepEqual(await bookmarks(merged.bytes), [['Một', 1, 1], ['Hai', 4, 1], ['Ba', 6, 1]]);
  const loaded = await lib.PDFDocument.load(merged.bytes);
  assert.equal(loaded.catalog.lookup(name('Outlines'), lib.PDFDict).lookup(name('Count'), lib.PDFNumber).asNumber(), 5);
  const later = await tools.mergePdfs([await plain(), await bookmarked('Hai')]);
  assert.deepEqual(await bookmarks(later.bytes), [['Hai', 2, 1]]);
});

test('a drawing sheet is not rendered on a canvas the browser refuses', async () => {
  const drawn: { width: number; height: number }[] = [];
  const canvas = () => ({ width: 0, height: 0, getContext: () => ({ drawImage() {} }) });
  const module = { exports: {} as { renderPageToCanvas: (...values: unknown[]) => Promise<void> } };
  runInNewContext(transformSync(readFileSync(resolve('src/editors/pdf/pdfRender.ts'), 'utf8'), { loader: 'ts', format: 'cjs' }).code, {
    module, exports: module.exports, document: { createElement: canvas }, require: () => ({ GlobalWorkerOptions: {} }),
  });
  const doc = (width: number, height: number) => ({ getPage: async () => ({
    rotate: 0,
    getViewport: ({ scale }: { scale: number }) => ({ width: width * scale, height: height * scale }),
    render: ({ viewport }: { viewport: { width: number; height: number } }) => { drawn.push(viewport); return { promise: Promise.resolve() }; },
  }) });
  const size = async (width: number, height: number, cssWidth: number, ratio: number) => {
    const target = canvas();
    await module.exports.renderPageToCanvas(doc(width, height), 1, target, cssWidth, ratio, () => false);
    return target;
  };
  const sheet = await size(2384, 3370, 6357, 2);
  assert.ok(sheet.width * sheet.height <= 32_000_000 && sheet.width > 4000, `${sheet.width}x${sheet.height}`);
  assert.ok(Math.abs(sheet.width / sheet.height - 2384 / 3370) < 0.001);
  const strip = await size(500, 14400, 1300, 2);
  assert.ok(strip.height <= 16_000, String(strip.height));
  assert.equal((await size(595, 842, 794, 2)).width, 1588);
  assert.equal(drawn.length, 3);
});

test('OCR on a PDF locked for editing explains the problem in Vietnamese', async () => {
  const pdf = await lib.PDFDocument.create();
  pdf.addPage([300, 400]);
  pdf.context.trailerInfo.Encrypt = pdf.context.register(pdf.context.obj({ Filter: 'Standard', V: 1, R: 2 }));
  const locked = await pdf.save({ useObjectStreams: false });
  const message = /Tệp PDF đang được mã hoá hoặc đặt mật khẩu/;
  await assert.rejects(readEditablePdfPages(locked), message);
  await assert.rejects(updateEditablePdfText(locked, 0, 'a', 'b'), message);
  await assert.rejects(addSearchableLayer(locked, []), message);
  await assert.rejects(tools.cropPdf(locked, { top: 9, right: 0, bottom: 0, left: 0 }, null), message);
});

test('turning a page into editable text says when its links and fields stop working', async () => {
  const run = async (hasLink: boolean) => {
    const pdf = await lib.PDFDocument.create();
    const page = pdf.addPage([300, 200]);
    page.drawText('Trang web cong ty xem tai day', { x: 20, y: 150, size: 12 });
    if (hasLink) page.node.set(name('Annots'), pdf.context.obj([{ Type: 'Annot', Subtype: 'Link', Rect: [20, 140, 200, 165], Border: [0, 0, 0], A: { S: 'URI', URI: lib.PDFString.of('https://example.com') } }]));
    const bytes = await pdf.save();
    const task = getDocument({ data: bytes.slice(), verbosity: 0 });
    const doc = await task.promise;
    const first = await doc.getPage(1);
    first.render = (() => ({ promise: Promise.resolve() })) as never;
    const pixels = (left: number, top: number, width: number, height: number) => {
      const data = new Uint8ClampedArray(width * height * 4).fill(255);
      for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
        if (top + y >= 42 && top + y < 50 && left + x >= 20 && left + x < 165 && (left + x) % 6 < 2) data.fill(0, (y * width + x) * 4, (y * width + x) * 4 + 3);
      }
      return { width, height, data };
    };
    const canvas = () => ({
      width: 300, height: 200,
      getContext: () => ({ drawImage() {}, fillRect() {}, putImageData() {}, fillText() {}, clearRect() {}, setTransform() {}, save() {}, restore() {}, measureText: () => ({ width: 10 }), getImageData: pixels }),
      toBlob: (done: (blob: Blob) => void) => done(new Blob([PIXEL], { type: 'image/png' })),
    });
    try {
      return await withGlobals({
        document: { createElement: canvas, fonts: { add() {} } },
        Image: class { src = ''; naturalWidth = 300; naturalHeight = 200; async decode() {} },
        ImageData: class { constructor(public data: Uint8ClampedArray, public width: number, public height: number) {} },
        FontFace: class { async load() { return this; } },
        fetch: async (url: URL | string) => { const path = String(url); return new Response(readFileSync(path.startsWith('file:') ? new URL(path) : resolve(`public${path}`))); },
      }, () => createEditablePdfFromDocument(doc, bytes.slice().buffer));
    } finally { await task.destroy(); }
  };
  const linked = await run(true);
  assert.equal(linked.pages, 1, linked.warnings.join());
  assert.match(linked.warnings.join(' '), /Trang 1: liên kết, ghi chú và ô biểu mẫu/);
  assert.doesNotMatch((await run(false)).warnings.join(' '), /liên kết/);
});

type Node = { type: unknown; props?: Record<string, any> };
function openPdfEditor(failing: { list?: boolean; remove?: boolean }) {
  let index = 0;
  const values: any[] = [];
  const toasts: string[] = [];
  const slot = (create: () => unknown) => { const at = index++; if (!(at in values)) values[at] = create(); return at; };
  const hooks = {
    useState(initial: any) { const at = slot(() => typeof initial === 'function' ? initial() : initial); return [values[at], (next: any) => { values[at] = typeof next === 'function' ? next(values[at]) : next; }]; },
    useRef(initial: any) { return values[slot(() => ({ current: initial }))]; },
    useEffect() {}, useLayoutEffect() {}, useCallback: (run: any) => run, useMemo: (run: any) => run(),
  };
  const jsx = (type: unknown, props: Record<string, any>) => ({ type, props });
  const unless = async (fails: boolean | undefined, value?: unknown) => { if (fails) throw new Error('offline'); return value; };
  const module = { exports: {} as { default?: (props: any) => Node; PdfEditor?: (props: any) => Node } };
  const stubs = new Proxy({}, { get: (_, key) => key });
  runInNewContext(transformSync(readFileSync(resolve('src/editors/pdf/PdfEditor.tsx'), 'utf8'), { loader: 'tsx', format: 'cjs', jsx: 'automatic' }).code, {
    module, exports: module.exports, Date, console, setTimeout() {}, clearTimeout() {}, AbortController, navigator: {}, File,
    window: { addEventListener() {}, removeEventListener() {} }, document: { addEventListener() {}, removeEventListener() {} },
    require(path: string) {
      if (path === 'react') return hooks;
      if (path === 'react/jsx-runtime') return { jsx, jsxs: jsx, Fragment: 'fragment' };
      if (path.endsWith('/Authentication')) return { useAccount: () => ({ user: null, login: async () => null }) };
      if (path.endsWith('/storage')) return { useWorkspace: () => ({ listVersions: () => unless(failing.list, [{ id: 'v', label: 'Bản cũ', timestamp: 1 }]), deleteVersion: () => unless(failing.remove) }) };
      if (path.endsWith('/ui')) return { useUi: () => ({ toast: (message: string) => { toasts.push(message); }, showBusy() {} }) };
      if (path.endsWith('/usePdfDocument')) return { usePdfDocument: () => ({ status: 'empty' }), usePageCanvas: () => ({}), usePdfPageText: () => '' };
      if (path.endsWith('/usePageNavigation')) return { usePageNavigation: () => ({ register() {}, goToPage() {}, restorePage() {} }) };
      if (path.endsWith('/documentCloser')) return { useDocumentCloser() {} };
      if (path.endsWith('/externalRename')) return { useExternalRename() {} };
      if (path.endsWith('/PdfPageScroller')) return { PdfPageScroller: 'scroller', PdfThumb: 'thumb', typicalWidth: () => 595 };
      if (path.endsWith('/PdfDialog')) return { PdfDialog: 'dialog', PdfPlayLayer: 'play' };
      if (['lucide-react', './PdfPrintDialog', './pdfRaster', '../../components/SuiteLogo', '../../components/WatermarkDialog', '../../lib/accountSnapshots', '../../lib/watermark', '../../lib/teamShare'].includes(path)) return path.endsWith('teamShare') ? { isShareableFileId: () => false } : stubs;
      if (path.endsWith('.css')) return {};
      return require(resolve('src/editors/pdf', path));
    },
  });
  const Editor = (module.exports.default ?? module.exports.PdfEditor)!;
  const props = { meta: { id: 'pdf', name: 'a.pdf', size: 1 }, content: { kind: 'pdf', pageCount: 1 }, onSave: async () => true, onRename() {}, onBack() {}, onOpenFile() {} };
  const nodes = (tree: any): Node[] => !tree || typeof tree !== 'object' ? [] : Array.isArray(tree) ? tree.flatMap(nodes) : [tree, ...nodes(tree.props?.children)];
  const titled = (title: string) => { index = 0; return nodes(Editor(props)).find((node) => node.props?.title === title)?.props; };
  return { titled, toasts };
}

test('PDF versions that cannot be listed or deleted are reported', async () => {
  const offline = openPdfEditor({ list: true });
  await offline.titled('Lịch sử phiên bản')!.onClick();
  assert.deepEqual(offline.toasts, ['Chưa tải được lịch sử phiên bản.']);
  const editor = openPdfEditor({ remove: true });
  await editor.titled('Lịch sử phiên bản')!.onClick();
  await editor.titled('Xoá')!.onClick();
  assert.deepEqual(editor.toasts, ['Chưa xoá được phiên bản.']);
  assert.ok(editor.titled('Xoá'));
});
